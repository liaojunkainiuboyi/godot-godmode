//go:build portable

package main

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
)

//go:embed payload.zip
var payload []byte

func digest(data []byte) string {
	hash := sha256.Sum256(data)
	return hex.EncodeToString(hash[:])
}
func loadPayload() (*zip.Reader, map[string]string, error) {
	z, err := zip.NewReader(bytes.NewReader(payload), int64(len(payload)))
	if err != nil {
		return nil, nil, err
	}
	m, err := z.Open("manifest.json")
	if err != nil {
		return nil, nil, err
	}
	defer m.Close()
	b, err := io.ReadAll(io.LimitReader(m, 2<<20))
	if err != nil {
		return nil, nil, err
	}
	var sums map[string]string
	if err := json.Unmarshal(b, &sums); err != nil {
		return nil, nil, err
	}
	sums["manifest.json"] = digest(b)
	if len(sums) != len(z.File) {
		return nil, nil, fmt.Errorf("incomplete payload")
	}
	for _, f := range z.File {
		if !fs.ValidPath(f.Name) || !filepath.IsLocal(filepath.FromSlash(f.Name)) || !f.Mode().IsRegular() || len(sums[f.Name]) != 64 {
			return nil, nil, fmt.Errorf("invalid package entry %s", f.Name)
		}
	}
	return z, sums, nil
}
func unpack(dir string, z *zip.Reader) error {
	for _, f := range z.File {
		to := filepath.Join(dir, filepath.FromSlash(f.Name))
		if err := os.MkdirAll(filepath.Dir(to), 0700); err != nil {
			return err
		}
		src, err := f.Open()
		if err != nil {
			return err
		}
		mode := fs.FileMode(0600)
		if f.Name == "runtime/node" || f.Name == "runtime/node.exe" {
			mode = 0700
		}
		dst, err := os.OpenFile(to, os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode)
		if err != nil {
			src.Close()
			return err
		}
		_, err = io.Copy(dst, src)
		a := dst.Close()
		b := src.Close()
		if err != nil {
			return err
		}
		if a != nil {
			return a
		}
		if b != nil {
			return b
		}
	}
	return nil
}
func verify(dir string, sums map[string]string) error {
	count := 0
	err := filepath.WalkDir(dir, func(name string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			return nil
		}
		rel, err := filepath.Rel(dir, name)
		if err != nil {
			return err
		}
		expect := sums[filepath.ToSlash(rel)]
		if !d.Type().IsRegular() || expect == "" {
			return fmt.Errorf("unexpected runtime entry %s", name)
		}
		f, err := os.Open(name)
		if err != nil {
			return err
		}
		h := sha256.New()
		_, err = io.Copy(h, f)
		_ = f.Close()
		if err != nil {
			return err
		}
		if hex.EncodeToString(h.Sum(nil)) != expect {
			return fmt.Errorf("runtime file mismatch %s", name)
		}
		count++
		return nil
	})
	if err != nil {
		return err
	}
	if count != len(sums) {
		return fmt.Errorf("incomplete runtime at %s", dir)
	}
	return nil
}
func resolve() (string, string, error) {
	root := os.Getenv("GP_RUNTIME_CACHE")
	if root == "" {
		home, err := os.UserCacheDir()
		if err != nil {
			return "", "", err
		}
		root = filepath.Join(home, "godot-pipeline")
	}
	if !filepath.IsAbs(root) {
		return "", "", fmt.Errorf("GP_RUNTIME_CACHE must be absolute")
	}
	if err := os.MkdirAll(root, 0700); err != nil {
		return "", "", err
	}
	z, sums, err := loadPayload()
	if err != nil {
		return "", "", err
	}
	dir := filepath.Join(root, digest(payload))
	if _, err := os.Lstat(dir); os.IsNotExist(err) {
		tmp, e := os.MkdirTemp(root, "staging-")
		if e != nil {
			return "", "", e
		}
		defer os.RemoveAll(tmp)
		if e = unpack(tmp, z); e != nil {
			return "", "", e
		}
		// Concurrent first starts may race to install the same immutable tree.
		if e = os.Rename(tmp, dir); e != nil {
			if _, stat := os.Lstat(dir); stat != nil {
				return "", "", e
			}
		}
	}
	if err := verify(dir, sums); err != nil {
		return "", "", fmt.Errorf("integrity check failed, use a clean GP_RUNTIME_CACHE: %w", err)
	}
	node := "node"
	if runtime.GOOS == "windows" {
		node += ".exe"
	}
	return filepath.Join(dir, "runtime", node), dir, nil
}
