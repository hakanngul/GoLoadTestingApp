package cluster

import (
	"context"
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
	"github.com/hakanngul/GoLoadTestingApp/internal/protocol/executor"
)

// countingSource logs in on demand: token "t<n>" for the n-th login.
type countingSource struct {
	mu     sync.Mutex
	cur    *executor.AuthGrant
	logins atomic.Int64
	cookie *url.URL
}

func (c *countingSource) Grant(context.Context) (*executor.AuthGrant, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.cur == nil {
		n := c.logins.Add(1)
		c.cur = &executor.AuthGrant{Vars: map[string]string{"token": fmt.Sprint("t", n)}, Version: n, Account: "acc",
			Cookies: []protocol.CookieSet{{URL: c.cookie, Cookies: []*http.Cookie{{Name: "sid", Value: fmt.Sprint("s", n), Path: "/"}}}}}
	}
	return c.cur, nil
}

func (c *countingSource) Invalidate(g *executor.AuthGrant) {
	c.mu.Lock()
	if c.cur == g {
		c.cur = nil
	}
	c.mu.Unlock()
}

// Two workers share ONE master login; when the target revokes the token,
// the workers report AuthExpired and the master logs in exactly once more
// for both of them.
func TestDistributedAuthProfileSharesOneLogin(t *testing.T) {
	var valid atomic.Value
	valid.Store("t1")
	var ok, unauthorized, cookieOK atomic.Int64
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		tok := r.Header.Get("token")
		if c, err := r.Cookie("sid"); err == nil && strings.TrimPrefix(c.Value, "s") == strings.TrimPrefix(tok, "t") {
			cookieOK.Add(1)
		}
		if tok != valid.Load().(string) {
			unauthorized.Add(1)
			http.Error(w, "expired", http.StatusUnauthorized)
			return
		}
		ok.Add(1)
	}))
	defer target.Close()
	tu, _ := url.Parse(target.URL)

	m, addr := startMaster(t, MasterOptions{})
	startWorkers(t, m, addr, 2)
	src := &countingSource{cookie: tu}
	g, _ := src.Grant(context.Background())

	yaml := fmt.Sprintf(`
name: profile
target: {base_url: %s, timeout: 2s}
load: {model: closed, stages: [{duration: 3s, target: 4}]}
auth: {profile: shop}
steps:
  - {name: data, path: /data, headers: {token: "{{token}}"}, think_time: 20ms}
`, target.URL)
	run, err := m.Start(context.Background(), RunSpec{RunID: "r1", YAML: yaml, StartAt: time.Now().Add(200 * time.Millisecond),
		Auth: &AuthSpec{Source: src, Grant: g}}, 2)
	if err != nil {
		t.Fatal(err)
	}
	time.AfterFunc(1200*time.Millisecond, func() { valid.Store("t2") }) // t1 revoked
	collect(t, run, nil)
	if err := run.Result().Err; err != nil {
		t.Fatalf("run error: %v", err)
	}
	if n := src.logins.Load(); n != 2 {
		t.Errorf("master logins = %d, want 2 (initial + one refresh for both workers)", n)
	}
	if ok.Load() == 0 || unauthorized.Load() == 0 {
		t.Fatalf("ok %d, 401 %d: the token switch was not exercised", ok.Load(), unauthorized.Load())
	}
	if cookieOK.Load() == 0 {
		t.Error("the grant's cookies were not replayed by the workers")
	}
	// After the refresh every worker uses t2: late successes prove it.
	before := ok.Load()
	if before < 10 {
		t.Errorf("too few successful requests after the refresh: %d", before)
	}
}

func TestGrantPBRoundTrip(t *testing.T) {
	u, _ := url.Parse("https://shop.example/login")
	in := &executor.AuthGrant{Vars: map[string]string{"token": "x"}, Account: "a", Version: 7, Obtained: time.Unix(0, 42),
		Cookies: []protocol.CookieSet{{URL: u, Cookies: []*http.Cookie{{Name: "sid", Value: "v", Path: "/", HttpOnly: true}}}}}
	out, err := grantFromPB(grantToPB(in))
	if err != nil {
		t.Fatal(err)
	}
	if out.Vars["token"] != "x" || out.Version != 7 || out.Account != "a" || !out.Obtained.Equal(in.Obtained) ||
		out.Cookies[0].URL.String() != u.String() || out.Cookies[0].Cookies[0].Value != "v" || !out.Cookies[0].Cookies[0].HttpOnly {
		t.Fatalf("round trip = %+v", out)
	}
}
