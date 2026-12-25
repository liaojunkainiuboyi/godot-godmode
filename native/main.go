// A stdio supervisor. Heartbeats stay responsive when the worker is occupied
// indexing a project, encoding a screenshot or waiting for Godot.
package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
)

const maxLine = 320 << 20

type header struct {
	ID      json.RawMessage `json:"id"`
	Method  string          `json:"method"`
	JSONRPC string          `json:"jsonrpc"`
	Params  json.RawMessage `json:"params"`
}

func key(id []byte) string {
	if len(id) == 0 {
		return ""
	}
	if id[0] == '"' {
		var s string
		if json.Unmarshal(id, &s) != nil {
			return ""
		}
		return "s" + s
	}
	n, e := strconv.ParseFloat(string(id), 64)
	if e != nil || n > 9007199254740991 || n < -9007199254740991 || float64(int64(n)) != n {
		return ""
	}
	return "n" + strconv.FormatInt(int64(n), 10)
}

func stream(r io.Reader, fn func([]byte) error) error {
	scan := bufio.NewScanner(r)
	scan.Buffer(make([]byte, 64<<10), maxLine)
	for scan.Scan() {
		if err := fn(scan.Bytes()); err != nil {
			return err
		}
	}
	return scan.Err()
}
func supervise(cmd *exec.Cmd) error {
	in, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	cmd.Stderr = os.Stderr
	if err = cmd.Start(); err != nil {
		return err
	}
	pipe := startMailbox(in)
	w := newWire(pipe, os.Stdout)
	failed := make(chan error, 1)
	go func() {
		err := w.consume(os.Stdin)
		if err != nil {
			failed <- err
		}
		w.shutdown()
	}()
	err = stream(out, w.respond)
	w.shutdown()
	if err != nil {
		_ = cmd.Process.Kill()
	}
	err = errors.Join(err, <-pipe.done)
	e := cmd.Wait()
	select {
	case cause := <-failed:
		return errors.Join(cause, err, e)
	default:
		return errors.Join(err, e)
	}
}
func run() error {
	args := os.Args[1:]
	if len(args) == 1 && (args[0] == "--mcp-config" || args[0] == "--codex-config") {
		exe, err := os.Executable()
		if err != nil {
			return err
		}
		if args[0] == "--codex-config" {
			fmt.Printf("[mcp_servers.godot-pipeline]\ncommand = %q\nargs = []\nenv = { GP_DIRECTORY = \"adaptive\", GP_GUIDANCE = \"compact\" }\n", exe)
			return nil
		}
		entry := map[string]any{"command": exe, "args": []string{}, "env": map[string]string{"GP_DIRECTORY": "adaptive", "GP_GUIDANCE": "compact"}}
		out := json.NewEncoder(os.Stdout)
		out.SetIndent("", "  ")
		return out.Encode(map[string]any{"mcpServers": map[string]any{"godot-pipeline": entry}})
	}
	node, dir, err := resolve()
	if err != nil {
		return err
	}
	if len(args) == 1 && (args[0] == "--version" || args[0] == "--self-check") {
		meta, err := os.ReadFile(filepath.Join(dir, "package.json"))
		if err != nil {
			return err
		}
		var pkg struct{ Name, Version string }
		if err = json.Unmarshal(meta, &pkg); err != nil {
			return err
		}
		if args[0] == "--version" {
			fmt.Println(pkg.Name, pkg.Version)
			return nil
		}
		version, err := exec.Command(node, "--version").Output()
		if err != nil {
			return err
		}
		return json.NewEncoder(os.Stdout).Encode(map[string]any{"ok": true, "name": pkg.Name, "version": pkg.Version, "worker": strings.TrimSpace(string(version)), "dir": dir, "node": node, "embedded": filepath.Dir(node) == filepath.Join(dir, "runtime")})
	}
	if len(args) == 0 || args[0] == "mcp" {
		if len(args) > 0 {
			args = args[1:]
		}
		return supervise(exec.Command(node, append([]string{filepath.Join(dir, "bin", "godot-pipeline-mcp.mjs")}, args...)...))
	}
	entry := "godot-pipeline.mjs"
	if args[0] == "http" {
		entry = "godot-pipeline-http.mjs"
		args = args[1:]
	}
	cmd := exec.Command(node, append([]string{filepath.Join(dir, "bin", entry)}, args...)...)
	cmd.Stdin = os.Stdin
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	return cmd.Run()
}
func main() {
	if err := run(); err != nil {
		var status *exec.ExitError
		if errors.As(err, &status) && status.ExitCode() > 0 {
			os.Exit(status.ExitCode())
		}
		fmt.Fprintln(os.Stderr, "godot-pipeline:", err)
		os.Exit(1)
	}
}
