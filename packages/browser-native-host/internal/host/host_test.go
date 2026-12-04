package host

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/J3n5en/EnsoCode/packages/browser-native-host/internal/endpoint"
	"github.com/J3n5en/EnsoCode/packages/browser-native-host/internal/frame"
	"github.com/J3n5en/EnsoCode/packages/browser-native-host/internal/transport"
)

const (
	testChallenge = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	testNonce     = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210"
	testProofHex  = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"
)

func TestProofDerivationUsesASCIIMessages(t *testing.T) {
	key, err := hex.DecodeString(testProofHex)
	if err != nil {
		t.Fatalf("DecodeString: %v", err)
	}
	if got := hex.EncodeToString(hostProof(key, testChallenge, testNonce)); got != "5735adc2b46ebbde9284c401f8c829f8ecad20d162b45ed82025c4d84d0fef1e" {
		t.Fatalf("host proof = %s", got)
	}
	if got := hex.EncodeToString(appProof(key, testChallenge, testNonce)); got != "421f0f445b557a6370135490b2b1755d669e02e73d3bdf0bda7faaa4c70e7b58" {
		t.Fatalf("app proof = %s", got)
	}
}

func TestHandshakeUnixDoesNotSendAuth(t *testing.T) {
	conn := &scriptedConn{reader: bytes.NewReader(framed(t, connectedTrue))}
	if err := handshake(conn, endpoint.KindUnix, "unused", time.Second); err != nil {
		t.Fatalf("handshake: %v", err)
	}
	if conn.written.Len() != 0 {
		t.Fatalf("unix handshake wrote %q", conn.written.String())
	}
}

func TestHandshakeUnixRejectsAnythingButBridgeConnected(t *testing.T) {
	cases := []struct {
		name    string
		payload string
	}{
		{"disconnected", `{"type":"bridge","connected":false}`},
		{"missing connected", `{"type":"bridge"}`},
		{"wrong type", `{"type":"hello","connected":true}`},
		{"extra field", `{"type":"bridge","connected":true,"extra":1}`},
		{"uppercase keys", `{"Type":"bridge","Connected":true}`},
		{"unexpected proof", `{"type":"bridge","connected":true,"proof":"` + testProofHex + `"}`},
		{"not json", `not json`},
		{"array", `[]`},
		{"empty", ``},
		{"trailing data", `{"type":"bridge","connected":true}{}`},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			conn := &scriptedConn{reader: bytes.NewReader(framed(t, []byte(test.payload)))}
			if err := handshake(conn, endpoint.KindUnix, "", time.Second); err == nil {
				t.Fatalf("handshake accepted %q", test.payload)
			}
		})
	}
}

func TestHandshakeWindowsDoesNotSendAuthBeforeChallenge(t *testing.T) {
	conn := &scriptedConn{reader: bytes.NewReader(framed(t, connectedTrue))}
	if err := handshake(conn, endpoint.KindWindows, testProofHex, time.Second); err == nil {
		t.Fatal("handshake accepted a bridge frame before the challenge")
	}
	if conn.written.Len() != 0 {
		t.Fatalf("host sent %q before receiving a challenge", conn.written.String())
	}
}

func TestHandshakeWindowsChallengeResponse(t *testing.T) {
	key, err := hex.DecodeString(testProofHex)
	if err != nil {
		t.Fatalf("DecodeString: %v", err)
	}
	client, server := net.Pipe()
	defer client.Close()
	defer server.Close()
	serverDone := make(chan error, 1)
	go func() {
		serverDone <- serveChallenge(t, server, key)
	}()

	if err := handshake(client, endpoint.KindWindows, testProofHex, time.Second); err != nil {
		t.Fatalf("handshake: %v", err)
	}
	if err := waitResult(t, serverDone, "desktop"); err != nil {
		t.Fatalf("server: %v", err)
	}
}

func TestHandshakeWindowsRejectsMalformedChallenge(t *testing.T) {
	cases := []string{
		`{"type":"challenge","challenge":"` + strings.ToUpper(testChallenge) + `"}`,
		`{"type":"challenge","challenge":"` + testChallenge[:62] + `"}`,
		`{"type":"challenge","challenge":"` + strings.Repeat("g", 64) + `"}`,
		`{"type":"challenge"}`,
		`{"type":"bridge","challenge":"` + testChallenge + `"}`,
		`{"type":"challenge","challenge":"` + testChallenge + `","extra":1}`,
		`{"type":"challenge","challenge":"` + testChallenge + `"}{}`,
		`not json`,
		``,
	}
	for _, payload := range cases {
		conn := &scriptedConn{reader: bytes.NewReader(framed(t, []byte(payload)))}
		if err := handshake(conn, endpoint.KindWindows, testProofHex, time.Second); err == nil {
			t.Fatalf("handshake accepted challenge %q", payload)
		}
		if conn.written.Len() != 0 {
			t.Fatalf("host answered a malformed challenge with %q", conn.written.String())
		}
	}
}

func TestHandshakeWindowsRejectsWrongBridgeProof(t *testing.T) {
	cases := []struct {
		name   string
		bridge func(challenge, nonce string) string
	}{
		{"wrong proof", func(challenge, nonce string) string {
			return `{"type":"bridge","connected":true,"proof":"` + strings.Repeat("0", 64) + `"}`
		}},
		{"missing proof", func(challenge, nonce string) string {
			return `{"type":"bridge","connected":true}`
		}},
		{"extra field", func(challenge, nonce string) string {
			key, _ := hex.DecodeString(testProofHex)
			return `{"type":"bridge","connected":true,"proof":"` + hex.EncodeToString(appProof(key, challenge, nonce)) + `","extra":1}`
		}},
		{"disconnected", func(challenge, nonce string) string {
			key, _ := hex.DecodeString(testProofHex)
			return `{"type":"bridge","connected":false,"proof":"` + hex.EncodeToString(appProof(key, challenge, nonce)) + `"}`
		}},
		{"uppercase proof", func(challenge, nonce string) string {
			key, _ := hex.DecodeString(testProofHex)
			return `{"type":"bridge","connected":true,"proof":"` + strings.ToUpper(hex.EncodeToString(appProof(key, challenge, nonce))) + `"}`
		}},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			if err := runWindowsHandshake(t, test.bridge); err == nil {
				t.Fatal("handshake accepted an unauthenticated desktop")
			}
		})
	}
}

func TestHandshakeTimesOutWithoutMainHandshake(t *testing.T) {
	client, server := net.Pipe()
	defer client.Close()
	defer server.Close()
	err := handshake(client, endpoint.KindUnix, "", 20*time.Millisecond)
	if err == nil {
		t.Fatal("handshake returned without a first frame")
	}
}

func TestColdStartWaitsForDesktop(t *testing.T) {
	inR, inW, outR, outW := pipePair()
	defer inW.Close()

	calls := make(chan dialCall, 4)
	var attempts atomic.Int32
	load := func() (endpoint.Descriptor, error) {
		if attempts.Add(1) < 3 {
			return endpoint.Descriptor{}, errors.New("desktop not running")
		}
		return endpoint.Descriptor{Kind: endpoint.KindUnix, Socket: "/run/codekiln/private/bridge.sock"}, nil
	}
	dial := pipeDial(calls, nil)
	done := run(t, inR, outW, Options{
		Kind:              endpoint.KindUnix,
		LoadEndpoint:      load,
		Dial:              dial,
		InitialRetryDelay: 10 * time.Millisecond,
		MaxRetryDelay:     20 * time.Millisecond,
		HandshakeTimeout:  time.Second,
		WriteTimeout:      time.Second,
	})

	expectNoFrame(t, outR, 15*time.Millisecond)
	call := waitCall(t, calls, 2*time.Second)
	defer call.server.Close()
	go func() {
		_ = frame.Write(call.server, connectedTrue, frame.MaxHostToBrowser)
		_ = frame.Write(call.server, []byte(`{"type":"data","n":1}`), frame.MaxHostToBrowser)
	}()

	assertFrame(t, outR, connectedTrue)
	assertFrame(t, outR, []byte(`{"type":"data","n":1}`))
	inW.Close()
	if err := waitResult(t, done, "host"); err != nil {
		t.Fatalf("Run: %v", err)
	}
}

func TestColdStartDoesNotBusyLoop(t *testing.T) {
	inR, inW, _, outW := pipePair()
	defer inW.Close()
	var attempts atomic.Int32
	load := func() (endpoint.Descriptor, error) {
		attempts.Add(1)
		return endpoint.Descriptor{}, errors.New("desktop not running")
	}
	done := run(t, inR, outW, Options{
		Kind:              endpoint.KindUnix,
		LoadEndpoint:      load,
		Dial:              pipeDial(nil, nil),
		InitialRetryDelay: 10 * time.Millisecond,
		MaxRetryDelay:     40 * time.Millisecond,
		HandshakeTimeout:  time.Second,
		WriteTimeout:      time.Second,
	})
	time.Sleep(120 * time.Millisecond)
	inW.Close()
	if err := waitResult(t, done, "host"); err != nil {
		t.Fatalf("Run: %v", err)
	}
	got := attempts.Load()
	if got < 2 || got > 8 {
		t.Fatalf("attempts = %d in 120ms, want a backed-off retry loop", got)
	}
}

func TestRestartReReadsDescriptorAndDropsOfflineRequests(t *testing.T) {
	inR, inW, outR, outW := pipePair()
	defer inW.Close()

	calls := make(chan dialCall, 4)
	allowSecond := make(chan struct{})
	var loads atomic.Int32
	load := func() (endpoint.Descriptor, error) {
		if loads.Add(1) == 1 {
			return endpoint.Descriptor{Kind: endpoint.KindUnix, Socket: "/run/codekiln/private/one.sock"}, nil
		}
		return endpoint.Descriptor{Kind: endpoint.KindUnix, Socket: "/run/codekiln/private/two.sock"}, nil
	}
	var dials atomic.Int32
	dial := func(ctx context.Context, desc endpoint.Descriptor) (net.Conn, error) {
		number := dials.Add(1)
		client, server := net.Pipe()
		select {
		case calls <- dialCall{desc: desc, server: server}:
		case <-ctx.Done():
			client.Close()
			server.Close()
			return nil, ctx.Err()
		}
		if number == 2 {
			select {
			case <-allowSecond:
			case <-ctx.Done():
				client.Close()
				server.Close()
				return nil, ctx.Err()
			}
		}
		return client, nil
	}
	done := run(t, inR, outW, Options{
		Kind:              endpoint.KindUnix,
		LoadEndpoint:      load,
		Dial:              dial,
		InitialRetryDelay: 5 * time.Millisecond,
		MaxRetryDelay:     10 * time.Millisecond,
		HandshakeTimeout:  time.Second,
		WriteTimeout:      time.Second,
	})

	first := waitCall(t, calls, 2*time.Second)
	if first.desc.Socket != "/run/codekiln/private/one.sock" {
		t.Fatalf("first descriptor = %+v", first.desc)
	}
	go func() {
		_ = frame.Write(first.server, connectedTrue, frame.MaxHostToBrowser)
		_ = frame.Write(first.server, []byte(`{"type":"event","event":"old"}`), frame.MaxHostToBrowser)
	}()
	assertFrame(t, outR, connectedTrue)
	assertFrame(t, outR, []byte(`{"type":"event","event":"old"}`))
	first.server.Close()
	assertFrame(t, outR, connectedFalse)

	second := waitCall(t, calls, 2*time.Second)
	defer second.server.Close()
	if second.desc.Socket != "/run/codekiln/private/two.sock" {
		t.Fatalf("second descriptor = %+v", second.desc)
	}
	// Main is still not ready: this request must never reach the next generation.
	writeFrame(t, inW, []byte(`{"type":"request","id":"offline"}`))
	close(allowSecond)
	go func() {
		_ = frame.Write(second.server, connectedTrue, frame.MaxHostToBrowser)
	}()
	assertFrame(t, outR, connectedTrue)

	writeFrame(t, inW, []byte(`{"type":"request","id":"alive"}`))
	assertServerFrame(t, second.server, []byte(`{"type":"request","id":"alive"}`))
	expectNoServerFrame(t, second.server, 30*time.Millisecond)

	inW.Close()
	if err := waitResult(t, done, "host"); err != nil {
		t.Fatalf("Run: %v", err)
	}
}

func TestWindowsChallengeResponseBeforeConnected(t *testing.T) {
	inR, inW, outR, outW := pipePair()
	defer inW.Close()

	calls := make(chan dialCall, 4)
	dial := pipeDial(calls, nil)
	key, err := hex.DecodeString(testProofHex)
	if err != nil {
		t.Fatalf("DecodeString: %v", err)
	}
	done := run(t, inR, outW, Options{
		Kind: endpoint.KindWindows,
		LoadEndpoint: func() (endpoint.Descriptor, error) {
			return endpoint.Descriptor{Kind: endpoint.KindWindows, Port: 45871, Proof: testProofHex}, nil
		},
		Dial:              dial,
		InitialRetryDelay: 5 * time.Millisecond,
		MaxRetryDelay:     10 * time.Millisecond,
		HandshakeTimeout:  time.Second,
		WriteTimeout:      time.Second,
	})

	call := waitCall(t, calls, 2*time.Second)
	defer call.server.Close()
	authenticated := make(chan error, 1)
	allowBridge := make(chan struct{})
	go func() {
		if err := frame.Write(call.server, []byte(`{"type":"challenge","challenge":"`+testChallenge+`"}`), frame.MaxHostToBrowser); err != nil {
			authenticated <- err
			return
		}
		payload, err := frame.Read(call.server, frame.MaxBrowserToHost)
		if err != nil {
			authenticated <- err
			return
		}
		nonce, err := verifyHostAuth(payload, key, testChallenge)
		if err != nil {
			authenticated <- err
			return
		}
		authenticated <- nil
		<-allowBridge
		bridge := fmt.Sprintf(`{"type":"bridge","connected":true,"proof":"%s"}`, hex.EncodeToString(appProof(key, testChallenge, nonce)))
		_ = frame.Write(call.server, []byte(bridge), frame.MaxHostToBrowser)
	}()

	select {
	case err := <-authenticated:
		if err != nil {
			t.Fatalf("desktop handshake: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("host did not answer the challenge")
	}
	expectNoFrame(t, outR, 20*time.Millisecond)
	close(allowBridge)
	assertFrame(t, outR, connectedTrue)
	inW.Close()
	if err := waitResult(t, done, "host"); err != nil {
		t.Fatalf("Run: %v", err)
	}
}

func TestWindowsStalePortImpostorNeverAnnouncesConnected(t *testing.T) {
	inR, inW, outR, outW := pipePair()
	defer inW.Close()
	key, err := hex.DecodeString(testProofHex)
	if err != nil {
		t.Fatalf("DecodeString: %v", err)
	}
	calls := make(chan dialCall, 4)
	done := run(t, inR, outW, Options{
		Kind: endpoint.KindWindows,
		LoadEndpoint: func() (endpoint.Descriptor, error) {
			return endpoint.Descriptor{Kind: endpoint.KindWindows, Port: 45871, Proof: testProofHex}, nil
		},
		Dial:              pipeDial(calls, nil),
		InitialRetryDelay: 5 * time.Millisecond,
		MaxRetryDelay:     10 * time.Millisecond,
		HandshakeTimeout:  100 * time.Millisecond,
		WriteTimeout:      time.Second,
	})

	// An old process still listening on the port speaks the pre-challenge
	// protocol. It must not be mistaken for the current desktop.
	stale := waitCall(t, calls, 2*time.Second)
	go func() {
		_ = frame.Write(stale.server, connectedTrue, frame.MaxHostToBrowser)
		stale.server.Close()
	}()
	expectNoFrame(t, outR, 30*time.Millisecond)

	current := waitCall(t, calls, 2*time.Second)
	defer current.server.Close()
	serverDone := make(chan error, 1)
	go func() { serverDone <- serveChallenge(t, current.server, key) }()
	assertFrame(t, outR, connectedTrue)
	if err := waitResult(t, serverDone, "desktop"); err != nil {
		t.Fatalf("current desktop: %v", err)
	}

	inW.Close()
	if err := waitResult(t, done, "host"); err != nil {
		t.Fatalf("Run: %v", err)
	}
}

func TestWindowsChallengeResponseOverLoopbackTCP(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("Listen: %v", err)
	}
	defer listener.Close()
	key, err := hex.DecodeString(testProofHex)
	if err != nil {
		t.Fatalf("DecodeString: %v", err)
	}
	port := listener.Addr().(*net.TCPAddr).Port
	request := []byte(`{"type":"request","id":1,"method":"ping"}`)
	response := []byte(`{"id":1,"result":"pong"}`)
	serverReceived := make(chan []byte, 1)
	serverDone := make(chan error, 1)
	go func() {
		conn, err := listener.Accept()
		if err != nil {
			serverDone <- err
			return
		}
		defer conn.Close()
		if err := conn.SetDeadline(time.Now().Add(2 * time.Second)); err != nil {
			serverDone <- err
			return
		}
		if err := frame.Write(conn, []byte(`{"type":"challenge","challenge":"`+testChallenge+`"}`), frame.MaxHostToBrowser); err != nil {
			serverDone <- err
			return
		}
		payload, err := frame.Read(conn, frame.MaxBrowserToHost)
		if err != nil {
			serverDone <- err
			return
		}
		nonce, err := verifyHostAuth(payload, key, testChallenge)
		if err != nil {
			serverDone <- err
			return
		}
		bridge := fmt.Sprintf(`{"type":"bridge","connected":true,"proof":"%s"}`, hex.EncodeToString(appProof(key, testChallenge, nonce)))
		if err := frame.Write(conn, []byte(bridge), frame.MaxHostToBrowser); err != nil {
			serverDone <- err
			return
		}
		forwarded, err := frame.Read(conn, frame.MaxBrowserToHost)
		if err != nil {
			serverDone <- err
			return
		}
		serverReceived <- forwarded
		serverDone <- frame.Write(conn, response, frame.MaxHostToBrowser)
	}()

	inR, inW, outR, outW := pipePair()
	defer inW.Close()
	done := run(t, inR, outW, Options{
		Kind: endpoint.KindWindows,
		LoadEndpoint: func() (endpoint.Descriptor, error) {
			return endpoint.Descriptor{Kind: endpoint.KindWindows, Port: port, Proof: testProofHex}, nil
		},
		Dial:              transport.Dial,
		InitialRetryDelay: 5 * time.Millisecond,
		MaxRetryDelay:     10 * time.Millisecond,
		HandshakeTimeout:  time.Second,
		WriteTimeout:      time.Second,
	})
	assertFrame(t, outR, connectedTrue)
	writeFrame(t, inW, request)
	select {
	case got := <-serverReceived:
		if !bytes.Equal(got, request) {
			t.Fatalf("desktop received %q, want %q", got, request)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("desktop did not receive the browser request")
	}
	assertFrame(t, outR, response)
	if err := waitResult(t, serverDone, "desktop"); err != nil {
		t.Fatalf("desktop: %v", err)
	}
	inW.Close()
	if err := waitResult(t, done, "host"); err != nil {
		t.Fatalf("Run: %v", err)
	}
}

func TestHostToBrowserOversizeDisconnectsWithoutForwarding(t *testing.T) {
	inR, inW, outR, outW := pipePair()
	defer inW.Close()

	calls := make(chan dialCall, 2)
	done := run(t, inR, outW, Options{
		Kind: endpoint.KindUnix,
		LoadEndpoint: func() (endpoint.Descriptor, error) {
			return endpoint.Descriptor{Kind: endpoint.KindUnix, Socket: "/run/codekiln/private/bridge.sock"}, nil
		},
		Dial:              pipeDial(calls, nil),
		InitialRetryDelay: 5 * time.Millisecond,
		MaxRetryDelay:     10 * time.Millisecond,
		HandshakeTimeout:  time.Second,
		WriteTimeout:      time.Second,
	})

	call := waitCall(t, calls, 2*time.Second)
	defer call.server.Close()
	go func() {
		_ = frame.Write(call.server, connectedTrue, frame.MaxHostToBrowser)
		var header [4]byte
		binary.LittleEndian.PutUint32(header[:], frame.MaxHostToBrowser+1)
		_, _ = call.server.Write(header[:])
	}()
	assertFrame(t, outR, connectedTrue)
	assertFrame(t, outR, connectedFalse)

	inW.Close()
	if err := waitResult(t, done, "host"); err != nil {
		t.Fatalf("Run: %v", err)
	}
}

func TestBrowserOversizeFrameStopsHost(t *testing.T) {
	inR, inW, _, outW := pipePair()
	defer inW.Close()
	done := run(t, inR, outW, Options{
		Kind:              endpoint.KindUnix,
		LoadEndpoint:      func() (endpoint.Descriptor, error) { return endpoint.Descriptor{}, errors.New("desktop not running") },
		Dial:              pipeDial(nil, nil),
		InitialRetryDelay: 10 * time.Millisecond,
		MaxRetryDelay:     20 * time.Millisecond,
		HandshakeTimeout:  time.Second,
		WriteTimeout:      time.Second,
	})
	var header [4]byte
	binary.LittleEndian.PutUint32(header[:], frame.MaxBrowserToHost+1)
	if _, err := inW.Write(header[:]); err != nil {
		t.Fatalf("Write header: %v", err)
	}
	if err := waitResult(t, done, "host"); !errors.Is(err, frame.ErrTooLarge) {
		t.Fatalf("Run error = %v, want ErrTooLarge", err)
	}
}

func TestStdinEOFUnblocksBlockedBrowserWrite(t *testing.T) {
	inR, inW, outR, outW := pipePair()
	defer inW.Close()
	defer outR.Close()
	calls := make(chan dialCall, 2)
	done := run(t, inR, outW, Options{
		Kind: endpoint.KindUnix,
		LoadEndpoint: func() (endpoint.Descriptor, error) {
			return endpoint.Descriptor{Kind: endpoint.KindUnix, Socket: "/run/codekiln/private/bridge.sock"}, nil
		},
		Dial:              pipeDial(calls, nil),
		InitialRetryDelay: 5 * time.Millisecond,
		MaxRetryDelay:     10 * time.Millisecond,
		HandshakeTimeout:  time.Second,
		WriteTimeout:      time.Second,
	})
	call := waitCall(t, calls, 2*time.Second)
	defer call.server.Close()
	handshaken := make(chan struct{})
	go func() {
		_ = frame.Write(call.server, connectedTrue, frame.MaxHostToBrowser)
		close(handshaken)
	}()
	<-handshaken
	// outR is deliberately unread: the host's connected:true write is blocked
	// until Run stops and closes stdout.
	time.Sleep(20 * time.Millisecond)
	inW.Close()
	_ = waitResult(t, done, "host")
}

func TestEmptyDesktopFrameDisconnects(t *testing.T) {
	inR, inW, outR, outW := pipePair()
	defer inW.Close()
	calls := make(chan dialCall, 2)
	done := run(t, inR, outW, Options{
		Kind: endpoint.KindUnix,
		LoadEndpoint: func() (endpoint.Descriptor, error) {
			return endpoint.Descriptor{Kind: endpoint.KindUnix, Socket: "/run/codekiln/private/bridge.sock"}, nil
		},
		Dial:              pipeDial(calls, nil),
		InitialRetryDelay: 5 * time.Millisecond,
		MaxRetryDelay:     10 * time.Millisecond,
		HandshakeTimeout:  time.Second,
		WriteTimeout:      time.Second,
	})
	call := waitCall(t, calls, 2*time.Second)
	defer call.server.Close()
	go func() {
		_ = frame.Write(call.server, connectedTrue, frame.MaxHostToBrowser)
		_ = frame.Write(call.server, nil, frame.MaxHostToBrowser)
	}()
	assertFrame(t, outR, connectedTrue)
	assertFrame(t, outR, connectedFalse)
	inW.Close()
	if err := waitResult(t, done, "host"); err != nil {
		t.Fatalf("Run: %v", err)
	}
}

func TestRunRequiresEndpointLoaderAndDialer(t *testing.T) {
	if err := Run(context.Background(), strings.NewReader(""), io.Discard, Options{Kind: endpoint.KindUnix}); err == nil {
		t.Fatal("Run accepted missing dependencies")
	}
}

func TestParseBridgeShape(t *testing.T) {
	for _, payload := range []string{`{"type":"bridge","connected":true,"x":1}`, `{"connected":true}`} {
		if err := parseBridge([]byte(payload), endpoint.KindUnix, ""); err == nil {
			t.Fatalf("parseBridge accepted %q", payload)
		}
	}
	if err := parseBridge(connectedTrue, endpoint.KindUnix, ""); err != nil {
		t.Fatalf("parseBridge: %v", err)
	}
}

type dialCall struct {
	desc   endpoint.Descriptor
	server net.Conn
}

func serveChallenge(t *testing.T, conn net.Conn, key []byte) error {
	t.Helper()
	if err := conn.SetDeadline(time.Now().Add(2 * time.Second)); err != nil {
		return err
	}
	challenge := []byte(`{"type":"challenge","challenge":"` + testChallenge + `"}`)
	if err := frame.Write(conn, challenge, frame.MaxHostToBrowser); err != nil {
		return err
	}
	payload, err := frame.Read(conn, frame.MaxBrowserToHost)
	if err != nil {
		return err
	}
	nonce, err := verifyHostAuth(payload, key, testChallenge)
	if err != nil {
		return err
	}
	bridge := fmt.Sprintf(`{"type":"bridge","connected":true,"proof":"%s"}`, hex.EncodeToString(appProof(key, testChallenge, nonce)))
	return frame.Write(conn, []byte(bridge), frame.MaxHostToBrowser)
}

func runWindowsHandshake(t *testing.T, bridge func(challenge, nonce string) string) error {
	t.Helper()
	key, err := hex.DecodeString(testProofHex)
	if err != nil {
		t.Fatalf("DecodeString: %v", err)
	}
	client, server := net.Pipe()
	defer client.Close()
	defer server.Close()
	serverDone := make(chan error, 1)
	go func() {
		challenge := []byte(`{"type":"challenge","challenge":"` + testChallenge + `"}`)
		if err := frame.Write(server, challenge, frame.MaxHostToBrowser); err != nil {
			serverDone <- err
			return
		}
		payload, err := frame.Read(server, frame.MaxBrowserToHost)
		if err != nil {
			serverDone <- err
			return
		}
		nonce, err := verifyHostAuth(payload, key, testChallenge)
		if err != nil {
			serverDone <- err
			return
		}
		serverDone <- frame.Write(server, []byte(bridge(testChallenge, nonce)), frame.MaxBrowserToHost)
	}()
	handshakeErr := handshake(client, endpoint.KindWindows, testProofHex, time.Second)
	if err := waitResult(t, serverDone, "desktop"); err != nil {
		t.Fatalf("desktop: %v", err)
	}
	return handshakeErr
}

func verifyHostAuth(payload, key []byte, challenge string) (string, error) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(payload, &fields); err != nil {
		return "", err
	}
	if len(fields) != 3 {
		return "", fmt.Errorf("auth frame has %d fields", len(fields))
	}
	var messageType, nonce, proof string
	if err := json.Unmarshal(fields["type"], &messageType); err != nil {
		return "", err
	}
	if err := json.Unmarshal(fields["nonce"], &nonce); err != nil {
		return "", err
	}
	if err := json.Unmarshal(fields["proof"], &proof); err != nil {
		return "", err
	}
	if messageType != "auth" {
		return "", fmt.Errorf("auth type = %q", messageType)
	}
	if !isLowerHex64(nonce) {
		return "", fmt.Errorf("nonce is not 64 lowercase hex characters")
	}
	if want := hex.EncodeToString(hostProof(key, challenge, nonce)); proof != want {
		return "", fmt.Errorf("host proof mismatch")
	}
	return nonce, nil
}

func pipePair() (net.Conn, net.Conn, net.Conn, net.Conn) {
	inR, inW := net.Pipe()
	outR, outW := net.Pipe()
	return inR, inW, outR, outW
}

func pipeDial(calls chan<- dialCall, gate <-chan struct{}) func(context.Context, endpoint.Descriptor) (net.Conn, error) {
	return func(ctx context.Context, desc endpoint.Descriptor) (net.Conn, error) {
		client, server := net.Pipe()
		if calls != nil {
			select {
			case calls <- dialCall{desc: desc, server: server}:
			case <-ctx.Done():
				client.Close()
				server.Close()
				return nil, ctx.Err()
			}
		}
		if gate != nil {
			select {
			case <-gate:
			case <-ctx.Done():
				client.Close()
				server.Close()
				return nil, ctx.Err()
			}
		}
		return client, nil
	}
}

func run(t *testing.T, in io.Reader, out io.Writer, opts Options) <-chan error {
	t.Helper()
	done := make(chan error, 1)
	stopped := make(chan struct{})
	go func() {
		defer close(stopped)
		done <- Run(context.Background(), in, out, opts)
	}()
	t.Cleanup(func() {
		select {
		case <-stopped:
		case <-time.After(2 * time.Second):
			t.Error("host did not stop")
		}
	})
	return done
}

func waitCall(t *testing.T, calls <-chan dialCall, timeout time.Duration) dialCall {
	t.Helper()
	select {
	case call := <-calls:
		return call
	case <-time.After(timeout):
		t.Fatal("host did not dial the desktop")
		return dialCall{}
	}
}

func waitResult(t *testing.T, results <-chan error, what string) error {
	t.Helper()
	select {
	case err := <-results:
		return err
	case <-time.After(2 * time.Second):
		t.Fatalf("%s did not finish", what)
		return nil
	}
}

func assertFrame(t *testing.T, conn net.Conn, want []byte) {
	t.Helper()
	if err := conn.SetReadDeadline(time.Now().Add(2 * time.Second)); err != nil {
		t.Fatalf("SetReadDeadline: %v", err)
	}
	payload, err := frame.Read(conn, frame.MaxHostToBrowser)
	if err != nil {
		t.Fatalf("Read frame: %v", err)
	}
	if err := conn.SetReadDeadline(time.Time{}); err != nil {
		t.Fatalf("clear deadline: %v", err)
	}
	if !bytes.Equal(payload, want) {
		t.Fatalf("frame = %q, want %q", payload, want)
	}
}

func assertServerFrame(t *testing.T, conn net.Conn, want []byte) {
	t.Helper()
	if err := conn.SetReadDeadline(time.Now().Add(2 * time.Second)); err != nil {
		t.Fatalf("SetReadDeadline: %v", err)
	}
	payload, err := frame.Read(conn, frame.MaxBrowserToHost)
	if err != nil {
		t.Fatalf("Read desktop frame: %v", err)
	}
	if err := conn.SetReadDeadline(time.Time{}); err != nil {
		t.Fatalf("clear deadline: %v", err)
	}
	if !bytes.Equal(payload, want) {
		t.Fatalf("desktop frame = %q, want %q", payload, want)
	}
}

func expectNoFrame(t *testing.T, conn net.Conn, wait time.Duration) {
	t.Helper()
	if err := conn.SetReadDeadline(time.Now().Add(wait)); err != nil {
		t.Fatalf("SetReadDeadline: %v", err)
	}
	payload, err := frame.Read(conn, frame.MaxHostToBrowser)
	if err == nil {
		t.Fatalf("unexpected frame %q", payload)
	}
	var netErr net.Error
	if !errors.As(err, &netErr) || !netErr.Timeout() {
		t.Fatalf("Read error = %v, want timeout", err)
	}
	if err := conn.SetReadDeadline(time.Time{}); err != nil {
		t.Fatalf("clear deadline: %v", err)
	}
}

func expectNoServerFrame(t *testing.T, conn net.Conn, wait time.Duration) {
	t.Helper()
	if err := conn.SetReadDeadline(time.Now().Add(wait)); err != nil {
		t.Fatalf("SetReadDeadline: %v", err)
	}
	payload, err := frame.Read(conn, frame.MaxBrowserToHost)
	if err == nil {
		t.Fatalf("unexpected desktop frame %q", payload)
	}
	var netErr net.Error
	if !errors.As(err, &netErr) || !netErr.Timeout() {
		t.Fatalf("Read error = %v, want timeout", err)
	}
	if err := conn.SetReadDeadline(time.Time{}); err != nil {
		t.Fatalf("clear deadline: %v", err)
	}
}

func writeFrame(t *testing.T, conn net.Conn, payload []byte) {
	t.Helper()
	if err := frame.Write(conn, payload, frame.MaxBrowserToHost); err != nil {
		t.Fatalf("Write frame: %v", err)
	}
}

func framed(t *testing.T, payload []byte) []byte {
	t.Helper()
	var buffer bytes.Buffer
	if err := frame.Write(&buffer, payload, frame.MaxHostToBrowser); err != nil {
		t.Fatalf("frame.Write: %v", err)
	}
	return buffer.Bytes()
}

type scriptedConn struct {
	reader  *bytes.Reader
	written bytes.Buffer
	mu      sync.Mutex
}

func (c *scriptedConn) Read(p []byte) (int, error) { return c.reader.Read(p) }

func (c *scriptedConn) Write(p []byte) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.written.Write(p)
}

func (c *scriptedConn) Close() error                     { return nil }
func (c *scriptedConn) LocalAddr() net.Addr              { return dummyAddr("local") }
func (c *scriptedConn) RemoteAddr() net.Addr             { return dummyAddr("remote") }
func (c *scriptedConn) SetDeadline(time.Time) error      { return nil }
func (c *scriptedConn) SetReadDeadline(time.Time) error  { return nil }
func (c *scriptedConn) SetWriteDeadline(time.Time) error { return nil }

type dummyAddr string

func (d dummyAddr) Network() string { return "dummy" }
func (d dummyAddr) String() string  { return string(d) }
