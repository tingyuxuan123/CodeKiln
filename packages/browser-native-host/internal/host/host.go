// Package host relays Chrome native messaging frames to the CodeKiln desktop.
//
// The host owns the browser port for its whole life. It waits for the desktop
// when it is not running, reports bridge state to the extension, and never
// replays frames from an older desktop generation.
package host

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"regexp"
	"sync"
	"time"

	"github.com/J3n5en/EnsoCode/packages/browser-native-host/internal/endpoint"
	"github.com/J3n5en/EnsoCode/packages/browser-native-host/internal/frame"
)

const (
	defaultInitialRetryDelay = 200 * time.Millisecond
	defaultMaxRetryDelay     = 2 * time.Second
	defaultHandshakeTimeout  = 5 * time.Second
	defaultWriteTimeout      = 30 * time.Second
	maxHandshakeFrame        = 4096
)

var (
	connectedTrue       = []byte(`{"type":"bridge","connected":true}`)
	connectedFalse      = []byte(`{"type":"bridge","connected":false}`)
	lowerHex64          = regexp.MustCompile(`^[0-9a-f]{64}$`)
	errDesktopHandshake = errors.New("host: desktop handshake failed")
)

// Options are the injected dependencies and timing knobs. Production callers
// leave the durations at zero; tests shorten them.
type Options struct {
	Kind              endpoint.Kind
	LoadEndpoint      func() (endpoint.Descriptor, error)
	Dial              func(context.Context, endpoint.Descriptor) (net.Conn, error)
	InitialRetryDelay time.Duration
	MaxRetryDelay     time.Duration
	HandshakeTimeout  time.Duration
	WriteTimeout      time.Duration
}

type host struct {
	in   io.Reader
	out  io.Writer
	opts Options

	outMu sync.Mutex

	mu        sync.Mutex
	current   *session
	pending   net.Conn
	announced bool
	closing   bool

	fatalOnce sync.Once
	fatal     chan error
	cancel    context.CancelFunc
}

type session struct {
	host *host
	conn net.Conn
	wmu  sync.Mutex
	once sync.Once
	done chan struct{}
}

type writeDeadliner interface {
	SetWriteDeadline(time.Time) error
}

// Run relays until stdin ends, the browser output fails, or ctx is cancelled.
// A clean Chrome port close (stdin EOF) returns nil. Run best-effort closes
// stdin and stdout on return so a blocked browser write cannot outlive the
// Chrome port.
func Run(parent context.Context, stdin io.Reader, stdout io.Writer, opts Options) error {
	if opts.Kind != endpoint.KindUnix && opts.Kind != endpoint.KindWindows {
		return errors.New("host: unsupported transport kind")
	}
	if opts.LoadEndpoint == nil || opts.Dial == nil {
		return errors.New("host: endpoint loader and dialer are required")
	}
	if opts.InitialRetryDelay <= 0 {
		opts.InitialRetryDelay = defaultInitialRetryDelay
	}
	if opts.MaxRetryDelay < opts.InitialRetryDelay {
		opts.MaxRetryDelay = max(defaultMaxRetryDelay, opts.InitialRetryDelay)
	}
	if opts.HandshakeTimeout <= 0 {
		opts.HandshakeTimeout = defaultHandshakeTimeout
	}
	if opts.WriteTimeout <= 0 {
		opts.WriteTimeout = defaultWriteTimeout
	}

	ctx, cancel := context.WithCancel(parent)
	h := &host{
		in:     stdin,
		out:    stdout,
		opts:   opts,
		fatal:  make(chan error, 1),
		cancel: cancel,
	}
	inputDone := make(chan error, 1)
	go func() { inputDone <- h.readBrowser() }()
	connectorDone := make(chan struct{})
	go func() {
		defer close(connectorDone)
		h.connectLoop(ctx)
	}()

	var result error
	select {
	case err := <-inputDone:
		if err != nil && !errors.Is(err, io.EOF) {
			result = err
		}
	case err := <-h.fatal:
		result = err
	case <-parent.Done():
		result = parent.Err()
	}
	h.stop()
	<-connectorDone
	return result
}

func (h *host) readBrowser() error {
	for {
		payload, err := frame.Read(h.in, frame.MaxBrowserToHost)
		if err != nil {
			return err
		}
		h.mu.Lock()
		current := h.current
		h.mu.Unlock()
		if current == nil {
			// The desktop is gone. Chrome was told so; never queue a request
			// for a later generation.
			continue
		}
		if err := current.write(payload); err != nil {
			current.close()
		}
	}
}

func (h *host) connectLoop(ctx context.Context) {
	delay := h.opts.InitialRetryDelay
	for {
		if ctx.Err() != nil {
			return
		}
		connected := h.connectOnce(ctx)
		if connected {
			delay = h.opts.InitialRetryDelay
		} else {
			delay = nextDelay(delay, h.opts.MaxRetryDelay)
		}
		if !sleep(ctx, delay) {
			return
		}
	}
}

func (h *host) connectOnce(ctx context.Context) bool {
	descriptor, err := h.opts.LoadEndpoint()
	if err != nil || descriptor.Kind != h.opts.Kind {
		return false
	}
	conn, err := h.opts.Dial(ctx, descriptor)
	if err != nil {
		return false
	}
	if !h.setPending(conn) {
		return false
	}
	handshakeErr := handshake(conn, descriptor.Kind, descriptor.Proof, h.opts.HandshakeTimeout)
	h.clearPending(conn)
	if handshakeErr != nil {
		conn.Close()
		return false
	}

	active := newSession(h, conn)
	if !h.activate(active) {
		active.close()
		h.retire(active)
		return false
	}
	go h.readDesktop(active)
	<-active.done
	h.retire(active)
	return true
}

func (h *host) activate(active *session) bool {
	h.mu.Lock()
	if h.closing {
		h.mu.Unlock()
		return false
	}
	h.current = active
	h.announced = true
	h.mu.Unlock()
	if err := h.writeBrowser(connectedTrue); err != nil {
		h.fail(err)
		return false
	}
	return true
}

func (h *host) retire(active *session) {
	h.mu.Lock()
	tellBrowser := false
	if h.current == active {
		h.current = nil
		tellBrowser = h.announced
		h.announced = false
	}
	closing := h.closing
	h.mu.Unlock()
	if tellBrowser && !closing {
		if err := h.writeBrowser(connectedFalse); err != nil {
			h.fail(err)
		}
	}
}

func (h *host) readDesktop(active *session) {
	defer active.close()
	for {
		payload, err := frame.Read(active.conn, frame.MaxHostToBrowser)
		if err != nil {
			return
		}
		if len(payload) == 0 {
			return
		}
		h.mu.Lock()
		live := !h.closing && h.current == active && h.announced
		h.mu.Unlock()
		if !live {
			return
		}
		if err := h.writeBrowser(payload); err != nil {
			h.fail(err)
			return
		}
	}
}

func (h *host) writeBrowser(payload []byte) error {
	h.outMu.Lock()
	defer h.outMu.Unlock()
	if deadliner, ok := h.out.(writeDeadliner); ok {
		// Native messaging uses a pipe; bound a stalled browser read. Regular
		// files and buffers report that they have no deadline and are left as-is.
		_ = deadliner.SetWriteDeadline(time.Now().Add(h.opts.WriteTimeout))
		defer func() { _ = deadliner.SetWriteDeadline(time.Time{}) }()
	}
	return frame.Write(h.out, payload, frame.MaxHostToBrowser)
}

func (h *host) fail(err error) {
	h.mu.Lock()
	closing := h.closing
	h.mu.Unlock()
	if closing {
		// Shutdown closed a stream under an in-flight write. The browser is
		// already going away; do not turn that into a protocol failure.
		return
	}
	h.fatalOnce.Do(func() {
		h.fatal <- err
		h.cancel()
	})
}

func (h *host) stop() {
	h.mu.Lock()
	h.closing = true
	current := h.current
	pending := h.pending
	h.mu.Unlock()
	if pending != nil {
		pending.Close()
	}
	if current != nil {
		current.close()
	}
	h.cancel()
	if closer, ok := h.in.(io.Closer); ok {
		closer.Close()
	}
	if closer, ok := h.out.(io.Closer); ok {
		// A false frame blocked on a browser that stopped reading must not keep
		// the process alive after Chrome closed stdin.
		closer.Close()
	}
}

func (h *host) setPending(conn net.Conn) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closing {
		conn.Close()
		return false
	}
	h.pending = conn
	return true
}

func (h *host) clearPending(conn net.Conn) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.pending == conn {
		h.pending = nil
	}
}

func newSession(h *host, conn net.Conn) *session {
	return &session{host: h, conn: conn, done: make(chan struct{})}
}

func (s *session) write(payload []byte) error {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	if err := s.conn.SetWriteDeadline(time.Now().Add(s.host.opts.WriteTimeout)); err != nil {
		return err
	}
	if err := frame.Write(s.conn, payload, frame.MaxBrowserToHost); err != nil {
		return err
	}
	return s.conn.SetWriteDeadline(time.Time{})
}

func (s *session) close() {
	s.once.Do(func() {
		s.conn.Close()
		close(s.done)
	})
}

func sleep(ctx context.Context, duration time.Duration) bool {
	timer := time.NewTimer(duration)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

func nextDelay(current, maximum time.Duration) time.Duration {
	next := current * 2
	if next <= 0 || next > maximum {
		return maximum
	}
	return next
}

type authMessage struct {
	Type  string `json:"type"`
	Nonce string `json:"nonce"`
	Proof string `json:"proof"`
}

// handshake authenticates the desktop. Unix sends one bridge frame. Windows
// makes the desktop prove it owns the endpoint's current per-start secret:
// challenge -> auth(nonce, host HMAC) -> bridge(proof, app HMAC).
func handshake(conn net.Conn, kind endpoint.Kind, proofHex string, timeout time.Duration) error {
	if timeout <= 0 {
		timeout = defaultHandshakeTimeout
	}
	if err := conn.SetDeadline(time.Now().Add(timeout)); err != nil {
		return err
	}
	defer conn.SetDeadline(time.Time{})

	if kind == endpoint.KindWindows {
		return windowsHandshake(conn, proofHex)
	}
	payload, err := frame.Read(conn, maxHandshakeFrame)
	if err != nil {
		return errDesktopHandshake
	}
	if err := parseBridge(payload, endpoint.KindUnix, ""); err != nil {
		return errDesktopHandshake
	}
	return nil
}

func windowsHandshake(conn net.Conn, proofHex string) error {
	key, err := hex.DecodeString(proofHex)
	if err != nil || len(key) != 32 {
		return errDesktopHandshake
	}
	payload, err := frame.Read(conn, maxHandshakeFrame)
	if err != nil {
		return errDesktopHandshake
	}
	challenge, err := parseChallenge(payload)
	if err != nil {
		return errDesktopHandshake
	}
	nonce, err := newNonce()
	if err != nil {
		return err
	}
	auth, err := json.Marshal(authMessage{
		Type:  "auth",
		Nonce: nonce,
		Proof: hex.EncodeToString(hostProof(key, challenge, nonce)),
	})
	if err != nil {
		return err
	}
	if err := frame.Write(conn, auth, maxHandshakeFrame); err != nil {
		return errDesktopHandshake
	}
	payload, err = frame.Read(conn, maxHandshakeFrame)
	if err != nil {
		return errDesktopHandshake
	}
	expected := hex.EncodeToString(appProof(key, challenge, nonce))
	if err := parseBridge(payload, endpoint.KindWindows, expected); err != nil {
		return errDesktopHandshake
	}
	return nil
}

func parseChallenge(data []byte) (string, error) {
	fields, err := exactObject(data, "type", "challenge")
	if err != nil {
		return "", err
	}
	messageType, err := decodeString(fields["type"])
	if err != nil || messageType != "challenge" {
		return "", errors.New("host: expected a challenge")
	}
	challenge, err := decodeString(fields["challenge"])
	if err != nil || !isLowerHex64(challenge) {
		return "", errors.New("host: malformed challenge")
	}
	return challenge, nil
}

func parseBridge(data []byte, kind endpoint.Kind, expectedProof string) error {
	keys := []string{"type", "connected"}
	if kind == endpoint.KindWindows {
		keys = append(keys, "proof")
	}
	fields, err := exactObject(data, keys...)
	if err != nil {
		return err
	}
	messageType, err := decodeString(fields["type"])
	if err != nil || messageType != "bridge" {
		return errors.New("host: expected a bridge frame")
	}
	connected, err := decodeBool(fields["connected"])
	if err != nil || !connected {
		return errors.New("host: desktop is not connected")
	}
	if kind == endpoint.KindWindows {
		proof, err := decodeString(fields["proof"])
		if err != nil || !isLowerHex64(proof) {
			return errors.New("host: malformed desktop proof")
		}
		if !hmac.Equal([]byte(proof), []byte(expectedProof)) {
			return errors.New("host: desktop proof mismatch")
		}
	}
	return nil
}

func exactObject(data []byte, keys ...string) (map[string]json.RawMessage, error) {
	if len(data) == 0 || len(data) > maxHandshakeFrame {
		return nil, errors.New("host: invalid handshake frame size")
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	var fields map[string]json.RawMessage
	if err := decoder.Decode(&fields); err != nil {
		return nil, err
	}
	if len(fields) == 0 {
		return nil, errors.New("host: handshake is not an object")
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		return nil, errors.New("host: handshake has trailing data")
	}
	if len(fields) != len(keys) {
		return nil, errors.New("host: handshake has unexpected fields")
	}
	for _, key := range keys {
		if _, ok := fields[key]; !ok {
			return nil, fmt.Errorf("host: handshake is missing %q", key)
		}
	}
	return fields, nil
}

func decodeString(raw json.RawMessage) (string, error) {
	var value *string
	if err := json.Unmarshal(raw, &value); err != nil || value == nil {
		return "", errors.New("host: expected a string")
	}
	return *value, nil
}

func decodeBool(raw json.RawMessage) (bool, error) {
	var value *bool
	if err := json.Unmarshal(raw, &value); err != nil || value == nil {
		return false, errors.New("host: expected a boolean")
	}
	return *value, nil
}

func isLowerHex64(value string) bool {
	return lowerHex64.MatchString(value)
}

func newNonce() (string, error) {
	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(raw[:]), nil
}

func hostProof(key []byte, challenge, nonce string) []byte {
	return proofFor(key, "host", challenge, nonce)
}

func appProof(key []byte, challenge, nonce string) []byte {
	return proofFor(key, "app", challenge, nonce)
}

func proofFor(key []byte, scope, challenge, nonce string) []byte {
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(scope + ":" + challenge + ":" + nonce))
	return mac.Sum(nil)
}
