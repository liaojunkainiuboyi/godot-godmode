package main

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"time"
)

// One fixed legacy inventory per pipe, under wire.Mutex. This is never a cache
// of tool calls, managed resources, game state or per-request MCP responses.
// A request that might need authorization, paging or metadata handling always
// goes to the worker. A changed list or a new handshake starts a fresh epoch.
type inventorySnapshot struct {
	epoch   uint64
	fixed   bool
	body    []byte
	frame   []byte
	expires time.Time
	hits    int
}

func (s *inventorySnapshot) reset() {
	s.epoch++
	s.fixed = false
	s.body = nil
	s.frame = nil
	s.expires = time.Time{}
}
func (s *inventorySnapshot) initialize(c *call, line []byte) {
	if c.epoch != s.epoch || os.Getenv("GP_TOOLSETS") != "" {
		return
	}
	var x struct {
		Result struct {
			ProtocolVersion string
			Capabilities    struct{ Tools struct{ ListChanged *bool } }
		}
		Error json.RawMessage
	}
	if json.Unmarshal(line, &x) != nil || len(x.Error) != 0 {
		return
	}
	switch x.Result.ProtocolVersion {
	case "2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25":
		flag := x.Result.Capabilities.Tools.ListChanged
		s.fixed = flag != nil && !*flag
	}
}
func (s *inventorySnapshot) remember(c *call, line []byte) {
	if !s.fixed || !c.inventory || s.epoch != c.epoch || len(line) > 1<<20 {
		return
	}
	// Retain the worker's serialized result only. No request ID, error, cursor,
	// additional metadata or ephemeral notification may bleed into the next call.
	var r struct {
		Result json.RawMessage
		Error  json.RawMessage
	}

	if json.Unmarshal(line, &r) != nil || len(r.Error) != 0 {
		return
	}
	// A fixed worker always serializes this single field compactly.
	// Validate the array *alone*: a valid envelope with trailing fields
	// (including cursors) must never be promoted to a reusable reply.
	const first = `{"tools":`
	if !bytes.HasPrefix(r.Result, []byte(first+"[")) || r.Result[len(r.Result)-1] != '}' || !json.Valid(r.Result[len(first):len(r.Result)-1]) {
		return
	}
	s.body = r.Result
	s.frame = nil
	s.expires = time.Now().Add(time.Minute)
}
func (s *inventorySnapshot) reply(w io.Writer, id []byte) error {
	const prefix = "{\"jsonrpc\":\"2.0\",\"id\":"
	const sep = ",\"result\":"
	// w.Lock serializes emission. Prepare the invariant tail once, including
	// the newline, and fill only the current header. io.Writer never keeps a
	// reference after Write returns. Long IDs do not enlarge the retained frame.
	const headroom = 256
	var frame []byte
	used := len(prefix) + len(id)
	if used <= headroom {
		if s.frame == nil {
			s.frame = make([]byte, headroom, headroom+len(sep)+len(s.body)+2)
			s.frame = append(s.frame, sep...)
			s.frame = append(s.frame, s.body...)
			s.frame = append(s.frame, '}', '\n')
		}
		frame = s.frame[headroom-used:]
		copy(frame, prefix)
		copy(frame[len(prefix):], id)
	} else {
		frame = make([]byte, 0, used+len(sep)+len(s.body)+2)
		frame = append(frame, prefix...)
		frame = append(frame, id...)
		frame = append(frame, sep...)
		frame = append(frame, s.body...)
		frame = append(frame, '}', '\n')
	}
	n, e := w.Write(frame)
	if used <= headroom {
		clear(frame[:used])
	}
	if e == nil && n != len(frame) {
		e = io.ErrShortWrite
	}
	if e == nil {
		s.hits++
	}
	return e
}
func (w *wire) catalogRequest(c *call, h header) (bool, error) {
	if h.Method == "initialize" {
		w.catalog.reset()
		c.epoch = w.catalog.epoch
		return false, nil
	}
	if h.Method != "tools/list" || !w.catalog.fixed || !noArguments(h.Params) {
		return false, nil
	}
	c.epoch = w.catalog.epoch
	c.inventory = true
	if w.catalog.body == nil || !time.Now().Before(w.catalog.expires) {
		return false, nil
	}
	return true, w.catalog.reply(w.out, h.ID)
}
