//go:build windows

package transport

import (
	"errors"
	"net"
)

func verifyUnixTarget(string) error { return errors.New("transport: Unix sockets are not supported") }
func verifyUnixPeer(net.Conn) error { return errors.New("transport: Unix sockets are not supported") }
