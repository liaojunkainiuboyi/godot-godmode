package main

import (
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"
)

// Resolve a directory and all reparse points with one open handle instead
// of probing every parent on every dispatch. No path identity is cached.
// Keep the portable resolver for network shares and uncommon namespaces.
var getFinalPath = syscall.NewLazyDLL("kernel32.dll").NewProc("GetFinalPathNameByHandleW")

func init() { resolvedProjectPath = finalProjectPath }

func finalProjectPath(name string) (string, error) {
	if len(name) < 3 || name[1] != ':' || !filepath.IsAbs(name) || getFinalPath.Find() != nil {
		return filepath.EvalSymlinks(name)
	}
	f, err := os.Open(name)
	if err != nil {
		return filepath.EvalSymlinks(name)
	}
	defer f.Close()
	var dst [1024]uint16
	n, _, _ := getFinalPath.Call(f.Fd(), uintptr(unsafe.Pointer(&dst[0])), uintptr(len(dst)), 0)
	if n > 6 && n < uintptr(len(dst)) {
		value := syscall.UTF16ToString(dst[:n])
		if strings.HasPrefix(value, `\\?\`) && value[5] == ':' && filepath.IsAbs(value[4:]) {
			return value[4:], nil
		}
	}
	return filepath.EvalSymlinks(name)
}
