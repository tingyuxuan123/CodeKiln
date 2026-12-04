// Package transport dials the desktop bridge advertised by endpoint.json.
package transport

import (
	"context"
	"errors"
	"fmt"
	"net"
	"strconv"
	"time"

	"github.com/J3n5en/EnsoCode/packages/browser-native-host/internal/endpoint"
)

const dialTimeout = 5 * time.Second

// Dial opens the local desktop connection. Windows descriptors are always
// dialed at literal 127.0.0.1, never a hostname or another interface.
func Dial(ctx context.Context, descriptor endpoint.Descriptor) (net.Conn, error) {
	dialer := net.Dialer{Timeout: dialTimeout}
	switch descriptor.Kind {
	case endpoint.KindUnix:
		if err := verifyUnixTarget(descriptor.Socket); err != nil {
			return nil, err
		}
		conn, err := dialer.DialContext(ctx, "unix", descriptor.Socket)
		if err != nil {
			return nil, err
		}
		if err := verifyUnixPeer(conn); err != nil {
			conn.Close()
			return nil, err
		}
		return conn, nil
	case endpoint.KindWindows:
		if descriptor.Port < 1 || descriptor.Port > 65535 {
			return nil, errors.New("transport: invalid loopback port")
		}
		return dialer.DialContext(ctx, "tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(descriptor.Port)))
	default:
		return nil, fmt.Errorf("transport: unsupported descriptor kind %d", descriptor.Kind)
	}
}
