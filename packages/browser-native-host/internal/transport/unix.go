//go:build !windows

package transport

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"syscall"
)

func verifyUnixTarget(socket string) error {
	directory := filepath.Dir(socket)
	dirInfo, err := os.Stat(directory)
	if err != nil {
		return fmt.Errorf("transport: socket directory: %w", err)
	}
	dirStat, ok := dirInfo.Sys().(*syscall.Stat_t)
	if !ok || dirStat.Uid != uint32(os.Geteuid()) || !dirInfo.IsDir() || dirInfo.Mode().Perm()&0o077 != 0 {
		return errors.New("transport: socket directory is not private to the current user")
	}

	info, err := os.Lstat(socket)
	if err != nil {
		return fmt.Errorf("transport: socket: %w", err)
	}
	if info.Mode()&os.ModeSocket == 0 {
		return errors.New("transport: endpoint is not a Unix socket")
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || stat.Uid != uint32(os.Geteuid()) {
		return errors.New("transport: socket is not owned by the current user")
	}
	if info.Mode().Perm()&0o022 != 0 {
		return errors.New("transport: socket must not be group or world writable")
	}
	return nil
}
