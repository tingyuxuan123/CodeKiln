// Package frame reads and writes Chrome native messaging frames.
//
// Both directions are a 4-byte unsigned little-endian length followed by that
// many UTF-8 JSON bytes. Chrome limits messages to the host to 64 MiB and
// messages from the host to 1 MiB.
package frame

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"
)

const (
	// MaxBrowserToHost is Chrome's limit for extension -> native host frames.
	MaxBrowserToHost = 64 << 20
	// MaxHostToBrowser is Chrome's limit for native host -> extension frames.
	MaxHostToBrowser = 1 << 20
)

// ErrTooLarge reports a frame whose declared size exceeds the caller's limit.
var ErrTooLarge = errors.New("frame too large")

// Read reads one length-prefixed frame and returns its payload.
func Read(r io.Reader, limit int) ([]byte, error) {
	if limit < 0 {
		return nil, fmt.Errorf("frame: negative limit %d", limit)
	}
	var header [4]byte
	n, err := io.ReadFull(r, header[:])
	if err != nil {
		if errors.Is(err, io.EOF) {
			if n == 0 {
				return nil, io.EOF
			}
			return nil, io.ErrUnexpectedEOF
		}
		return nil, err
	}
	size := binary.LittleEndian.Uint32(header[:])
	if uint64(size) > uint64(limit) {
		return nil, ErrTooLarge
	}
	payload := make([]byte, int(size))
	if _, err := io.ReadFull(r, payload); err != nil {
		if errors.Is(err, io.EOF) {
			return nil, io.ErrUnexpectedEOF
		}
		return nil, err
	}
	return payload, nil
}

// Write writes one length-prefixed frame.
func Write(w io.Writer, payload []byte, limit int) error {
	if len(payload) > limit {
		return ErrTooLarge
	}
	var header [4]byte
	binary.LittleEndian.PutUint32(header[:], uint32(len(payload)))
	n, err := w.Write(header[:])
	if err != nil {
		return err
	}
	if n != len(header) {
		return io.ErrShortWrite
	}
	if len(payload) == 0 {
		return nil
	}
	n, err = w.Write(payload)
	if err != nil {
		return err
	}
	if n != len(payload) {
		return io.ErrShortWrite
	}
	return nil
}
