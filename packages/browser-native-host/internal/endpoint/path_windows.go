//go:build windows

package endpoint

// Unix descriptors are never loaded on Windows, but the shared parser still
// compiles. Use the smaller common limit so cross-kind tests are honest.
func unixSocketPathLimit() int { return 103 }
