package main

import "testing"

func TestMetadataReachesWorker(t *testing.T) {
	for _, line := range []string{
		`{"jsonrpc":"2.0","method":"ping","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}},"id":42}`,
		`{"jsonrpc":"2.0","method":"ping","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2099-01-01"}},"id":7}`,
		`{"jsonrpc":"2.0","method":"tools/call","params":{"name":"godot_runtime_inspect","_meta":{"progressToken":0},"arguments":{"project_path":"D:\\lab","instance":"a","op":"status"}},"id":"p"}`,
		`{"jsonrpc":"2.0","method":"tools/call","params":{"name":"godot_runtime_inspect","\u005fmeta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}},"arguments":{"project_path":"/tmp/lab","instance":"a","op":"perf"}},"id":1}`,
	} {
		m := decodeInput([]byte(line))
		if !m.valid || m.heartbeat() {
			t.Fatal("metadata bypassed verification")
		}
		c := parseCall(m.id, m.h)
		if _, _, ok := c.readSpec(); ok {
			t.Fatal("modern or progress read was short-circuited")
		}
		if m.id == "n1" && !c.perRequest {
			t.Fatal("no modern marker")
		}
	}
}
