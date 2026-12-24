package goload

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/coder/websocket"

	"github.com/hakanngul/GoLoadTestingApp/internal/protocol"
)

// Socket is an open WebSocket connection of a virtual user. It is closed at
// the end of the iteration at the latest.
type Socket struct {
	u    *User
	conn *websocket.Conn
	name string
	sent time.Time // last Send, until an Expect used it
}

// WebSocket connects to path (relative to the base URL, or an absolute ws or
// wss URL) and records the handshake as a step. Name, WithHeader apply.
func (u *User) WebSocket(path string, opts ...RequestOption) (*Socket, error) {
	q := request{headers: u.header()}
	for _, o := range opts {
		o(&q)
	}
	if q.name == "" {
		p, _, _ := strings.Cut(path, "?")
		q.name = "WS " + p
	}
	if q.headers.Get("User-Agent") == "" {
		q.headers.Set("User-Agent", protocol.UserAgent())
	}
	target := path
	if !strings.Contains(path, "://") {
		target = u.e.base + "/" + strings.TrimPrefix(path, "/")
	}
	start := time.Now()
	if !u.intended.IsZero() && u.intended.Before(start) {
		start = u.intended
	}
	u.intended = time.Time{}

	ctx, cancel := context.WithTimeout(u.ctx, u.e.timeout)
	defer cancel()
	conn, resp, err := websocket.Dial(ctx, target, &websocket.DialOptions{HTTPClient: u.wsClient, HTTPHeader: q.headers})
	if u.ctx.Err() != nil {
		if conn != nil {
			conn.CloseNow()
		}
		return nil, u.ctx.Err()
	}
	status := 0
	if resp != nil {
		status = resp.StatusCode
	}
	u.record(q.name, status, time.Since(start), 0, err)
	if err != nil {
		return nil, err
	}
	conn.SetReadLimit(maxBody)
	s := &Socket{u: u, conn: conn, name: q.name}
	u.sockets = append(u.sockets, s)
	return s, nil
}

// Send writes a text message. Only a failure is recorded as a step.
func (s *Socket) Send(msg string) error {
	ctx, cancel := context.WithTimeout(s.u.ctx, s.u.e.timeout)
	defer cancel()
	s.sent = time.Now()
	err := s.conn.Write(ctx, websocket.MessageText, []byte(msg))
	if err != nil && s.u.ctx.Err() == nil {
		s.u.record(s.name+":send", 0, time.Since(s.sent), 0, err)
	}
	return err
}

// Expect waits for a message containing substr, skipping others, and returns
// it. The step "<name>:receive" measures from the last Send (or from this
// call) to the message.
func (s *Socket) Expect(substr string) (string, error) {
	start := s.sent
	if start.IsZero() {
		start = time.Now()
	}
	s.sent = time.Time{}
	ctx, cancel := context.WithTimeout(s.u.ctx, s.u.e.timeout)
	defer cancel()
	for {
		_, data, err := s.conn.Read(ctx)
		if s.u.ctx.Err() != nil {
			return "", s.u.ctx.Err()
		}
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			err = fmt.Errorf("no message containing %q within %s", substr, s.u.e.timeout)
		}
		if err == nil && !strings.Contains(string(data), substr) {
			continue
		}
		s.u.record(s.name+":receive", http.StatusSwitchingProtocols, time.Since(start), int64(len(data)), err)
		return string(data), err
	}
}

// Close closes the connection normally.
func (s *Socket) Close() error { return s.conn.Close(websocket.StatusNormalClosure, "") }

func (u *User) closeSockets() {
	for _, s := range u.sockets {
		s.conn.CloseNow() // no-op after Close
	}
}

// record reports one step.
func (u *User) record(name string, status int, d time.Duration, bytes int64, err error) {
	u.failed = u.failed || err != nil
	u.sink(protocol.Result{Step: u.e.stepName(name), Status: status, Latency: d, Bytes: bytes, Err: err})
}
