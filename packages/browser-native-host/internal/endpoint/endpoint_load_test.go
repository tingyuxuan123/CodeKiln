//go:build !windows

package endpoint

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLoadUnixDescriptor(t *testing.T) {
	base, socket := fixture(t, `{"socket":"SOCKET"}`)
	endpointPath := writeEndpoint(t, base, `{"socket":"`+socket+`"}`, 0o600)

	got, err := Load(endpointPath, KindUnix)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if got.Socket != socket {
		t.Fatalf("socket = %q, want %q", got.Socket, socket)
	}
}

func TestLoadRejectsEndpointFileThatOthersCanRead(t *testing.T) {
	base, socket := fixture(t, `{"socket":"SOCKET"}`)
	endpointPath := writeEndpoint(t, base, `{"socket":"`+socket+`"}`, 0o644)
	if _, err := Load(endpointPath, KindUnix); err == nil {
		t.Fatal("Load accepted a group/world-readable descriptor")
	}
}

func TestLoadRejectsSymlinkedEndpointFile(t *testing.T) {
	base, socket := fixture(t, `{"socket":"SOCKET"}`)
	real := writeEndpoint(t, base, `{"socket":"`+socket+`"}`, 0o600)
	link := filepath.Join(base, "BrowserBridge", "linked.json")
	if err := os.Symlink(real, link); err != nil {
		t.Fatalf("Symlink: %v", err)
	}
	if _, err := Load(link, KindUnix); err == nil {
		t.Fatal("Load followed a symlinked descriptor")
	}
}

func TestLoadRejectsSocketInPublicDirectory(t *testing.T) {
	base, socket := fixture(t, `{"socket":"SOCKET"}`)
	if err := os.Chmod(filepath.Dir(socket), 0o755); err != nil {
		t.Fatalf("Chmod: %v", err)
	}
	endpointPath := writeEndpoint(t, base, `{"socket":"`+socket+`"}`, 0o600)
	if _, err := Load(endpointPath, KindUnix); err == nil {
		t.Fatal("Load accepted a world-traversable socket directory")
	}
}

func TestLoadRejectsDescriptorsLargerThanTheLimit(t *testing.T) {
	base, _ := fixture(t, `{"socket":"SOCKET"}`)
	endpointPath := writeEndpoint(t, base, `{"socket":"`+strings.Repeat("a", maxDescriptor)+`"}`, 0o600)
	if _, err := Load(endpointPath, KindUnix); err == nil {
		t.Fatal("Load accepted an oversized descriptor")
	}
}

func TestLoadWindowsShapeOnUnixFileSecurity(t *testing.T) {
	base, _ := fixture(t, `{"socket":"SOCKET"}`)
	endpointPath := writeEndpoint(t, base, `{"port":45871,"proof":"`+validProof+`"}`, 0o600)
	got, err := Load(endpointPath, KindWindows)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if got.Port != 45871 || got.Proof != validProof {
		t.Fatalf("descriptor = %+v", got)
	}
}

func fixture(t *testing.T, _ string) (string, string) {
	t.Helper()
	base, err := os.MkdirTemp("", "codekiln-endpoint-")
	if err != nil {
		t.Fatalf("MkdirTemp: %v", err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(base) })
	if err := os.Chmod(base, 0o700); err != nil {
		t.Fatalf("Chmod base: %v", err)
	}
	bridge := filepath.Join(base, "BrowserBridge")
	if err := os.Mkdir(bridge, 0o700); err != nil {
		t.Fatalf("Mkdir: %v", err)
	}
	socketDir := filepath.Join(base, "run")
	if err := os.Mkdir(socketDir, 0o700); err != nil {
		t.Fatalf("Mkdir socket: %v", err)
	}
	return base, filepath.Join(socketDir, "bridge.sock")
}

func writeEndpoint(t *testing.T, base, contents string, mode os.FileMode) string {
	t.Helper()
	path := filepath.Join(base, "BrowserBridge", "endpoint.json")
	if err := os.WriteFile(path, []byte(contents), mode); err != nil {
		t.Fatalf("WriteFile: %v", err)
	}
	if err := os.Chmod(path, mode); err != nil {
		t.Fatalf("Chmod: %v", err)
	}
	return path
}
