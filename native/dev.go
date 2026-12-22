//go:build !portable

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
)

func resolve() (string, string, error) {
	self, err := os.Executable()
	if err != nil {
		return "", "", err
	}
	if runtime.GOOS == "windows" {
		const installed = "C:\\Program Files\\nodejs\\node.exe"
		if s, err := os.Stat(installed); err == nil && s.Mode().IsRegular() {
			return installed, filepath.Dir(self), nil
		}
	}
	n, err := exec.LookPath("node")
	return n, filepath.Dir(self), err
}
