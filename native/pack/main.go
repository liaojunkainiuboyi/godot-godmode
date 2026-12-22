// Assemble the allowlisted, reproducible payload for the portable host.
package main

import (
	"archive/zip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
)

func must(err error) {
	if err != nil {
		panic(err)
	}
}
func main() {
	root := flag.String("root", "..", "pipeline source")
	node := flag.String("node", "", "official node executable")
	license := flag.String("license", "", "Node license")
	output := flag.String("output", "payload.zip", "embedded archive")
	flag.Parse()
	target := "node"
	if strings.HasSuffix(*node, ".exe") {
		target += ".exe"
	}
	files := map[string]string{"runtime/" + target: *node, "runtime/NODE-LICENSE": *license, "runtime/GO-LICENSE": filepath.Join(runtime.GOROOT(), "LICENSE"), "package.json": filepath.Join(*root, "package.json")}
	allow := map[string]bool{".gd": true, ".cfg": true, ".mjs": true, ".tscn": true, ".py": true, ".json": true}
	for _, dir := range []string{"addons", "bin", "lib", "examples"} {
		must(filepath.WalkDir(filepath.Join(*root, dir), func(name string, d fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if d.Type()&fs.ModeSymlink != 0 {
				return fmt.Errorf("symlink %s", name)
			}
			if strings.HasPrefix(d.Name(), ".") || d.Name() == "__pycache__" || d.Name() == "node_modules" {
				if d.IsDir() {
					return filepath.SkipDir
				}
				return nil
			}
			if d.IsDir() || !allow[filepath.Ext(name)] || strings.HasSuffix(name, ".local.json") {
				return nil
			}
			rel, err := filepath.Rel(*root, name)
			if err == nil {
				files[filepath.ToSlash(rel)] = name
			}
			return err
		}))
	}
	var names []string
	for k := range files {
		names = append(names, k)
	}
	sort.Strings(names)
	out, err := os.Create(*output)
	must(err)
	z := zip.NewWriter(out)
	sums := map[string]string{}
	for _, k := range names {
		f, e := os.Open(files[k])
		must(e)
		w, e := z.Create(k)
		must(e)
		h := sha256.New()
		_, e = io.Copy(io.MultiWriter(w, h), f)
		must(e)
		must(f.Close())
		sums[k] = hex.EncodeToString(h.Sum(nil))
	}
	w, err := z.Create("manifest.json")
	must(err)
	must(json.NewEncoder(w).Encode(sums))
	must(z.Close())
	must(out.Close())
	fmt.Println("Verified inventory", len(files), *output)
}
