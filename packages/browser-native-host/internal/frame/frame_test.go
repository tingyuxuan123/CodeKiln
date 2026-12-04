package frame

import (
	"bytes"
	"encoding/binary"
	"errors"
	"io"
	"strings"
	"testing"
)

func TestRoundTripUsesLittleEndianLengthPrefix(t *testing.T) {
	var buffer bytes.Buffer
	if err := Write(&buffer, []byte("hello"), 64); err != nil {
		t.Fatalf("Write: %v", err)
	}
	header := buffer.Bytes()[:4]
	if got, want := binary.LittleEndian.Uint32(header), uint32(5); got != want {
		t.Fatalf("header = %d, want %d", got, want)
	}

	payload, err := Read(&buffer, 64)
	if err != nil {
		t.Fatalf("Read: %v", err)
	}
	if string(payload) != "hello" {
		t.Fatalf("payload = %q", payload)
	}
}

func TestReadRejectsFrameOverLimitBeforeReadingBody(t *testing.T) {
	var header [4]byte
	binary.LittleEndian.PutUint32(header[:], 1024)

	_, err := Read(bytes.NewReader(header[:]), 1023)
	if !errors.Is(err, ErrTooLarge) {
		t.Fatalf("Read error = %v, want ErrTooLarge", err)
	}
}

func TestReadAcceptsFrameAtLimit(t *testing.T) {
	var buffer bytes.Buffer
	payload := bytes.Repeat([]byte("x"), 32)
	if err := Write(&buffer, payload, len(payload)); err != nil {
		t.Fatalf("Write: %v", err)
	}
	got, err := Read(&buffer, len(payload))
	if err != nil {
		t.Fatalf("Read: %v", err)
	}
	if !bytes.Equal(got, payload) {
		t.Fatal("payload mismatch")
	}
}

func TestReadHandlesFragmentedInput(t *testing.T) {
	var buffer bytes.Buffer
	if err := Write(&buffer, []byte(`{"type":"bridge"}`), 64); err != nil {
		t.Fatalf("Write: %v", err)
	}
	payload, err := Read(oneByteReader{reader: &buffer}, 64)
	if err != nil {
		t.Fatalf("Read: %v", err)
	}
	if string(payload) != `{"type":"bridge"}` {
		t.Fatalf("payload = %q", payload)
	}
}

func TestReadDistinguishesEOFFromTruncatedFrame(t *testing.T) {
	if _, err := Read(bytes.NewReader(nil), 64); !errors.Is(err, io.EOF) {
		t.Fatalf("empty input error = %v, want EOF", err)
	}
	if _, err := Read(bytes.NewReader([]byte{1, 0}), 64); !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Fatalf("truncated header error = %v, want unexpected EOF", err)
	}

	var buffer bytes.Buffer
	if err := Write(&buffer, []byte("hello"), 64); err != nil {
		t.Fatalf("Write: %v", err)
	}
	full := buffer.Bytes()
	if _, err := Read(bytes.NewReader(full[:len(full)-1]), 64); !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Fatalf("truncated body error = %v, want unexpected EOF", err)
	}
}

func TestWriteRejectsOversizedPayload(t *testing.T) {
	var buffer bytes.Buffer
	err := Write(&buffer, bytes.Repeat([]byte("x"), 65), 64)
	if !errors.Is(err, ErrTooLarge) {
		t.Fatalf("Write error = %v, want ErrTooLarge", err)
	}
	if buffer.Len() != 0 {
		t.Fatal("Write wrote bytes before rejecting the payload")
	}
}

func TestWritePropagatesShortWrites(t *testing.T) {
	err := Write(shortWriter{remaining: 2}, []byte("hello"), 64)
	if err == nil {
		t.Fatal("Write succeeded with a short writer")
	}
}

func TestEmptyFrameRoundTrips(t *testing.T) {
	var buffer bytes.Buffer
	if err := Write(&buffer, nil, 64); err != nil {
		t.Fatalf("Write: %v", err)
	}
	payload, err := Read(&buffer, 64)
	if err != nil {
		t.Fatalf("Read: %v", err)
	}
	if len(payload) != 0 {
		t.Fatalf("payload = %q, want empty", payload)
	}
}

func TestLimitsMatchChromeNativeMessaging(t *testing.T) {
	if MaxBrowserToHost != 64<<20 {
		t.Fatalf("MaxBrowserToHost = %d", MaxBrowserToHost)
	}
	if MaxHostToBrowser != 1<<20 {
		t.Fatalf("MaxHostToBrowser = %d", MaxHostToBrowser)
	}
	if !strings.EqualFold("ok", "OK") {
		t.Fatal("unreachable")
	}
}

type oneByteReader struct {
	reader io.Reader
}

func (r oneByteReader) Read(p []byte) (int, error) {
	if len(p) > 1 {
		p = p[:1]
	}
	return r.reader.Read(p)
}

type shortWriter struct {
	remaining int
}

func (w shortWriter) Write(p []byte) (int, error) {
	if w.remaining <= 0 {
		return 0, io.ErrShortWrite
	}
	n := w.remaining
	if n > len(p) {
		n = len(p)
	}
	w.remaining -= n
	if n < len(p) {
		return n, io.ErrShortWrite
	}
	return n, nil
}
