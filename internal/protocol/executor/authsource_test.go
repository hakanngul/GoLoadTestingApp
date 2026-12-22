package executor

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/protocol"
)

type fakeSource struct {
	mu          sync.Mutex
	grant       *AuthGrant
	err         error
	grants      atomic.Int64
	invalidated atomic.Int64
	next        func() *AuthGrant
}

func (f *fakeSource) Grant(context.Context) (*AuthGrant, error) {
	f.grants.Add(1)
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.err != nil {
		return nil, f.err
	}
	if f.grant == nil && f.next != nil {
		f.grant = f.next()
	}
	return f.grant, nil
}

func (f *fakeSource) Invalidate(g *AuthGrant) {
	f.invalidated.Add(1)
	f.mu.Lock()
	if f.grant == g {
		f.grant = nil
	}
	f.mu.Unlock()
}

const profileYAML = `
name: profile
target: {base_url: %BASE%, timeout: 5s}
load: {model: closed, stages: [{duration: 1s, target: 1}]}
auth: {profile: shop%EXTRA%}
steps:
  - name: data
    path: /data
    headers: {token: "{{token}}", X-Gw: "{{gw}}"}
`

func profileServer(t *testing.T, valid *atomic.Value) (*httptest.Server, *atomic.Value) {
	t.Helper()
	seen := &atomic.Value{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, _ := r.Cookie("sid")
		sid := ""
		if c != nil {
			sid = c.Value
		}
		seen.Store(fmt.Sprintf("token=%s gw=%s sid=%s auth=%s", r.Header.Get("token"), r.Header.Get("X-Gw"), sid, r.Header.Get("Authorization")))
		if r.Header.Get("token") != valid.Load().(string) {
			http.Error(w, "nope", http.StatusUnauthorized)
			return
		}
		w.Write([]byte("ok"))
	}))
	t.Cleanup(srv.Close)
	return srv, seen
}

func newProfileExec(t *testing.T, base, extra string, src AuthSource, onFatal func(error)) protocol.Executor {
	t.Helper()
	y := strings.ReplaceAll(strings.ReplaceAll(profileYAML, "%BASE%", base), "%EXTRA%", extra)
	ex, closeEx, err := New(parse(t, y), Options{Auth: src, OnAuthFatal: onFatal})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	t.Cleanup(closeEx)
	return ex
}

func TestProfileUsesGrantVarsAndCookies(t *testing.T) {
	valid := &atomic.Value{}
	valid.Store("t1")
	srv, seen := profileServer(t, valid)
	u, _ := url.Parse(srv.URL)
	src := &fakeSource{grant: &AuthGrant{Vars: map[string]string{"token": "t1", "gw": "Basic g"}, Version: 1,
		Cookies: []protocol.CookieSet{{URL: u, Cookies: []*http.Cookie{{Name: "sid", Value: "s1", Path: "/"}}}}}}
	ex := newProfileExec(t, srv.URL, "", src, nil)
	c := &collector{}
	iterate(ex, nil, c)
	if got := c.count("data", false); got != 1 {
		t.Fatalf("data ok = %d: %s", got, c.steps())
	}
	if got := seen.Load(); got != "token=t1 gw=Basic g sid=s1 auth=" {
		t.Errorf("request = %v (no header must be injected without auth.value)", got)
	}
}

func TestProfileInjectsValueWhenSet(t *testing.T) {
	valid := &atomic.Value{}
	valid.Store("t1")
	srv, seen := profileServer(t, valid)
	src := &fakeSource{grant: &AuthGrant{Vars: map[string]string{"token": "t1"}}}
	ex := newProfileExec(t, srv.URL, `, value: "Bearer {{token}}"`, src, nil)
	iterate(ex, nil, &collector{})
	if got := seen.Load().(string); !strings.HasSuffix(got, "auth=Bearer t1") {
		t.Errorf("request = %v", got)
	}
}

func TestProfile401Invalidates(t *testing.T) {
	valid := &atomic.Value{}
	valid.Store("t2")
	srv, _ := profileServer(t, valid)
	n := 0
	src := &fakeSource{next: func() *AuthGrant {
		n++
		return &AuthGrant{Vars: map[string]string{"token": fmt.Sprint("t", n)}, Version: int64(n)}
	}}
	ex := newProfileExec(t, srv.URL, "", src, nil)
	c := &collector{}
	iterate(ex, nil, c) // t1 rejected
	iterate(ex, nil, c) // t2 accepted
	if src.invalidated.Load() != 1 || c.count("data", false) != 1 || c.count("data", true) != 1 {
		t.Fatalf("invalidated %d, results %s", src.invalidated.Load(), c.steps())
	}
}

func TestProfileExhaustedIsFatal(t *testing.T) {
	srv := httptest.NewServer(http.NotFoundHandler())
	defer srv.Close()
	src := &fakeSource{err: fmt.Errorf("shop: %w", ErrAuthExhausted)}
	var fatal atomic.Value
	ex := newProfileExec(t, srv.URL, "", src, func(err error) { fatal.Store(err) })
	c := &collector{}
	iterate(ex, nil, c)
	if c.count("auth:login", true) != 1 || c.count("data", false)+c.count("data", true) != 0 {
		t.Fatalf("results %s", c.steps())
	}
	if err, _ := fatal.Load().(error); !errors.Is(err, ErrAuthExhausted) {
		t.Errorf("OnAuthFatal not called: %v", fatal.Load())
	}
}

func TestProfileCancelledGrantReportsNothing(t *testing.T) {
	src := &fakeSource{err: context.Canceled}
	ex := newProfileExec(t, "http://127.0.0.1:1", "", src, nil)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	c := &collector{}
	ex.Iterate(ctx, nil, time.Now(), c.sink)
	if len(c.res) != 0 {
		t.Errorf("results after cancel: %s", c.steps())
	}
}

func TestProfileNeedsSource(t *testing.T) {
	y := strings.ReplaceAll(strings.ReplaceAll(profileYAML, "%BASE%", "http://x"), "%EXTRA%", "")
	if _, _, err := New(parse(t, y), Options{}); err == nil || !strings.Contains(err.Error(), "needs the GoLoad server") {
		t.Fatalf("err = %v", err)
	}
}
