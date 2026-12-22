package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type httpRoundTrip func(*http.Request) (*http.Response, error)

func (f httpRoundTrip) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

type model struct {
	wire      *wire
	in, out   *sink
	project   string
	scope     lane
	stateFile string
	calls     atomic.Int32
	started   chan int
	first     chan struct{}
}

func createModel(t *testing.T) *model {
	t.Helper()
	root := t.TempDir()
	s := lane{scopeKey(root), "alpha"}
	b := binding{Token: strings.Repeat("1", 64), PID: 1234, Port: 7952, Protocol: 2, Role: "runtime", Instance: "alpha", Project: s.project, KeepAlive: true}
	contents, err := json.Marshal(b)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.Mkdir(filepath.Join(root, ".godot"), 0700); err != nil {
		t.Fatal(err)
	}
	state := filepath.Join(root, ".godot", "godot_pipeline_runtime_alpha.json")
	if err = os.WriteFile(state, contents, 0600); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(root, "project.godot"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	w, stdin, stdout := fixtureWire()
	t.Cleanup(w.shutdown)
	m := &model{wire: w, in: stdin, out: stdout, project: root, scope: s, stateFile: state, started: make(chan int, 16), first: make(chan struct{})}
	w.modern = true
	w.bound[s] = b
	w.clients[s] = &http.Client{Transport: httpRoundTrip(func(req *http.Request) (*http.Response, error) {
		defer req.Body.Close()
		var rpc struct{ ID, Method string }
		if err := json.NewDecoder(req.Body).Decode(&rpc); err != nil || rpc.ID == "" || rpc.Method != "runtime.get_prop" || req.Header.Get("Authorization") != "Bearer "+b.Token {
			return nil, fmt.Errorf("invalid live request")
		}
		n := int(m.calls.Add(1))
		m.started <- n
		if n == 1 {
			select {
			case <-m.first:
			case <-req.Context().Done():
				return nil, req.Context().Err()
			}
		}
		text := fmt.Sprintf("{\"jsonrpc\":\"2.0\",\"id\":\"%s\",\"result\":{\"value\":%d}}", rpc.ID, n)
		return &http.Response{StatusCode: 200, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(text))}, nil
	})}
	return m
}
func (m *model) send(t *testing.T, n int) {
	t.Helper()
	if err := m.wire.receive(command(n, m.project, "alpha", 14000)); err != nil {
		t.Fatal(err)
	}
	if n == 1 {
		select {
		case <-m.started:
		case <-time.After(time.Second * 3):
			t.Fatal("first read never started")
		}
	}
}
func (m *model) done(t *testing.T, want int) {
	t.Helper()
	deadline := time.Now().Add(4 * time.Second)
	for time.Now().Before(deadline) {
		m.wire.Lock()
		idle := m.wire.native == 0 && len(m.wire.waiting) == 0
		m.wire.Unlock()
		if idle {
			if n := int(m.calls.Load()); n != want {
				t.Fatalf("live reads got %d, want %d", n, want)
			}
			return
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("barrier remained after response")
}
func TestQueueUsesFreshSerialReads(t *testing.T) {
	m := createModel(t)
	for i := 1; i <= 8; i++ {
		m.send(t, i)
	}
	if len(m.wire.waiting) != 7 || m.calls.Load() != 1 {
		t.Fatal("overlapped same-instance reads")
	}
	if err := m.wire.receive([]byte("{\"jsonrpc\":\"2.0\",\"method\":\"ping\",\"id\":42}")); err != nil {
		t.Fatal(err)
	}
	close(m.first)
	m.done(t, 8)
	if m.in.Len() != 0 || m.wire.liveReads != 8 || len(m.wire.active) != 0 {
		t.Fatal("unneeded worker access or leaked work")
	}
	dec := json.NewDecoder(bytes.NewReader(m.out.Bytes()))
	for _, want := range []int{42, 1, 2, 3, 4, 5, 6, 7, 8} {
		var got struct {
			ID     int
			Result struct{ StructuredContent struct{ Value int } }
		}
		if dec.Decode(&got) != nil || got.ID != want || want != 42 && got.Result.StructuredContent.Value != want {
			t.Fatalf("stale or unordered response for %d", want)
		}
	}
}
func TestQueueStopsBeforeWrite(t *testing.T) {
	m := createModel(t)
	m.send(t, 1)
	m.send(t, 2)
	write := bytes.Replace(command(3, m.project, "alpha", 10000), []byte("godot_runtime_inspect"), []byte("godot_runtime_input"), 1)
	if err := m.wire.receive(write); err != nil {
		t.Fatal(err)
	}
	m.send(t, 4)
	close(m.first)
	m.done(t, 2)
	r := json.NewDecoder(bytes.NewReader(m.in.Bytes()))
	for _, id := range []int{3, 4} {
		var h header
		if r.Decode(&h) != nil || key(h.ID) != fmt.Sprintf("n%d", id) {
			t.Fatal("read overtook a write")
		}
	}
}
func TestQueueRejectsChangedSession(t *testing.T) {
	m := createModel(t)
	m.send(t, 1)
	m.send(t, 2)
	if err := os.WriteFile(m.stateFile, []byte("{}"), 0600); err != nil {
		t.Fatal(err)
	}
	close(m.first)
	m.done(t, 1)
	if !strings.Contains(m.in.String(), "\"id\":2") {
		t.Fatal("replaced session not revalidated")
	}
}
func TestQueueHonorsCancellationAndMeta(t *testing.T) {
	m := createModel(t)
	m.send(t, 1)
	m.send(t, 2)
	m.send(t, 3)
	_ = m.wire.receive([]byte("{\"jsonrpc\":\"2.0\",\"method\":\"notifications/cancelled\",\"params\":{\"requestId\":2}}"))
	meta := bytes.Replace(command(4, m.project, "alpha", 10000), []byte("\"arguments\":"), []byte("\"_meta\":{\"progressToken\":7},\"arguments\":"), 1)
	if err := m.wire.receive(meta); err != nil {
		t.Fatal(err)
	}
	close(m.first)
	m.done(t, 2)
	if m.wire.active["n2"] != nil || strings.Contains(m.out.String(), "\"id\":2") || !strings.Contains(m.in.String(), "\"progressToken\":7") {
		t.Fatal("lost metadata or revived cancelled read")
	}
}
func TestCancelFirstReadReleasesSuccessor(t *testing.T) {
	m := createModel(t)
	m.send(t, 1)
	m.send(t, 2)
	_ = m.wire.receive([]byte("{\"jsonrpc\":\"2.0\",\"method\":\"notifications/cancelled\",\"params\":{\"requestId\":1}}"))
	m.done(t, 2)
	if m.in.Len() != 0 || strings.Contains(m.out.String(), "\"id\":1") || !strings.Contains(m.out.String(), "\"id\":2") {
		t.Fatal("cancellation order")
	}
}
func TestQueueDoesNotExtendBudget(t *testing.T) {
	m := createModel(t)
	m.send(t, 1)
	m.send(t, 2)
	m.wire.Lock()
	c := m.wire.active["n2"]
	c.deadline = time.Now().Add(-time.Second)
	m.wire.Unlock()
	close(m.first)
	m.done(t, 1)
	if !strings.Contains(m.out.String(), "TIMEOUT") || m.in.Len() != 0 {
		t.Fatal("expired read reached transport")
	}
}
