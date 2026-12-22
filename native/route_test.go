package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type sink struct{ bytes.Buffer }

func (s *sink) Close() error { return nil }
func fixtureWire() (*wire, *sink, *sink) {
	in, out := &sink{}, &sink{}
	return newWire(in, out), in, out
}
func command(id int, project, instance string, timeout int) []byte {
	p, _ := json.Marshal(project)
	return []byte(fmt.Sprintf(`{"jsonrpc":"2.0","id":%d,"method":"tools/call","params":{"name":"godot_runtime_inspect","arguments":{"project_path":%s,"op":"get_prop","instance":"%s","path":"/root/Main","prop":"ticks","timeout":%d}}}`, id, p, instance, timeout))
}
func occupy(w *wire, id string, s lane) {
	ctx, cancel := context.WithCancel(context.Background())
	w.active[id] = &call{id: id, scope: s, ctx: ctx, cancel: cancel}
	w.native++
}
func TestQueueAndHeartbeat(t *testing.T) {
	w, in, out := fixtureWire()
	defer w.shutdown()
	root := t.TempDir()
	occupy(w, "n1", lane{pathKey(root), "alpha"})
	occupy(w, "n2", lane{pathKey(root), "beta"})
	_ = w.receive(command(3, root, "alpha", 10000))
	_ = w.receive(command(4, root, "beta", 10000))
	_ = w.receive(command(5, root, "other", 10000))
	_ = w.receive([]byte(`{"jsonrpc":"2.0","method":"ping","id":"你好"}`))
	if !strings.Contains(out.String(), "你好") || len(w.waiting) != 2 || !strings.Contains(in.String(), `"id":5`) {
		t.Fatal("independent lane stalled")
	}
	w.active["n2"].cancel()
	delete(w.active, "n2")
	w.native--
	w.drain()
	if len(w.waiting) != 1 || !strings.Contains(in.String(), `"id":4`) || strings.Contains(in.String(), `"id":3`) {
		t.Fatal("cross-instance barrier")
	}
	_ = w.receive([]byte(`{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":3}}`))
	if len(w.waiting) != 0 || w.active["n3"] != nil {
		t.Fatal("cancelled request not removed")
	}
}
func TestQueuedExpiry(t *testing.T) {
	w, in, out := fixtureWire()
	defer w.shutdown()
	root := t.TempDir()
	occupy(w, "n1", lane{pathKey(root), "alpha"})
	_ = w.receive(command(3, root, "alpha", 4))
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		time.Sleep(2 * time.Millisecond)
		w.Lock()
		ok := bytes.Contains(out.Bytes(), []byte("TIMEOUT")) && in.Len() == 0 && len(w.waiting) == 0
		w.Unlock()
		if ok {
			return
		}
	}
	t.Fatal("expired request was allowed through")
}
func TestStrictRouting(t *testing.T) {
	w, in, out := fixtureWire()
	defer w.shutdown()
	_ = w.receive([]byte(`{"jsonrpc":"2.0","Method":"ping","id":1}`))
	_ = w.receive([]byte(`{"jsonrpc":"2.0","method":"ping","params":null,"id":2}`))
	_ = w.receive([]byte(`{"jsonrpc":"2.0","method":"ping","params":{},"id":3.14}`))
	if out.Len() != 0 || strings.Count(in.String(), "\n") != 3 {
		t.Fatal("invalid ping accepted")
	}
	var h header
	_ = json.Unmarshal(command(4, t.TempDir(), "alpha", 15000), &h)
	c := parseCall("n4", h)
	if _, _, ok := c.readSpec(); !ok {
		t.Fatal("ordinary read missed")
	}
	c.args["additional"] = json.RawMessage("true")
	if _, _, ok := c.readSpec(); ok {
		t.Fatal("unknown option bypassed validation")
	}
	if conflicts(c.scope, lane{pathKey(filepath.Join(c.scope.project, "other")), "alpha"}) {
		t.Fatal("different project treated as a shared scope")
	}
}
func TestAliasAndBackpressure(t *testing.T) {
	root := t.TempDir()
	base := filepath.Join(root, "project")
	if err := os.Mkdir(base, 0700); err != nil {
		t.Fatal(err)
	}
	alias := filepath.Join(root, "gp-debug-ascii")
	if err := os.Symlink(base, alias); err == nil && scopeKey(alias) != scopeKey(base) {
		t.Fatal("alias resolves to a different lane")
	}
	w, _, out := fixtureWire()
	defer w.shutdown()
	for i := 0; i < 512; i++ {
		w.active[fmt.Sprintf("n%d", i)] = &call{}
	}
	_ = w.receive(command(1000, root, "abc", 1000))
	_ = w.receive([]byte(`{"jsonrpc":"2.0","method":"ping","id":1001}`))
	if !strings.Contains(out.String(), "Server busy") || !strings.Contains(out.String(), `"id":1001,"result":{}`) {
		t.Fatal("heartbeat must survive backpressure")
	}
}

func TestIngressPreservesRequestsAndDuplicateIDs(t *testing.T) {
	w, in, out := fixtureWire()
	defer w.shutdown()
	dir := t.TempDir()
	source := &bytes.Buffer{}
	const n = 80
	for i := 1; i <= n; i++ {
		fmt.Fprintf(source, "%s\n", command(i, dir, "beta", 5000))
		fmt.Fprintf(source, `{"jsonrpc":"2.0","method":"ping","id":"check%d"}`+"\n", i)
		fmt.Fprintf(source, `{"jsonrpc":"2.0","method":"ping","id":%d}`+"\n", i)
	}
	if err := w.consume(source); err != nil {
		t.Fatal(err)
	}
	commands := strings.Split(strings.TrimSpace(in.String()), "\n")
	if len(commands) != n || len(w.active) != n {
		t.Fatal("stdin request lost")
	}
	for i, frame := range commands {
		if frame != string(command(i+1, dir, "beta", 5000)) {
			t.Fatalf("out of order at %d", i)
		}
	}
	if strings.Count(out.String(), `"result":{}`) != n || strings.Count(out.String(), "Duplicate active request id") != n {
		t.Fatal("ping reused an outstanding ID")
	}
}
func TestIngressCancellationOrder(t *testing.T) {
	w, in, out := fixtureWire()
	defer w.shutdown()
	dir := t.TempDir()
	occupy(w, "n5", lane{pathKey(dir), "beta"})
	body := string(command(6, dir, "beta", 10000)) + "\n" +
		`{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":6}}` + "\n" +
		`{"jsonrpc":"2.0","method":"ping","id":6}` + "\n"
	if err := w.consume(strings.NewReader(body)); err != nil {
		t.Fatal(err)
	}
	if len(w.waiting) != 0 || in.Len() != 0 || w.active["n6"] != nil || !strings.Contains(out.String(), `"result":{}`) {
		t.Fatal("ordered cancellation lost")
	}
}
