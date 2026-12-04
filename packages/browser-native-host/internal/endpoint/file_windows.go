//go:build windows

package endpoint

import (
	"errors"
	"fmt"
	"os"
	"syscall"
)

func openSecure(path string) (*os.File, error) {
	wide, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		return nil, fmt.Errorf("endpoint: path: %w", err)
	}
	// Share delete so Main's atomic rename of endpoint.json never trips over
	// this read, and do not follow a reparse point substituted for the file.
	handle, err := syscall.CreateFile(
		wide,
		syscall.GENERIC_READ,
		syscall.FILE_SHARE_READ|syscall.FILE_SHARE_WRITE|syscall.FILE_SHARE_DELETE,
		nil,
		syscall.OPEN_EXISTING,
		syscall.FILE_ATTRIBUTE_NORMAL|syscall.FILE_FLAG_OPEN_REPARSE_POINT,
		0,
	)
	if err != nil {
		return nil, fmt.Errorf("endpoint: open: %w", err)
	}
	var info syscall.ByHandleFileInformation
	if err := syscall.GetFileInformationByHandle(handle, &info); err != nil {
		_ = syscall.CloseHandle(handle)
		return nil, fmt.Errorf("endpoint: stat: %w", err)
	}
	if info.FileAttributes&syscall.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
		_ = syscall.CloseHandle(handle)
		return nil, errors.New("endpoint: descriptor is a reparse point")
	}
	if info.FileAttributes&syscall.FILE_ATTRIBUTE_DIRECTORY != 0 {
		_ = syscall.CloseHandle(handle)
		return nil, errors.New("endpoint: descriptor is not a regular file")
	}
	file := os.NewFile(uintptr(handle), path)
	if file == nil {
		_ = syscall.CloseHandle(handle)
		return nil, errors.New("endpoint: open: invalid file handle")
	}
	return file, nil
}

func validateSocketTarget(string) error {
	return errors.New("endpoint: Unix sockets are not supported on Windows")
}
