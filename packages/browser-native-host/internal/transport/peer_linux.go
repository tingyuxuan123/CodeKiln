//go:build linux

package transport

import (
	"errors"
	"net"
	"os"
	"syscall"
)

func verifyUnixPeer(conn net.Conn) error {
	unixConn, ok := conn.(*net.UnixConn)
	if !ok {
		return errors.New("transport: not a Unix connection")
	}
	raw, err := unixConn.SyscallConn()
	if err != nil {
		return err
	}
	var credentials *syscall.Ucred
	var sockErr error
	if err := raw.Control(func(fd uintptr) {
		credentials, sockErr = syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED)
	}); err != nil {
		return err
	}
	if sockErr != nil {
		return sockErr
	}
	if credentials == nil {
		return errors.New("transport: missing peer credentials")
	}
	if credentials.Uid != uint32(os.Geteuid()) {
		return errors.New("transport: socket peer is not the current user")
	}
	return nil
}
