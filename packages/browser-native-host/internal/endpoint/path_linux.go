//go:build linux

package endpoint

// Linux's sockaddr_un.sun_path is 108 bytes including the trailing NUL.
func unixSocketPathLimit() int { return 107 }
