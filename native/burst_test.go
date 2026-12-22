package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"testing"
	"time"
)

type shortCatalogSink struct{}

func (shortCatalogSink) Write(p []byte) (int, error) { return len(p) - 1, nil }
func TestInventoryRetainsNoRequestID(t *testing.T) {
	t.Setenv("GP_TOOLSETS", "")
	w, _, out := fixtureWire()
	defer w.shutdown()
	establish(t, w, 1, "false")
	primeList(t, w)
	out.Reset()
	for _, key := range []string{"私有请求标记", strings.Repeat("a", 224), strings.Repeat("b", 225), strings.Repeat("c", 5000), "0"} {
		raw, _ := json.Marshal(key)
		if err := w.catalog.reply(out, raw); err != nil {
			t.Fatal(err)
		}
		var x struct {
			ID     string
			Result json.RawMessage
		}
		if json.Unmarshal(out.Bytes(), &x) != nil || x.ID != key || string(x.Result) != listBody {
			t.Fatal("invalid reply framing")
		}
		if len(w.catalog.frame) < 256 || !bytes.Equal(w.catalog.frame[:256], make([]byte, 256)) {
			t.Fatal("retained id")
		}
		out.Reset()
	}
	count := w.catalog.hits
	if err := w.catalog.reply(shortCatalogSink{}, []byte("3")); !errors.Is(err, io.ErrShortWrite) || w.catalog.hits != count {
		t.Fatal("partial output counted as success")
	}
	w.catalog.reset()
	if w.catalog.body != nil || w.catalog.frame != nil || w.catalog.fixed {
		t.Fatal("stale serialized frame")
	}
}
func TestInventoryRejectsAdditionalMembers(t *testing.T) {
	for _, bad := range []string{
		"{\"tools\":[],\"cursor\":null}",
		"{\"tools\":[],\"tools\":[]}",
		"{\"tools\":[],\"_meta\":{}}",
		"{\"tools\":[1],\"result\":[]}",
		"{\"tools\":null}", "{\"tools\":[] }", "{\"tools\":[}",
	} {
		var s inventorySnapshot
		s.fixed = true
		line := []byte("{\"id\":1,\"result\":" + bad + "}")
		s.remember(&call{inventory: true}, line)
		// Unimportant whitespace may be accepted. No additional field may be.
		if bad != "{\"tools\":[] }" && len(s.body) != 0 {
			t.Errorf("retained a cursor or additional field: %s", bad)
		}
	}
}
func TestInventoryPressureKeepsAllResponses(t *testing.T) {
	t.Setenv("GP_TOOLSETS", "")
	w, in, out := fixtureWire()
	defer w.shutdown()
	establish(t, w, 1, "false")
	primeList(t, w)
	in.Reset()
	out.Reset()
	const repeats = 500
	var data strings.Builder
	for i := 0; i < repeats; i++ {
		fmt.Fprintf(&data, "{\"jsonrpc\":\"2.0\",\"id\":%d,\"method\":\"tools/list\",\"params\":{}}\n", 2*i)
		fmt.Fprintf(&data, "{\"jsonrpc\":\"2.0\",\"id\":%d,\"method\":\"ping\"}\n", 2*i+1)
	}
	done := make(chan error, 1)
	go func() { done <- w.consume(strings.NewReader(data.String())) }()
	select {
	case e := <-done:
		if e != nil {
			t.Fatal(e)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("catalog/heartbeat deadlock")
	}
	seen := map[int]bool{}
	for _, b := range bytes.Split(bytes.TrimSpace(out.Bytes()), []byte("\n")) {
		var got struct {
			ID     int
			Result json.RawMessage
		}
		if !json.Valid(b) || json.Unmarshal(b, &got) != nil || got.ID < 0 || got.ID >= repeats*2 || seen[got.ID] {
			t.Fatalf("duplicate or invalid %s", b)
		}
		seen[got.ID] = true
		want := listBody
		if got.ID%2 == 1 {
			want = "{}"
		}
		if string(got.Result) != want {
			t.Fatal("wrong burst response")
		}
	}
	if len(seen) != repeats*2 || w.catalog.hits != repeats || in.Len() != 0 {
		t.Fatal("dropped or forwarded an eligible request")
	}
}
