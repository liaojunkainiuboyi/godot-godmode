package main

import (
	"bytes"
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"
)

var frameExamples = [][]byte{
	[]byte(`{"jsonrpc":"2.0","method":"ping","params":{},"id":317}`),
	[]byte(`{"jsonrpc":"2.0","method":"tools/call","params":{"name":"godot_runtime_inspect","arguments":{"project_path":"D:\\game\\示例","instance":"p1","op":"get_prop","path":"Main","prop":"ticks"}},"id":"用户-A"}`),
	[]byte(`{"jsonrpc":"2.0","Method":"tools/call","id":1}`),
	[]byte(`{"jsonrpc":"2.0","method":"ping","method":"tools/list","params":{"name":"duplicate","name":"last","arguments":{}},"id":0}`),
	[]byte(`{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":9}}`),
	[]byte(`{"jsonrpc":"2.0","method":"initialize","params":{"protocolVersion":"2025-11-25"},"id":0}`),
	[]byte(`{"id":1,"method":"tools/call","params":null,"jsonrpc":"2.0"}`),
	[]byte(`{ "id" : 5, "method" : "tools/call", "params" : {"name":"godot_custom_echo","arguments":{"Text":"a","text":"b","timeout":1}},"jsonrpc":"2.0"}`),
	[]byte(`{"id":1.00,"method":"to\u006fls/call","params":{"name":"godot_custom_echo","arguments":{},"Name":"bad"},"jsonrpc":"2.0"}`),
	[]byte(`{"id":1,"method":"ping","params":{},"jsonrpc":"2.0"} trailing`),
}

func TestEnvelopeParity(t *testing.T) {
	for _, data := range frameExamples {
		var a, b header
		l, r := legacyHeader(data, &a), parseHeader(data, &b)
		if l != r || (l && !reflect.DeepEqual(a, b)) {
			t.Fatalf("header mismatch %s: %#v %#v", data, a, b)
		}
		if !l || a.Method != "tools/call" {
			continue
		}
		var x, y toolParams
		l, r = legacyParams(a.Params, &x), parseParams(a.Params, &y)
		if l != r || (l && !reflect.DeepEqual(x, y)) {
			t.Fatalf("argument mismatch %s: %#v %#v", data, x, y)
		}
	}
}
func TestQueuedExtensionOwnsItsArguments(t *testing.T) {
	for _, args := range []string{`{"timeout":1,"project_path":"/hello"}`, `{"other":123}`, `{}`} {
		line := []byte(`{"jsonrpc":"2.0","method":"tools/call","params":{"name":"godot_custom_echo","arguments":` + args + `},"id":42}`)
		m := decodeInput(line)
		c := parseCall(m.id, m.h)
		if !c.tool || c.scope.project != "" || time.Until(c.deadline) < 20*time.Second {
			t.Fatal("misinterpreted script arguments")
		}
		if !bytes.Equal(c.remaining(line), line) {
			t.Fatal("unexpected script argument rewrite")
		}
		c.deadline = time.Now().Add(-time.Second)
		if c.remaining(line) != nil {
			t.Fatal("elapsed request revived")
		}
		w, worker, _ := fixtureWire()
		occupy(w, "n1", lane{"/real", "beta"})
		if w.receive(line) != nil || len(w.waiting) != 1 || worker.Len() != 0 {
			t.Fatal("missing queue barrier")
		}
		w.Lock()
		delete(w.active, "n1")
		w.drain()
		w.Unlock()
		if !bytes.Equal(bytes.TrimSpace(worker.Bytes()), line) {
			t.Fatal("worker received altered JSON")
		}
		w.shutdown()
	}
}
func BenchmarkEnvelope(b *testing.B) {
	for _, sample := range []struct {
		name string
		line []byte
	}{{"ping", frameExamples[0]}, {"call", frameExamples[1]}} {
		for _, variant := range []struct {
			name   string
			header func([]byte, *header) bool
			args   func([]byte, *toolParams) bool
		}{
			{"legacy", legacyHeader, legacyParams}, {"current", parseHeader, parseParams},
		} {
			b.Run(sample.name+"/"+variant.name, func(b *testing.B) {
				b.ReportAllocs()
				for i := 0; i < b.N; i++ {
					var h header
					var p toolParams
					if !variant.header(sample.line, &h) || !json.Valid(h.ID) {
						b.Fatal("invalid header")
					}
					if h.Method == "tools/call" && !variant.args(h.Params, &p) {
						b.Fatal("invalid call")
					}
				}
			})
		}
	}
}

func TestIndependentPingBypassesSeveralSlowRegistrations(t *testing.T) {
	w, worker, client := fixtureWire()
	defer w.shutdown()
	dir := t.TempDir()
	original := resolvedProjectPath
	gate := make(chan struct{})
	entered := make(chan struct{}, 1)
	resolvedProjectPath = func(path string) (string, error) {
		select {
		case entered <- struct{}{}:
		default:
		}
		<-gate
		return original(path)
	}
	defer func() { resolvedProjectPath = original }()
	var source strings.Builder
	for i := 1; i <= 8; i++ {
		source.Write(command(i, dir, "game", 5000))
		source.WriteByte('\n')
	}
	source.WriteString("{\"jsonrpc\":\"2.0\",\"id\":29,\"method\":\"ping\"}\n")
	source.WriteString("{\"jsonrpc\":\"2.0\",\"id\":5,\"method\":\"ping\"}\n")
	done := make(chan error, 1)
	go func() { done <- w.consume(strings.NewReader(source.String())) }()
	var bypass bool
	select {
	case <-entered:
		for until := time.Now().Add(time.Second); time.Now().Before(until); {
			w.Lock()
			bypass = strings.Contains(client.String(), "\"id\":29,\"result\"") && !strings.Contains(client.String(), "\"id\":5,")
			w.Unlock()
			if bypass {
				break
			}
			time.Sleep(time.Millisecond)
		}
	case <-time.After(2 * time.Second):
	}
	close(gate)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if !bypass || !strings.Contains(client.String(), "Duplicate active request id") || strings.Count(worker.String(), "\n") != 8 {
		t.Fatalf("missing ordered requests or unexpected heartbeat: %s", client)
	}
}

func TestSearchPreservesBudgetAndAuthorization(t *testing.T) {
	line := []byte(`{"jsonrpc":"2.0","method":"tools/call","id":5,"params":{"name":"godot_dispatch","arguments":{"route":"runtime.get_prop","args":{"instance":"ward","prop":"health","timeout":180000}}}}`)
	f := decodeInput(line)
	c := parseCall(f.id, f.h)
	if !f.valid || c.scope.instance != "ward" || time.Until(c.deadline) < 170*time.Second {
		t.Fatal("wrong compact scope or timeout")
	}
	if _, _, ok := c.readSpec(); ok {
		t.Fatal("bypassed worker authorization")
	}
	c.deadline = time.Now().Add(time.Second * 10)
	var msg struct {
		Params struct{ Arguments map[string]json.RawMessage }
	}
	if json.Unmarshal(c.remaining(line), &msg) != nil || msg.Params.Arguments["timeout"] != nil {
		t.Fatal("incorrect outer arguments")
	}
	var inner struct {
		Timeout int
		Prop    string
	}
	if err := json.Unmarshal(msg.Params.Arguments["args"], &inner); err != nil || inner.Prop != "health" || inner.Timeout < 1 || inner.Timeout > 10000 {
		t.Fatal("incorrect remaining budget")
	}
}
