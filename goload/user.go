package goload

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/codescn"
	"github.com/hakanngul/GoLoadTestingApp/internal/protocol"
	"github.com/hakanngul/GoLoadTestingApp/internal/protocol/httpx"
	"github.com/hakanngul/GoLoadTestingApp/internal/scenario"
)

const (
	// maxBody is how much of a response body is kept; the rest is read and
	// counted, but not stored.
	maxBody = 1 << 20
	// maxSteps bounds distinct step names, so that names built from ids
	// cannot exhaust memory; later ones are reported together.
	maxSteps  = 100
	otherStep = "(other)"
	// stopTimeout bounds OnStop.
	stopTimeout = 10 * time.Second
)

type codeExecutor struct {
	types     []UserType
	assign    *assigner
	base      string
	headers   map[string]string
	timeout   time.Duration
	cookies   bool
	transport *http.Transport
	client    http.Client // copied per iteration to attach the cookie jar
	wsTr      *http.Transport
	wsClient  http.Client // HTTP/1.1, for WebSocket handshakes

	mu    sync.RWMutex
	names map[string]bool
}

func newExecutor(sc *scenario.Scenario, types []UserType, o codescn.Options) *codeExecutor {
	opts := o.HTTP
	e := &codeExecutor{
		types:   types,
		assign:  newAssigner(types, o),
		base:    strings.TrimSuffix(sc.Target.BaseURL, "/"),
		headers: sc.Target.Headers,
		timeout: sc.Target.Timeout.Duration,
		cookies: sc.Target.CookiesEnabled(),
		names:   map[string]bool{},
	}
	if e.timeout <= 0 {
		e.timeout = 30 * time.Second
	}
	e.transport = httpx.NewTransport(sc.Target.InsecureSkipVerify, e.timeout, opts)
	follow, limit := sc.Target.FollowsRedirects(), sc.Target.MaxRedirects
	if limit <= 0 {
		limit = scenario.DefaultMaxRedirects
	}
	e.client = http.Client{
		Transport: newGuard(e.base, e.transport, opts),
		CheckRedirect: func(_ *http.Request, via []*http.Request) error {
			if !follow {
				return http.ErrUseLastResponse
			}
			if len(via) > limit {
				return fmt.Errorf("stopped after %d redirects", limit)
			}
			return nil
		},
	}
	e.wsTr = httpx.NewTransport(sc.Target.InsecureSkipVerify, e.timeout, opts)
	e.wsTr.ForceAttemptHTTP2 = false // the upgrade needs HTTP/1.1
	e.wsClient = http.Client{
		Transport:     newGuard(e.base, e.wsTr, opts),
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	return e
}

func (e *codeExecutor) close() {
	e.transport.CloseIdleConnections()
	e.wsTr.CloseIdleConnections()
}

func (e *codeExecutor) stepName(name string) string {
	e.mu.RLock()
	ok := e.names[name]
	e.mu.RUnlock()
	if ok {
		return name
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if !e.names[name] && len(e.names) >= maxSteps {
		return otherStep
	}
	e.names[name] = true
	return name
}

// Iterate implements protocol.Executor.
func (e *codeExecutor) Iterate(ctx context.Context, vars map[string]string, intended time.Time, sink func(protocol.Result)) {
	// The session is the virtual user: the engine keeps one per user in the
	// closed model.
	session := protocol.SessionFrom(ctx)
	fresh := session == nil
	if fresh { // open model: this user lives for one iteration
		ctx, session = protocol.EnsureSession(ctx)
		defer session.Close()
	}
	client, wsClient := e.client, e.wsClient
	if e.cookies {
		client.Jar, wsClient.Jar = session, session
	}
	u := &User{typ: e.typeOf(ctx, session, fresh), e: e, session: session, client: &client, wsClient: &wsClient,
		vars: vars, intended: intended, sink: sink}
	u.setContext(ctx)
	defer u.closeSockets()
	if session.Values[startedKey] == nil {
		if u.typ.OnStart != nil {
			u.run(u.typ.OnStart)
			if u.failed || ctx.Err() != nil {
				return
			}
		}
		u.Store(startedKey, true)
		if u.typ.OnStop != nil {
			session.OnClose(func() { u.stop() })
		}
	}
	u.run(u.typ.Run)
}

// stop runs OnStop for the user that u was the first iteration of. The run
// may already be stopping, so it gets its own deadline.
func (u *User) stop() {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(u.ctx), stopTimeout)
	defer cancel()
	last := *u
	last.failed, last.sockets, last.vars, last.intended = false, nil, nil, time.Time{}
	last.setContext(ctx)
	defer last.closeSockets()
	last.run(u.typ.OnStop)
}

// run calls fn and records its error, unless a request already failed.
func (u *User) run(fn Func) {
	err := func() (err error) {
		defer func() {
			if p := recover(); p != nil {
				err = fmt.Errorf("panic: %v", p)
			}
		}()
		return fn(u)
	}()
	if err != nil && !u.failed && u.ctx.Err() == nil {
		u.failed = true
		u.sink(protocol.Result{Step: "scenario", Err: err})
	}
}

// guard applies the target allowlist to requests leaving the base URL's host,
// including redirect hops, like the YAML executors do.
type guard struct {
	host  string
	next  http.RoundTripper
	check func(string) error
	only  bool // no allowlist: refuse other hosts
}

func newGuard(base string, next http.RoundTripper, opts httpx.Options) *guard {
	g := &guard{next: next, check: opts.CheckRedirect, only: opts.RestrictRedirects}
	if opts.CheckURL != nil {
		g.check = opts.CheckURL
	}
	if u, err := url.Parse(base); err == nil {
		g.host = u.Host
	}
	return g
}

func (g *guard) RoundTrip(r *http.Request) (*http.Response, error) {
	if !strings.EqualFold(r.URL.Host, g.host) {
		var err error
		switch {
		case g.check != nil:
			err = g.check(r.URL.String())
		case g.only:
			err = errors.New("only the base_url host may be requested")
		}
		if err != nil {
			return nil, fmt.Errorf("target %s not allowed: %w", r.URL.Host, err)
		}
	}
	return g.next.RoundTrip(r)
}

// User is one virtual user during one iteration. It is not safe for
// concurrent use.
type User struct {
	ctx      context.Context
	e        *codeExecutor
	typ      *UserType
	client   *http.Client
	vars     map[string]string
	intended time.Time // scheduled start, until the first request or think
	sink     func(protocol.Result)
	failed   bool

	session  *protocol.Session
	wsClient *http.Client
	sockets  []*Socket
}

// Keys of the values goload keeps in a session.
const (
	startedKey = "goload.started"
	headersKey = "goload.headers"
)

// Store keeps a value for this virtual user across iterations.
func (u *User) Store(key string, value any) {
	if u.session.Values == nil {
		u.session.Values = map[string]any{}
	}
	u.session.Values[key] = value
}

// Load returns a value kept with Store, or nil.
func (u *User) Load(key string) any { return u.session.Values[key] }

// SetHeader adds a header to every later request of this virtual user,
// e.g. Authorization after a login.
func (u *User) SetHeader(name, value string) {
	h, _ := u.Load(headersKey).(http.Header)
	if h == nil {
		h = http.Header{}
		u.Store(headersKey, h)
	}
	h.Set(name, value)
}

// header returns the headers every request of this user starts with.
func (u *User) header() http.Header {
	h := http.Header{}
	for k, v := range u.e.headers {
		h.Set(k, v)
	}
	own, _ := u.Load(headersKey).(http.Header)
	for k, v := range own {
		h[k] = v
	}
	return h
}

// Context is cancelled when the run stops. UserFrom finds the user in it.
func (u *User) Context() context.Context { return u.ctx }

// Var returns a value of the current data row (CSV) or one set with SetVar.
func (u *User) Var(name string) string { return u.vars[name] }

// SetVar stores a value for the rest of this iteration.
func (u *User) SetVar(name, value string) {
	if u.vars == nil {
		u.vars = map[string]string{}
	}
	u.vars[name] = value
}

// Think pauses like a real user would. It is not part of any latency.
func (u *User) Think(d time.Duration) {
	u.intended = time.Time{}
	if d <= 0 || codescn.NoThink(u.ctx) {
		return
	}
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-t.C:
	case <-u.ctx.Done():
	}
}

// ThinkBetween pauses for a random duration in [min, max].
func (u *User) ThinkBetween(min, max time.Duration) {
	if max > min {
		min += rand.N(max - min + 1)
	}
	u.Think(min)
}

type request struct {
	name    string
	headers http.Header
	expect  []int
	checks  []func(*Response) error
}

// RequestOption adjusts one request.
type RequestOption func(*request)

// Name sets the step name in reports (default "METHOD path" without the
// query). Use it for paths containing ids, e.g. Name("GET /orders/:id").
func Name(n string) RequestOption { return func(r *request) { r.name = n } }

// WithHeader sets a request header.
func WithHeader(name, value string) RequestOption {
	return func(r *request) { r.headers.Set(name, value) }
}

// Expect lists the successful status codes (default: any below 400).
func Expect(status ...int) RequestOption { return func(r *request) { r.expect = status } }

// Check fails the request if f returns an error.
func Check(f func(*Response) error) RequestOption {
	return func(r *request) { r.checks = append(r.checks, f) }
}

// Response is the outcome of a request. Err is nil on success.
type Response struct {
	Status   int // 0 if no response was received
	Header   http.Header
	Body     []byte // at most 1 MiB
	Duration time.Duration
	Err      error
}

// OK reports whether the request succeeded.
func (r *Response) OK() bool { return r.Err == nil }

// JSON decodes the body into v.
func (r *Response) JSON(v any) error { return json.Unmarshal(r.Body, v) }

// Get sends a GET request.
func (u *User) Get(path string, opts ...RequestOption) *Response {
	return u.Do(http.MethodGet, path, nil, opts...)
}

// Post sends a POST request; see Do for body.
func (u *User) Post(path string, body any, opts ...RequestOption) *Response {
	return u.Do(http.MethodPost, path, body, opts...)
}

// Put sends a PUT request; see Do for body.
func (u *User) Put(path string, body any, opts ...RequestOption) *Response {
	return u.Do(http.MethodPut, path, body, opts...)
}

// Delete sends a DELETE request.
func (u *User) Delete(path string, opts ...RequestOption) *Response {
	return u.Do(http.MethodDelete, path, nil, opts...)
}

// Do sends a request and records it as one step. path is relative to the base
// URL, or an absolute http(s) URL. body may be nil, a string, []byte, or any
// other value, which is sent as JSON.
func (u *User) Do(method, path string, body any, opts ...RequestOption) *Response {
	q := request{headers: u.header()}
	var payload []byte
	var bodyErr error
	switch b := body.(type) {
	case nil:
	case string:
		payload = []byte(b)
	case []byte:
		payload = b
	default:
		payload, bodyErr = json.Marshal(b)
		q.headers.Set("Content-Type", "application/json")
	}
	for _, o := range opts {
		o(&q)
	}
	if q.name == "" {
		p, _, _ := strings.Cut(path, "?")
		q.name = method + " " + p
	}

	start := time.Now()
	if !u.intended.IsZero() && u.intended.Before(start) {
		start = u.intended // coordinated omission: count the queueing delay
	}
	u.intended = time.Time{}
	res := &Response{Err: bodyErr}
	var n int64
	if res.Err == nil && u.ctx.Err() == nil {
		n, res.Err = u.send(method, path, payload, q.headers, res)
	}
	res.Duration = time.Since(start)
	if u.ctx.Err() != nil {
		res.Err = u.ctx.Err()
		return res // run stopped: not a failure of the target
	}
	if res.Err == nil {
		res.Err = q.verify(res)
	}
	u.record(q.name, res.Status, res.Duration, n, res.Err)
	return res
}

func (u *User) send(method, path string, body []byte, h http.Header, res *Response) (int64, error) {
	target := path
	if !strings.HasPrefix(path, "http://") && !strings.HasPrefix(path, "https://") {
		target = u.e.base + "/" + strings.TrimPrefix(path, "/")
	}
	ctx, cancel := context.WithTimeout(u.ctx, u.e.timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, method, target, bytes.NewReader(body))
	if err != nil {
		return 0, err
	}
	req.Header = h
	if h.Get("User-Agent") == "" {
		h.Set("User-Agent", protocol.UserAgent())
	}
	resp, err := u.client.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	res.Status, res.Header = resp.StatusCode, resp.Header
	var buf bytes.Buffer
	n, err := io.Copy(&buf, io.LimitReader(resp.Body, maxBody))
	if err == nil {
		var rest int64
		rest, err = io.Copy(io.Discard, resp.Body)
		n += rest
	}
	res.Body = buf.Bytes()
	return n, err
}

func (q *request) verify(res *Response) error {
	ok := res.Status < 400
	if len(q.expect) > 0 {
		ok = false
		for _, s := range q.expect {
			ok = ok || s == res.Status
		}
	}
	if !ok {
		return fmt.Errorf("unexpected status %d", res.Status)
	}
	for _, f := range q.checks {
		if err := f(res); err != nil {
			return fmt.Errorf("check: %w", err)
		}
	}
	return nil
}
