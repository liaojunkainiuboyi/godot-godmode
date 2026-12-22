package main

import (
	"errors"
	"io"
	"sync/atomic"
)

// Never hold the routing mutex while the worker's stdin pipe is full.
// A single writer retains exact FIFO ordering. Bound both bytes and count.
type mailbox struct {
	dst   io.WriteCloser
	lines chan []byte
	size  atomic.Int64
	done  chan error
}

func startMailbox(dst io.WriteCloser) *mailbox {
	m := &mailbox{dst: dst, lines: make(chan []byte, 512), done: make(chan error, 1)}
	go func() {
		var err error
		for p := range m.lines {
			if err == nil {
				var n int
				n, err = m.dst.Write(p)
				if err == nil && n != len(p) {
					err = io.ErrShortWrite
				}
				if err != nil {
					_ = m.dst.Close()
				}
			}
			m.size.Add(-int64(len(p)))
		}
		_ = m.dst.Close()
		m.done <- err
	}()
	return m
}
func (m *mailbox) Write(p []byte) (int, error) {
	n := int64(len(p))
	if m.size.Add(n) <= 384<<20 {
		select {
		case m.lines <- append([]byte(nil), p...):
			return len(p), nil
		default:
		}
	}
	m.size.Add(-n)
	return 0, errors.New("pending worker input exceeded its memory or line budget")
}
func (m *mailbox) Close() error {
	close(m.lines)
	return nil
}
