package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"
)

// Fast reads only attach to instances whose launch was acknowledged on
// this very session. Each read re-checks the launch token and fetches live
// data. Unsupported shapes, epochs, errors and older protocols go through
// the ordinary worker and its normal validation/reconnect path.
type lane struct{ project, instance string }
type call struct {
	epoch      uint64
	inventory  bool
	id         string
	raw        json.RawMessage
	scope      lane
	name       string
	args       map[string]json.RawMessage
	cancel     context.CancelFunc
	ctx        context.Context
	waiting    bool
	resumed    bool
	timer      *time.Timer
	tool       bool
	perRequest bool
	deadline   time.Time
}
type binding struct {
	Token     string
	PID       int
	Port      int
	Protocol  int
	Role      string
	Instance  string
	Project   string `json:"project_path"`
	KeepAlive bool   `json:"keep_alive"`
}

var instancePattern = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,32}$`)
var tokenPattern = regexp.MustCompile(`^[0-9a-f]{64}$`)

func norm(s string) string {
	if runtime.GOOS == "windows" {
		return strings.ToLower(s)
	}
	return s
}
func pathKey(s string) string {
	if !filepath.IsAbs(s) {
		return ""
	}
	return norm(filepath.Clean(s))
}

var resolvedProjectPath = filepath.EvalSymlinks

// A junction or debug alias can address the same running world. Resolve once
// for scheduling, leaving the original arguments untouched for the worker.
func scopeKey(s string) string {
	if !filepath.IsAbs(s) {
		return ""
	}
	if real, err := resolvedProjectPath(s); err == nil {
		return pathKey(real)
	}
	return pathKey(s)
}
func session(s lane) (binding, bool) {
	var b binding
	if s.project == "" || s.instance == "*" {
		return b, false
	}
	name := "godot_pipeline_runtime"
	if s.instance != "" {
		name += "_" + s.instance
	}
	f := filepath.Join(s.project, ".godot", name+".json")
	data, err := os.ReadFile(f)
	if err != nil || len(data) > 8192 || json.Unmarshal(data, &b) != nil {
		return b, false
	}
	return b, b.Protocol == 2 && b.Role == "runtime" && norm(b.Instance) == s.instance && b.PID > 0 && b.Port >= 7950 && b.Port < 8000 && tokenPattern.MatchString(b.Token) && pathKey(b.Project) == s.project
}
func stringArg(m map[string]json.RawMessage, k string) string {
	var s string
	_ = json.Unmarshal(m[k], &s)
	return s
}
func parseCall(id string, h header) *call {
	req := &call{id: id, raw: h.ID, name: h.Method}
	if h.Method != "tools/call" {
		return req
	}
	var t toolParams
	if !parseParams(h.Params, &t) || t.Arguments == nil {
		return req
	}
	req.tool = true
	if len(t.Meta) != 0 {
		var meta map[string]json.RawMessage
		if json.Unmarshal(t.Meta, &meta) == nil {
			req.perRequest = meta["io.modelcontextprotocol/protocolVersion"] != nil || meta["io.modelcontextprotocol/clientCapabilities"] != nil
		}
	}
	// A compact request must always reach the worker for route authorization.
	// Track the nested timeout/instance without granting a native read shortcut.
	compactRuntime := false
	if t.Name == "godot_dispatch" {
		route := stringArg(t.Arguments, "route")
		if strings.HasPrefix(route, "godot_custom_") {
			req.name = route
			return req
		}
		var nested map[string]json.RawMessage
		if json.Unmarshal(t.Arguments["args"], &nested) != nil || nested == nil {
			return req
		}
		t.Arguments = nested
		compactRuntime = strings.HasPrefix(route, "runtime.")
	}
	ms := 30000
	if raw, ok := t.Arguments["timeout"]; ok && !strings.HasPrefix(t.Name, "godot_custom_") {
		var n int
		if json.Unmarshal(raw, &n) == nil && n > 0 && n <= 2147483647 {
			ms = n
		}
	}
	req.deadline = time.Now().Add(time.Duration(ms) * time.Millisecond)
	req.name = t.Name
	if strings.HasPrefix(t.Name, "godot_custom_") {
		return req
	}
	req.scope = lane{scopeKey(stringArg(t.Arguments, "project_path")), "*"}
	if !compactRuntime && !strings.HasPrefix(t.Name, "godot_runtime_") {
		return req
	}
	instance := stringArg(t.Arguments, "instance")
	if _, ok := t.Arguments["instance"]; ok && (!instancePattern.MatchString(instance) || strings.EqualFold(instance, "default") || strings.EqualFold(instance, "launch") || strings.HasSuffix(strings.ToLower(instance), "_launch")) {
		return req
	}
	if _, ok := t.Arguments["all"]; ok {
		return req
	}
	req.scope.instance = norm(instance)
	// The worker validates per-request metadata and emits progress. Never
	// short-circuit those calls just because an earlier client initialized.
	if len(t.Meta) == 0 {
		req.args = t.Arguments
	}
	return req
}
func conflicts(a, b lane) bool {
	if a.project == "" || b.project == "" {
		return true
	}
	return a.project == b.project && (a.instance == "*" || b.instance == "*" || a.instance == b.instance)
}
func (c *call) readSpec() (string, map[string]any, bool) {
	if c.name != "godot_runtime_inspect" || c.scope.project == "" || c.scope.instance == "*" {
		return "", nil, false
	}
	op := stringArg(c.args, "op")
	body := map[string]any{}
	switch op {
	case "get_prop":
		for _, k := range []string{"path", "prop"} {
			v := stringArg(c.args, k)
			if strings.TrimSpace(v) == "" || strings.ContainsRune(v, 0) {
				return "", nil, false
			}
			body[k] = v
		}
	case "status", "perf", "profile_status", "record_status":
	case "contacts":
		if s := stringArg(c.args, "path"); strings.TrimSpace(s) != "" && !strings.ContainsRune(s, 0) {
			body["path"] = s
		} else {
			return "", nil, false
		}
	default:
		return "", nil, false
	}
	timeout := 30000
	for k, v := range c.args {
		switch k {
		case "op", "instance", "project_path":
		case "timeout":
			if json.Unmarshal(v, &timeout) != nil || timeout < 1 || timeout > 2147483647 || bytes.Equal(v, []byte("null")) {
				return "", nil, false
			}
		default:
			if _, ok := body[k]; !ok {
				return "", nil, false
			}
		}
	}
	return "runtime." + op, body, true
}

// A queued call consumes its original timeout. Never issue a stale write
// after a predecessor has used the whole budget.
func (c *call) remaining(line []byte) []byte {
	if c.deadline.IsZero() || !c.tool {
		return line
	}
	ms := time.Until(c.deadline).Milliseconds()
	if ms <= 0 {
		return nil
	}
	// Trusted user extensions expose only the function's JSON arguments.
	// A field named timeout belongs to the script. Never insert or alter it.
	if c.name == "godot_find" || strings.HasPrefix(c.name, "godot_custom_") {
		return line
	}
	var msg, params, args map[string]json.RawMessage
	if json.Unmarshal(line, &msg) != nil || json.Unmarshal(msg["params"], &params) != nil {
		return line
	}
	if raw := params["arguments"]; len(raw) > 0 && json.Unmarshal(raw, &args) != nil {
		return line
	}
	if args == nil {
		args = map[string]json.RawMessage{}
	}
	if c.name == "godot_dispatch" {
		var inner map[string]json.RawMessage
		if json.Unmarshal(args["args"], &inner) != nil || inner == nil {
			return line
		}
		inner["timeout"], _ = json.Marshal(ms)
		args["args"], _ = json.Marshal(inner)
	} else {
		args["timeout"], _ = json.Marshal(ms)
	}
	params["arguments"], _ = json.Marshal(args)
	msg["params"], _ = json.Marshal(params)
	data, _ := json.Marshal(msg)
	return data
}

type pendingLine struct {
	id   string
	data []byte
}
type wire struct {
	catalog   inventorySnapshot
	liveReads int
	sync.Mutex
	in      io.WriteCloser
	out     io.Writer
	active  map[string]*call
	bound   map[lane]binding
	waiting []pendingLine
	native  int
	closed  bool
	modern  bool
	clients map[lane]*http.Client
}

func newWire(in io.WriteCloser, out io.Writer) *wire {
	return &wire{in: in, out: out, active: map[string]*call{}, bound: map[lane]binding{}, clients: map[lane]*http.Client{}}
}
func (w *wire) shutdown() {
	w.Lock()
	defer w.Unlock()
	if w.closed {
		return
	}
	w.closed = true
	if os.Getenv("GP_HOST_STATS") == "1" {
		fmt.Fprintf(os.Stderr, "GP_HOST_READS=%d\nGP_HOST_LIST_HITS=%d\n", w.liveReads, w.catalog.hits)
	}
	for _, r := range w.active {
		if r.timer != nil {
			r.timer.Stop()
		}
		if r.cancel != nil {
			r.cancel()
		}
	}
	for _, c := range w.clients {
		c.CloseIdleConnections()
	}
	w.in.Close()
}
func (w *wire) forward(line []byte) error {
	if w.closed {
		return io.ErrClosedPipe
	}
	_, err := w.in.Write(append(line, '\n'))
	return err
}
func (w *wire) receive(line []byte) error {
	return w.accept(decodeInput(line))
}
func (w *wire) accept(m inputFrame) error {
	line, h, id := m.line, m.h, m.id
	if !m.valid {
		w.Lock()
		defer w.Unlock()
		return w.forward(line)
	}
	// Resolve project aliases before taking the writer lock. All stateful
	// calls go through one ordered consumer, including cancellation.
	var c *call
	if id != "" && !m.heartbeat() {
		c = parseCall(id, h)
	}
	w.Lock()
	defer w.Unlock()
	if id == "" {
		if h.Method == "notifications/cancelled" && len(h.ID) == 0 {
			var params map[string]json.RawMessage
			if json.Unmarshal(h.Params, &params) == nil {
				cancelled := key(params["requestId"])
				old := w.active[cancelled]
				if old != nil {
					delete(w.active, cancelled)
					if old.cancel != nil {
						old.cancel()
						return nil
					}
					if old.waiting {
						w.removeWait(old)
						w.drain()
						return nil
					}
					// A forwarded write may be unwinding after cancellation. Only a
					// newly acknowledged launch can re-enable bypass for its lane.
					w.unbind(old.scope)
				}
			}
		}
		return w.forward(line)
	}
	if w.active[id] != nil {
		_, err := fmt.Fprintf(w.out, "{\"jsonrpc\":\"2.0\",\"id\":%s,\"error\":{\"code\":-32600,\"message\":\"Duplicate active request id\"}}\n", h.ID)
		return err
	}
	if m.heartbeat() {
		// Use the validated raw ID verbatim, including escaped string IDs.
		const start = `{"jsonrpc":"2.0","id":`
		const end = `,"result":{}}` + "\n"
		reply := make([]byte, 0, len(start)+len(h.ID)+len(end))
		reply = append(reply, start...)
		reply = append(reply, h.ID...)
		reply = append(reply, end...)
		_, err := w.out.Write(reply)
		return err
	}
	if len(w.active) >= 512 {
		_, err := fmt.Fprintf(w.out, "{\"jsonrpc\":\"2.0\",\"id\":%s,\"error\":{\"code\":-32000,\"message\":\"Server busy\"}}\n", h.ID)
		return err
	}
	if handled, err := w.catalogRequest(c, h); handled {
		return err
	}
	busy, barrier := false, false
	for _, r := range w.active {
		if conflicts(c.scope, r.scope) {
			busy = true
			if r.cancel != nil || r.waiting {
				barrier = true
			}
		}
	}
	w.active[id] = c
	if barrier {
		total := len(line)
		for _, entry := range w.waiting {
			total += len(entry.data)
		}
		if len(w.waiting) >= 256 || total > 384<<20 {
			delete(w.active, id)
			_, err := fmt.Fprintf(w.out, "{\"jsonrpc\":\"2.0\",\"id\":%s,\"error\":{\"code\":-32000,\"message\":\"Server busy\"}}\n", h.ID)
			return err
		}
		c.waiting = true
		w.waiting = append(w.waiting, pendingLine{id, bytes.Clone(line)})
		if !c.deadline.IsZero() {
			c.timer = time.AfterFunc(time.Until(c.deadline), func() {
				w.Lock()
				defer w.Unlock()
				if w.closed || w.active[c.id] != c || !c.waiting {
					return
				}
				w.removeWait(c)
				w.expire(c)
				w.drain()
			})
		}
		return nil
	}
	if b, ok := w.bound[c.scope]; w.modern && ok && !busy && len(w.active) < 256 {
		if method, body, ok := c.readSpec(); ok {
			c.ctx, c.cancel = context.WithDeadline(context.Background(), c.deadline)
			w.native++
			go w.read(c, b, w.clients[c.scope], method, body, bytes.Clone(line))
			return nil
		}
	}
	return w.forward(line)
}
func (w *wire) removeWait(c *call) {
	if c.timer != nil {
		c.timer.Stop()
	}
	c.waiting = false
	for i, p := range w.waiting {
		if p.id == c.id {
			w.waiting = append(w.waiting[:i], w.waiting[i+1:]...)
			break
		}
	}
}
func (w *wire) expire(c *call) {
	delete(w.active, c.id)
	msg := map[string]any{"ok": false, "errorCode": "TIMEOUT", "message": "Request deadline elapsed"}
	body, _ := json.Marshal(msg)
	reply := map[string]any{"isError": true, "content": []map[string]string{{"type": "text", "text": string(body)}}}
	if c.perRequest {
		reply["resultType"] = "complete"
	}
	if w.modern || c.perRequest {
		reply["structuredContent"] = msg
	}
	frame, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": c.raw, "result": reply})
	_, _ = w.out.Write(append(frame, '\n'))
}
func (w *wire) resume(c *call, line []byte) {
	if data := c.remaining(line); data != nil {
		if err := w.forward(data); err != nil {
			delete(w.active, c.id)
			_, _ = fmt.Fprintf(w.out, "{\"jsonrpc\":\"2.0\",\"id\":%s,\"error\":{\"code\":-32000,\"message\":\"Worker input queue full\"}}\n", c.raw)
		}
	} else {
		w.expire(c)
	}
}

// A queued read still belongs to its original lane and deadline. Prefer the
// live transport only after all earlier operations on that lane have retired.
// Never overtake a write already sent to the worker or a pending wildcard.
func (w *wire) resumeLive(c *call, line []byte) bool {
	if !w.modern || len(w.active) >= 256 || c.name != "godot_runtime_inspect" {
		return false
	}
	b, ok := w.bound[c.scope]
	if !ok || w.clients[c.scope] == nil {
		return false
	}
	method, body, ok := c.readSpec()
	if !ok {
		return false
	}
	for _, prior := range w.active {
		if prior != c && !prior.waiting && conflicts(prior.scope, c.scope) {
			return false
		}
	}
	if time.Until(c.deadline).Milliseconds() <= 0 {
		return false
	}
	c.resumed = true
	c.ctx, c.cancel = context.WithDeadline(context.Background(), c.deadline)
	w.native++
	// The queued input is already owned by this request, not Scanner storage.
	go w.read(c, b, w.clients[c.scope], method, body, line)
	return true
}

func (w *wire) drain() {
	if w.closed || len(w.waiting) == 0 {
		return
	}
	blocked := []lane{}
	for _, r := range w.active {
		if r.cancel != nil {
			blocked = append(blocked, r.scope)
		}
	}
	pending := w.waiting
	w.waiting = nil
	for _, p := range pending {
		c := w.active[p.id]
		if c == nil {
			continue
		}
		busy := false
		for _, s := range blocked {
			if conflicts(s, c.scope) {
				busy = true
				break
			}
		}
		if busy {
			blocked = append(blocked, c.scope)
			w.waiting = append(w.waiting, p)
			continue
		}
		c.waiting = false
		if c.timer != nil {
			c.timer.Stop()
		}
		if w.resumeLive(c, p.data) {
			blocked = append(blocked, c.scope)
			continue
		}
		w.resume(c, p.data)
	}
}
func (w *wire) respond(line []byte) error {
	var id json.RawMessage
	// Avoid decoding large media payloads.
	dec := json.NewDecoder(bytes.NewReader(line))
	_, _ = dec.Token()
	for dec.More() {
		field, e := dec.Token()
		if e != nil {
			break
		}
		if field == "id" {
			_ = dec.Decode(&id)
			break
		}
		if field != "jsonrpc" {
			break
		}
		_, _ = dec.Token()
	}
	w.Lock()
	defer w.Unlock()
	if len(id) == 0 && bytes.Contains(line, []byte("notifications/tools/list_changed")) {
		w.catalog.reset()
	}
	c := w.active[key(id)]
	if c != nil {
		if c.inventory {
			w.catalog.remember(c, line)
		}
		if c.cancel == nil && !c.waiting {
			delete(w.active, c.id)
		}
		if c.tool && (bytes.Contains(line, []byte("\"isError\":true")) || bytes.Contains(line, []byte("\"error\":{\"code\":"))) {
			var envelope struct {
				Result struct{ IsError bool }
				Error  *struct{ Code int }
			}
			if json.Unmarshal(line, &envelope) != nil || envelope.Result.IsError || envelope.Error != nil {
				w.unbind(c.scope)
			}
		}
		if c.name == "initialize" && !c.tool {
			w.catalog.initialize(c, line)
			var res struct {
				Result struct{ ProtocolVersion string }
			}
			if json.Unmarshal(line, &res) == nil {
				w.modern = res.Result.ProtocolVersion >= "2025-06-18" && os.Getenv("GP_DISCOVERY") != "search" && (os.Getenv("GP_PROFILE") == "" || os.Getenv("GP_PROFILE") == "full")
			}
		}
		if c.name == "godot_runtime_launch" || c.name == "godot_runtime_stop" {
			w.unbind(c.scope)
			if c.name == "godot_runtime_launch" {
				var res struct {
					Result struct {
						StructuredContent struct {
							Ok    bool
							PID   int
							Ready bool
						}
					}
				}
				_ = json.Unmarshal(line, &res)
				rc := res.Result.StructuredContent
				if rc.Ok && rc.Ready {
					if b, ok := session(c.scope); ok && rc.PID == b.PID {
						w.bound[c.scope] = b
						w.clients[c.scope] = &http.Client{
							Transport:     &http.Transport{DisableCompression: true, DisableKeepAlives: !b.KeepAlive, IdleConnTimeout: 15 * time.Second, MaxIdleConns: 1},
							CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
						}
					}
				}
			}
		}
	}
	_, err := w.out.Write(append(line, '\n'))
	return err
}
func (w *wire) unbind(s lane) {
	for k, client := range w.clients {
		if conflicts(k, s) {
			client.CloseIdleConnections()
			delete(w.bound, k)
			delete(w.clients, k)
		}
	}
}

func live(c *call, b binding, client *http.Client, method string, body map[string]any) []byte {
	// Re-check aliases after spending time in a queue. Do filesystem work
	// outside the writer lock so heartbeats can still run.
	if c.resumed && scopeKey(stringArg(c.args, "project_path")) != c.scope.project {
		return nil
	}
	if current, ok := session(c.scope); !ok || current != b {
		return nil
	}
	if _, err := os.Stat(filepath.Join(c.scope.project, "project.godot")); err != nil {
		return nil
	}
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return nil
	}
	id := hex.EncodeToString(raw[:])
	payload, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": body, "deadline_ms": max(1, time.Until(c.deadline).Milliseconds())})
	req, err := http.NewRequestWithContext(c.ctx, "POST", fmt.Sprintf("http://127.0.0.1:%d/rpc", b.Port), bytes.NewReader(payload))
	if err != nil {
		return nil
	}
	req.Header.Set("Authorization", "Bearer "+b.Token)
	req.Header.Set("Content-Type", "application/json")
	// The engine opts into reuse explicitly. Go otherwise only sends
	// Connection: close, leaving HTTP/1.1 keep-alive implicit.
	if b.KeepAlive {
		req.Header.Set("Connection", "keep-alive")
	}
	res, err := client.Do(req)
	if err != nil {
		return nil
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return nil
	}
	contents, err := io.ReadAll(io.LimitReader(res.Body, (128<<20)+1))
	if err != nil || len(contents) > 128<<20 {
		return nil
	}
	var reply struct {
		JSONRPC, ID string
		Result      json.RawMessage
		Error       json.RawMessage
	}
	if json.Unmarshal(contents, &reply) != nil || reply.ID != id || reply.JSONRPC != "2.0" || len(reply.Error) > 0 || len(reply.Result) < 2 || reply.Result[0] != '{' {
		return nil
	}
	object := append([]byte("{\"ok\":true"), ',')
	if len(reply.Result) == 2 {
		object = object[:len(object)-1]
	}
	object = append(object, reply.Result[1:]...)
	data, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": c.raw, "result": map[string]any{
		"content": []map[string]string{{"type": "text", "text": string(object)}}, "isError": false, "structuredContent": json.RawMessage(object)}})
	return data
}
func (w *wire) read(c *call, b binding, client *http.Client, method string, body map[string]any, line []byte) {
	data := live(c, b, client, method, body)
	w.Lock()
	defer w.Unlock()
	w.native--
	defer w.drain()
	defer c.cancel()
	if w.closed || w.active[c.id] != c {
		return
	}
	if len(data) > 0 {
		w.liveReads++
		delete(w.active, c.id)
		_, _ = w.out.Write(append(data, '\n'))
	} else if c.ctx.Err() != nil {
		w.expire(c)
	} else {
		c.cancel()
		c.cancel = nil
		w.resume(c, line)
	}
}
