//go:build !windows

package transport

import (
	"context"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/J3n5en/EnsoCode/packages/browser-native-host/internal/endpoint"
)

func TestDialUnixPrivateSocket(t *testing.T) {
	dir := privateDir(t)
	socket := filepath.Join(dir, "bridge.sock")
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatalf("Listen: %v", err)
	}
	defer listener.Close()
	if err := os.Chmod(socket, 0o600); err != nil {
		t.Fatalf("Chmod socket: %v", err)
	}
	go echoOnce(listener)

	conn, err := Dial(context.Background(), endpoint.Descriptor{Kind: endpoint.KindUnix, Socket: socket})
	if err != nil {
		t.Fatalf("Dial: %v", err)
	}
	defer conn.Close()
	exchange(t, conn)
}

func TestDialUnixRejectsWorldWritableSocket(t *testing.T) {
	dir := privateDir(t)
	socket := filepath.Join(dir, "bridge.sock")
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatalf("Listen: %v", err)
	}
	defer listener.Close()
	if err := os.Chmod(socket, 0o666); err != nil {
		t.Fatalf("Chmod: %v", err)
	}
	if _, err := Dial(context.Background(), endpoint.Descriptor{Kind: endpoint.KindUnix, Socket: socket}); err == nil {
		t.Fatal("Dial accepted a world-writable socket")
	}
}

func TestDialUnixRejectsPublicSocketDirectory(t *testing.T) {
	dir, err := os.MkdirTemp("", "codekiln-public-")
	if err != nil {
		t.Fatalf("MkdirTemp: %v", err)
	}
	defer os.RemoveAll(dir)
	if err := os.Chmod(dir, 0o755); err != nil {
		t.Fatalf("Chmod: %v", err)
	}
	socket := filepath.Join(dir, "bridge.sock")
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatalf("Listen: %v", err)
	}
	defer listener.Close()
	if _, err := Dial(context.Background(), endpoint.Descriptor{Kind: endpoint.KindUnix, Socket: socket}); err == nil {
		t.Fatal("Dial accepted a socket in a public directory")
	}
}

func TestDialUnixRejectsNonSocket(t *testing.T) {
	dir := privateDir(t)
	file := filepath.Join(dir, "bridge.sock")
	if err := os.WriteFile(file, []byte("not a socket"), 0o600); err != nil {
		t.Fatalf("WriteFile: %v", err)
	}
	if _, err := Dial(context.Background(), endpoint.Descriptor{Kind: endpoint.KindUnix, Socket: file}); err == nil {
		t.Fatal("Dial accepted a regular file as a socket")
	}
}

func TestDialWindowsLoopback(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("Listen: %v", err)
	}
	defer listener.Close()
	go echoOnce(listener)
	port := listener.Addr().(*net.TCPAddr).Port

	conn, err := Dial(context.Background(), endpoint.Descriptor{
		Kind:  endpoint.KindWindows,
		Port:  port,
		Proof: "proof",
	})
	if err != nil {
		t.Fatalf("Dial: %v", err)
	}
	defer conn.Close()
	exchange(t, conn)
}

func TestDialHonorsCancelledContext(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := Dial(ctx, endpoint.Descriptor{Kind: endpoint.KindWindows, Port: 1, Proof: "x"}); err == nil {
		t.Fatal("Dial ignored a cancelled context")
	}
}

func privateDir(t *testing.T) string {
	t.Helper()
	dir, err := os.MkdirTemp("", "codekiln-socket-")
	if err != nil {
		t.Fatalf("MkdirTemp: %v", err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	if err := os.Chmod(dir, 0o700); err != nil {
		t.Fatalf("Chmod: %v", err)
	}
	return dir
}

func echoOnce(listener net.Listener) {
	conn, err := listener.Accept()
	if err != nil {
		return
	}
	defer conn.Close()
	_, _ = io.Copy(conn, conn)
}

func exchange(t *testing.T, conn net.Conn) {
	t.Helper()
	if err := conn.SetDeadline(time.Now().Add(2 * time.Second)); err != nil {
		t.Fatalf("SetDeadline: %v", err)
	}
	if _, err := conn.Write([]byte("ping")); err != nil {
		t.Fatalf("Write: %v", err)
	}
	buffer := make([]byte, 4)
	if _, err := io.ReadFull(conn, buffer); err != nil {
		t.Fatalf("ReadFull: %v", err)
	}
	if string(buffer) != "ping" {
		t.Fatalf("echo = %q", buffer)
	}
}

var _ = errors.Is
