package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"runtime"
	"time"
)

type inputFrame struct {
	h     header
	id    string
	line  []byte
	valid bool
	ready <-chan struct{}
}

// Older Go toolchains use the map decoder to preserve JSON-RPC's exact
// case-sensitive field names. Duplicate keys keep the worker's last value.
func legacyHeader(line []byte, h *header) bool {
	var fields map[string]json.RawMessage
	if json.Unmarshal(line, &fields) != nil || json.Unmarshal(fields["jsonrpc"], &h.JSONRPC) != nil || json.Unmarshal(fields["method"], &h.Method) != nil {
		return false
	}
	h.ID = fields["id"]
	h.Params = fields["params"]
	return true
}

type toolParams struct {
	Meta      json.RawMessage            `json:"_meta"`
	Name      string                     `json:"name"`
	Arguments map[string]json.RawMessage `json:"arguments"`
}

func legacyParams(raw []byte, p *toolParams) bool {
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil {
		return false
	}
	p.Meta = fields["_meta"]
	return json.Unmarshal(fields["name"], &p.Name) == nil && json.Unmarshal(fields["arguments"], &p.Arguments) == nil
}

var parseHeader = legacyHeader
var parseParams = legacyParams

func decodeInput(line []byte) inputFrame {
	m := inputFrame{line: line}
	if !parseHeader(line, &m.h) || m.h.JSONRPC != "2.0" {
		return m
	}
	m.id = key(m.h.ID)
	m.valid = true
	return m
}
func (m inputFrame) plainList() bool {
	return m.valid && m.id != "" && m.h.Method == "tools/list" && noArguments(m.h.Params)
}
func noArguments(p []byte) bool { return len(p) == 0 || bytes.Equal(p, []byte("{}")) }
func (m inputFrame) heartbeat() bool {
	return m.valid && m.id != "" && m.h.Method == "ping" && noArguments(m.h.Params)
}

// Bound lookahead so a burst of calls to resolve paths cannot stall an
// unrelated heartbeat. The reader owns the outstanding set. Acknowledgement
// after w.accept bridges it to w.active without a gap in duplicate checks.
// Initialization, cancellation, malformed envelopes and reused IDs are FIFO.
func (w *wire) consume(src io.Reader) error {
	if runtime.GOOS == "windows" {
		// Keep blocking Windows pipe reads on a dedicated OS thread. No change
		// to affinity, priority or the number of Go execution contexts.
		runtime.LockOSThread()
		defer runtime.UnlockOSThread()
	}
	const depth = 16
	const lookahead = 2 << 20
	type registration struct {
		id      string
		bytes   int
		barrier bool
	}
	handoff := make(chan inputFrame, depth)
	ack := make(chan struct{}, depth)
	done := make(chan struct{})
	var dispatchErr error
	go func() {
		defer close(done)
		for m := range handoff {
			// Coalesce a burst only after real interleaving has been observed.
			// On the next arrival, the reader either handles a ready small
			// response or releases the dispatcher immediately. A single list
			// miss returns us to the ordinary path.
			if m.ready != nil {
				timer := time.NewTimer(32 * time.Microsecond)
				select {
				case <-m.ready:
					timer.Stop()
				case <-timer.C:
				}
			}
			if dispatchErr = w.accept(m); dispatchErr != nil {
				return
			}
			ack <- struct{}{}
		}
	}()
	var queue [depth]registration
	head, n, size, barriers := 0, 0, 0, 0
	retire := func() {
		slot := &queue[head]
		if slot.barrier {
			barriers--
		}
		size -= slot.bytes
		*slot = registration{}
		head = (head + 1) % depth
		n--
	}
	var lastBeat time.Time
	var signal chan struct{}
	release := func() {
		if signal != nil {
			close(signal)
			signal = nil
		}
	}
	scanErr := stream(src, func(line []byte) error {
		m := decodeInput(line)
		for len(ack) > 0 {
			<-ack
			retire()
		}
		if m.heartbeat() && barriers == 0 {
			free := true
			for i := 0; i < n; i++ {
				if queue[(head+i)%depth].id == m.id {
					free = false
					break
				}
			}
			if free {
				if n > 0 {
					lastBeat = time.Now()
				}
				defer release()
				return w.accept(m)
			}
		}
		release()
		for n >= depth || n > 0 && size+len(line) > lookahead {
			select {
			case <-ack:
				retire()
			case <-done:
				return dispatchErr
			}
		}
		// The scanner reuses its backing array. Pass one owned copy to the
		// dispatcher. A large frame is queued by itself.
		m.line = bytes.Clone(line)
		if m.plainList() && n == 0 && !lastBeat.IsZero() && time.Since(lastBeat) < time.Second {
			signal = make(chan struct{})
			m.ready = signal
		}
		lastBeat = time.Time{}
		// Only an unrelated heartbeat can pass a plain list request. Keep
		// all other requests FIFO and leave duplicate IDs on the slow path.
		barrier := !m.valid || (m.h.Method != "tools/call" && !m.plainList()) || m.id == ""
		queue[(head+n)%depth] = registration{m.id, len(line), barrier}
		n++
		size += len(line)
		if barrier {
			barriers++
		}
		select {
		case handoff <- m:
			return nil
		case <-done:
			return dispatchErr
		}
	})
	release()
	close(handoff)
	<-done
	return errors.Join(scanErr, dispatchErr)
}
