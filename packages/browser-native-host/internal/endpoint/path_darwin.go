//go:build darwin

package endpoint

// Darwin's sockaddr_un.sun_path is 104 bytes including the trailing NUL.
func unixSocketPathLimit() int { return 103 }
