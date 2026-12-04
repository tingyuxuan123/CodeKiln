// Package endpoint reads the desktop bridge descriptor.
//
// The descriptor is written by CodeKiln's main process to
// <UserConfigDir>/CodeKiln/BrowserBridge/endpoint.json. On macOS that is
// ~/Library/Application Support, on Windows %APPDATA%, and on Linux
// $XDG_CONFIG_HOME or ~/.config.
package endpoint

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strconv"
)

const maxDescriptor = 4096

var lowerHex64 = regexp.MustCompile(`^[0-9a-f]{64}$`)

// Kind is the transport the desktop advertised.
type Kind int

const (
	// KindUnix is a local Unix domain socket. macOS and Linux use it.
	KindUnix Kind = iota
	// KindWindows is a loopback TCP port with a per-start proof. Windows uses it.
	KindWindows
)

// Descriptor is one validated endpoint.json.
type Descriptor struct {
	Kind   Kind
	Socket string
	Port   int
	Proof  string
}

// KindForOS maps a Go runtime.GOOS value to the descriptor shape.
func KindForOS(goos string) (Kind, error) {
	switch goos {
	case "darwin", "linux":
		return KindUnix, nil
	case "windows":
		return KindWindows, nil
	default:
		return 0, fmt.Errorf("endpoint: unsupported platform %q", goos)
	}
}

// DefaultPath returns <UserConfigDir>/CodeKiln/BrowserBridge/endpoint.json.
func DefaultPath() (string, error) {
	config, err := os.UserConfigDir()
	if err != nil {
		return "", fmt.Errorf("endpoint: user config dir: %w", err)
	}
	if config == "" {
		return "", errors.New("endpoint: empty user config dir")
	}
	return filepath.Join(config, "CodeKiln", "BrowserBridge", "endpoint.json"), nil
}

// Load reads and validates the descriptor file. It is called again on every
// reconnect attempt so a restarted desktop's new endpoint is picked up.
func Load(path string, kind Kind) (Descriptor, error) {
	file, err := openSecure(path)
	if err != nil {
		return Descriptor{}, err
	}
	data, readErr := io.ReadAll(io.LimitReader(file, maxDescriptor+1))
	closeErr := file.Close()
	if readErr != nil {
		return Descriptor{}, readErr
	}
	if closeErr != nil {
		return Descriptor{}, closeErr
	}
	if len(data) > maxDescriptor {
		return Descriptor{}, errors.New("endpoint: descriptor is too large")
	}
	descriptor, err := Parse(data, kind)
	if err != nil {
		return Descriptor{}, err
	}
	if kind == KindUnix {
		if err := validateSocketTarget(descriptor.Socket); err != nil {
			return Descriptor{}, err
		}
	}
	return descriptor, nil
}

// Parse validates one descriptor document. It does not touch the filesystem;
// Load performs the ownership and directory checks.
func Parse(data []byte, kind Kind) (Descriptor, error) {
	switch kind {
	case KindUnix:
		fields, err := exactObject(data, "socket")
		if err != nil {
			return Descriptor{}, fmt.Errorf("endpoint: %w", err)
		}
		socket, err := decodeString(fields["socket"])
		if err != nil {
			return Descriptor{}, fmt.Errorf("endpoint: socket: %w", err)
		}
		if err := validateSocketPath(socket); err != nil {
			return Descriptor{}, err
		}
		return Descriptor{Kind: KindUnix, Socket: socket}, nil
	case KindWindows:
		fields, err := exactObject(data, "port", "proof")
		if err != nil {
			return Descriptor{}, fmt.Errorf("endpoint: %w", err)
		}
		port, err := decodePort(fields["port"])
		if err != nil {
			return Descriptor{}, fmt.Errorf("endpoint: port: %w", err)
		}
		proof, err := decodeString(fields["proof"])
		if err != nil {
			return Descriptor{}, fmt.Errorf("endpoint: proof: %w", err)
		}
		if !lowerHex64.MatchString(proof) {
			return Descriptor{}, errors.New("endpoint: proof must be 64 lowercase hex characters")
		}
		return Descriptor{Kind: KindWindows, Port: port, Proof: proof}, nil
	default:
		return Descriptor{}, errors.New("endpoint: unknown descriptor kind")
	}
}

func validateSocketPath(socket string) error {
	if socket == "" {
		return errors.New("endpoint: socket path is empty")
	}
	if len(socket) > unixSocketPathLimit() {
		return fmt.Errorf("endpoint: socket path is longer than %d bytes", unixSocketPathLimit())
	}
	if !path.IsAbs(socket) {
		return errors.New("endpoint: socket path must be absolute")
	}
	if path.Clean(socket) != socket {
		return errors.New("endpoint: socket path must be clean")
	}
	for _, r := range socket {
		if r < 0x20 || r == 0x7f {
			return errors.New("endpoint: socket path contains a control character")
		}
	}
	return nil
}

func exactObject(data []byte, keys ...string) (map[string]json.RawMessage, error) {
	if len(data) == 0 {
		return nil, errors.New("empty descriptor")
	}
	if len(data) > maxDescriptor {
		return nil, errors.New("descriptor is too large")
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	var fields map[string]json.RawMessage
	if err := decoder.Decode(&fields); err != nil {
		return nil, err
	}
	if len(fields) == 0 {
		return nil, errors.New("descriptor is not a non-empty object")
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		return nil, errors.New("descriptor has trailing data")
	}
	if len(fields) != len(keys) {
		return nil, errors.New("descriptor has unexpected fields")
	}
	for _, key := range keys {
		if _, ok := fields[key]; !ok {
			return nil, fmt.Errorf("descriptor is missing %q", key)
		}
	}
	return fields, nil
}

func decodeString(raw json.RawMessage) (string, error) {
	var value *string
	if err := json.Unmarshal(raw, &value); err != nil {
		return "", errors.New("expected a string")
	}
	if value == nil {
		return "", errors.New("expected a string")
	}
	return *value, nil
}

func decodePort(raw json.RawMessage) (int, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] < '0' || trimmed[0] > '9' {
		return 0, errors.New("expected an integer")
	}
	var number json.Number
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	if err := decoder.Decode(&number); err != nil {
		return 0, errors.New("expected an integer")
	}
	value, err := strconv.Atoi(number.String())
	if err != nil || value < 1 || value > 65535 {
		return 0, errors.New("expected a port in 1..65535")
	}
	return value, nil
}
