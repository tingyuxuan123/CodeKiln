//go:build !linux && !windows

package transport

import "net"

// The private, user-owned socket directory is the peer check on platforms
// without SO_PEERCRED. Linux adds the kernel's peer UID on top.
func verifyUnixPeer(net.Conn) error { return nil }
