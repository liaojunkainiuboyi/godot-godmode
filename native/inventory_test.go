package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"
)

func establish(t *testing.T, w *wire, id int, mode string) {
	t.Helper()
	if e := w.receive([]byte(fmt.Sprintf(`{"jsonrpc":"2.0","method":"initialize","id":%d}`, id))); e != nil {
		t.Fatal(e)
	}
	if e := w.respond([]byte(fmt.Sprintf(`{"jsonrpc":"2.0","id":%d,"result":{"protocolVersion":"2025-11-25","capabilities":{"tools":{"listChanged":%s}}}}`, id, mode))); e != nil {
		t.Fatal(e)
	}
}

const listBody = `{"tools":[{"name":"fixture","description":"汉字","inputSchema":{"type":"object"}}]}`
const fastList = `{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}`

func primeList(t *testing.T, w *wire) {
	t.Helper()
	if err := w.receive([]byte(fastList)); err != nil {
		t.Fatal(err)
	}
	src := []byte(`{"jsonrpc":"2.0","id":2,"result":` + listBody + `}`)
	if err := w.respond(src); err != nil {
		t.Fatal(err)
	}
	clear(src) // source is a scanner buffer and must not be held
}
func TestCatalogReplyAndFreshID(t *testing.T) {
	t.Setenv("GP_TOOLSETS", "")
	w, in, out := fixtureWire()
	defer w.shutdown()
	establish(t, w, 1, "false")
	primeList(t, w)
	in.Reset()
	out.Reset()
	for _, id := range []string{`"视图\u0036"`, `"501"`, `0`, `-36`, `9e3`} {
		row := `{"jsonrpc":"2.0","method":"tools/list","id":` + id + `}`
		if err := w.receive([]byte(row)); err != nil {
			t.Fatal(err)
		}
		want := `{"jsonrpc":"2.0","id":` + id + `,"result":` + listBody + `}` + "\n"
		if in.Len() != 0 || !json.Valid(out.Bytes()) || out.String() != want {
			t.Fatalf("unexpected list reply %q", out.String())
		}
		out.Reset()
	}
	if len(w.active) != 0 || w.catalog.hits != 5 {
		t.Fatal("unexpected request bookkeeping")
	}
}
func TestCatalogIsolateModesAndExpiry(t *testing.T) {
	for _, mode := range []string{"uninitialized", "dynamic", "toolsets", "expiry", "changed", "reinitialize", "wrong epoch", "legacy unknown", "bad body", "other pipe"} {
		t.Run(mode, func(t *testing.T) {
			t.Setenv("GP_TOOLSETS", "")
			w, in, out := fixtureWire()
			defer w.shutdown()
			flag := "false"
			if mode == "dynamic" {
				flag = "true"
			}
			if mode == "toolsets" {
				t.Setenv("GP_TOOLSETS", "core")
			}
			if mode != "uninitialized" {
				establish(t, w, 1, flag)
			}
			if mode == "wrong epoch" {
				_ = w.receive([]byte(fastList))
				establish(t, w, 3, "false")
				_ = w.respond([]byte(`{"jsonrpc":"2.0","id":2,"result":` + listBody + `}`))
			} else if mode == "bad body" {
				_ = w.receive([]byte(fastList))
				_ = w.respond([]byte(`{"jsonrpc":"2.0","id":2,"result":{"tools":[],"nextCursor":"abc"}}`))
			} else {
				primeList(t, w)
			}
			switch mode {
			case "expiry":
				w.catalog.expires = time.Now().Add(-time.Second)
			case "changed":
				_ = w.respond([]byte(`{"jsonrpc":"2.0","method":"notifications/tools/list_changed"}`))
			case "reinitialize":
				_ = w.receive([]byte(`{"jsonrpc":"2.0","method":"initialize","id":3}`))
			case "legacy unknown":
				establish(t, w, 3, "null")
				primeList(t, w)
			case "other pipe":
				w, in, out = fixtureWire()
				defer w.shutdown()
			}
			out.Reset()
			in.Reset()
			_ = w.receive([]byte(fastList))
			if in.String() != fastList+"\n" || out.Len() != 0 || w.catalog.hits != 0 {
				t.Fatal("list reused across boundary")
			}
		})
	}
}
func TestCatalogNeverOverridesValidator(t *testing.T) {
	t.Setenv("GP_TOOLSETS", "")
	w, in, out := fixtureWire()
	defer w.shutdown()
	establish(t, w, 1, "false")
	primeList(t, w)
	in.Reset()
	out.Reset()
	for i, params := range []string{`null`, `[]`, `{"_meta":{}}`, `{"cursor":"next"}`, `{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28"}}`, `{"filter":"x"}`} {
		row := fmt.Sprintf(`{"jsonrpc":"2.0","method":"tools/list","id":%d,"params":%s}`, 100+i, params)
		_ = w.receive([]byte(row))
		if !bytes.Contains(in.Bytes(), []byte(row+"\n")) || out.Len() != 0 {
			t.Fatalf("params: %s", params)
		}
	}
	_ = w.receive([]byte(strings.Replace(fastList, `"id":2`, `"id":101`, 1)))
	if !strings.Contains(out.String(), "Duplicate active request id") || w.catalog.hits != 0 {
		t.Fatal("duplicate id bypassed")
	}
}
