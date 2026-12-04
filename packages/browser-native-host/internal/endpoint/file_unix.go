//go:build !windows

package endpoint

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"syscall"
)

// openSecure opens the descriptor without following symlinks and refuses a
// file another user can read or replace. Main writes it 0600.
func openSecure(path string) (*os.File, error) {
	fd, err := syscall.Open(path, syscall.O_RDONLY|syscall.O_CLOEXEC|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return nil, fmt.Errorf("endpoint: open: %w", err)
	}
	file := os.NewFile(uintptr(fd), path)
	if file == nil {
		_ = syscall.Close(fd)
		return nil, errors.New("endpoint: open: invalid file descriptor")
	}
	info, err := file.Stat()
	if err != nil {
		file.Close()
		return nil, fmt.Errorf("endpoint: stat: %w", err)
	}
	if !info.Mode().IsRegular() {
		file.Close()
		return nil, errors.New("endpoint: descriptor is not a regular file")
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		file.Close()
		return nil, errors.New("endpoint: descriptor has no owner information")
	}
	if stat.Uid != uint32(os.Geteuid()) {
		file.Close()
		return nil, errors.New("endpoint: descriptor is not owned by the current user")
	}
	if info.Mode().Perm()&0o077 != 0 {
		file.Close()
		return nil, errors.New("endpoint: descriptor must not be group or world accessible")
	}
	return file, nil
}

// validateSocketTarget checks that the socket lives in a private directory
// owned by the current user. Main creates that directory 0700.
func validateSocketTarget(socket string) error {
	directory := filepath.Dir(socket)
	info, err := os.Stat(directory)
	if err != nil {
		return fmt.Errorf("endpoint: socket directory: %w", err)
	}
	if !info.IsDir() {
		return errors.New("endpoint: socket parent is not a directory")
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return errors.New("endpoint: socket directory has no owner information")
	}
	if stat.Uid != uint32(os.Geteuid()) {
		return errors.New("endpoint: socket directory is not owned by the current user")
	}
	if info.Mode().Perm()&0o077 != 0 {
		return errors.New("endpoint: socket directory must be private")
	}
	return nil
}
