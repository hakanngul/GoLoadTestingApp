package authprofile

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
	"github.com/hakanngul/GoLoadTestingApp/internal/protocol/executor"
	"github.com/hakanngul/GoLoadTestingApp/internal/protocol/httpx"
	"github.com/hakanngul/GoLoadTestingApp/internal/store"
)

// loginServer answers POST /login {"u","p"} with {"data":{"token":...}}
// and a session cookie. Behaviour per user: "ok*" succeed, "rate*" get 429
// (permanent), "captcha*" get 200 with captchaRequired (permanent),
// "flaky*" get 500 (transient).
type loginServer struct {
	*httptest.Server
	logins  atomic.Int64
	perUser sync.Map // user -> *atomic.Int64
	delay   time.Duration
	lastHdr atomic.Value // last X-Gw header
}

func newLoginServer(t *testing.T) *loginServer {
	t.Helper()
	s := &loginServer{}
	s.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var in struct{ U, P string }
		_ = json.NewDecoder(r.Body).Decode(&in)
		if s.delay > 0 {
			time.Sleep(s.delay)
		}
		s.logins.Add(1)
		c, _ := s.perUser.LoadOrStore(in.U, new(atomic.Int64))
		n := c.(*atomic.Int64).Add(1)
		s.lastHdr.Store(r.Header.Get("X-Gw"))
		switch {
		case in.P != "pw-"+in.U:
			http.Error(w, "wrong password", http.StatusForbidden)
		case strings.HasPrefix(in.U, "rate"):
			http.Error(w, "slow down", http.StatusTooManyRequests)
		case strings.HasPrefix(in.U, "captcha"):
			fmt.Fprint(w, `{"statusCode":429,"data":{"captchaRequired":true}}`)
		case strings.HasPrefix(in.U, "flaky"):
			http.Error(w, "boom", http.StatusInternalServerError)
		default:
			http.SetCookie(w, &http.Cookie{Name: "sid", Value: fmt.Sprintf("%s-%d", in.U, n), Path: "/"})
			fmt.Fprintf(w, `{"data":{"token":"tok-%s-%d"}}`, in.U, n)
		}
	}))
	t.Cleanup(s.Close)
	return s
}

func (s *loginServer) count(u string) int64 {
	c, ok := s.perUser.Load(u)
	if !ok {
		return 0
	}
	return c.(*atomic.Int64).Load()
}

type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *clock) add(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

type fixture struct {
	srv    *loginServer
	st     *store.Memory
	p      *Provider
	clk    *clock
	sleeps atomic.Int64
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	f := &fixture{srv: newLoginServer(t), st: store.NewMemory(), clk: &clock{t: time.Unix(1_700_000_000, 0)}}
	f.p = New(Options{Store: f.st, Now: f.clk.now, Sleep: func(ctx context.Context, d time.Duration) bool {
		f.sleeps.Add(1)
		f.clk.add(d)
		return ctx.Err() == nil
	}})
	return f
}

func (f *fixture) profile(t *testing.T, name string, users ...string) model.AuthProfile {
	t.Helper()
	p := model.AuthProfile{
		Name: name,
		Login: model.AuthProfileLogin{
			URL:     f.srv.URL + "/login",
			Headers: map[string]string{"Content-Type": "application/json", "X-Gw": "{{gw}}"},
			Body:    `{"u":"{{username}}","p":"{{password}}"}`,
			Extract: []model.AuthExtract{{Var: "token", From: "json", Expr: "data.token"}},
		},
		SecretVars: map[string]string{"gw": "Basic gw-secret"},
		Failure: model.AuthFailurePolicy{PermanentStatus: []int{429, 423}, PermanentBody: []string{"captchaRequired"},
			Retries: 2, BetweenAccountsMs: 10},
	}
	for _, u := range users {
		p.Accounts = append(p.Accounts, model.AuthAccount{Username: u, Password: "pw-" + u})
	}
	if strings.HasPrefix(users[0], "captcha") {
		p.Login.ExpectStatus = 0
		p.Login.Extract = []model.AuthExtract{{Var: "token", From: "json", Expr: "data.token"}}
	}
	got, err := f.st.CreateAuthProfile(context.Background(), p)
	if err != nil {
		t.Fatal(err)
	}
	return got
}

func (f *fixture) source(t *testing.T, name string) executor.AuthSource {
	t.Helper()
	s, err := f.p.Source(context.Background(), name, Target{})
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestGrantLogsInOnceForEverybody(t *testing.T) {
	f := newFixture(t)
	f.srv.delay = 50 * time.Millisecond
	f.profile(t, "shop", "ok1")
	var wg sync.WaitGroup
	tokens := make(chan string, 40)
	for i := range 40 {
		// Two "runs" of the same profile share the entry.
		src := f.source(t, "shop")
		_ = i
		wg.Add(1)
		go func() {
			defer wg.Done()
			g, err := src.Grant(context.Background())
			if err != nil {
				t.Error(err)
				return
			}
			tokens <- g.Vars["token"]
		}()
	}
	wg.Wait()
	close(tokens)
	for tok := range tokens {
		if tok != "tok-ok1-1" {
			t.Fatalf("token %q, want tok-ok1-1", tok)
		}
	}
	if n := f.srv.logins.Load(); n != 1 {
		t.Fatalf("logins = %d, want 1", n)
	}
}

func TestGrantCarriesSecretsCookiesAndTemplates(t *testing.T) {
	f := newFixture(t)
	f.profile(t, "shop", "ok1")
	g, err := f.source(t, "shop").Grant(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if g.Vars["gw"] != "Basic gw-secret" || g.Vars["token"] != "tok-ok1-1" || g.Account != "ok1" {
		t.Errorf("grant = %+v", g)
	}
	if got := f.srv.lastHdr.Load(); got != "Basic gw-secret" {
		t.Errorf("secret var not rendered into the login header: %v", got)
	}
	if len(g.Cookies) == 0 || g.Cookies[0].Cookies[0].Name != "sid" {
		t.Errorf("login cookies not recorded: %+v", g.Cookies)
	}
}

func TestInvalidateRotatesAccountAndPacesRelogins(t *testing.T) {
	f := newFixture(t)
	f.profile(t, "shop", "ok1", "ok2", "ok3")
	src := f.source(t, "shop")
	g1, _ := src.Grant(context.Background())
	if g1.Account != "ok1" {
		t.Fatalf("first login as %s", g1.Account)
	}
	wantWait := func(want time.Duration, wantAcc string) *executor.AuthGrant {
		t.Helper()
		before := f.clk.now()
		g, err := src.Grant(context.Background())
		if err != nil || g.Account != wantAcc {
			t.Fatalf("grant %+v, %v; want account %s", g, err, wantAcc)
		}
		if got := f.clk.now().Sub(before); got != want {
			t.Fatalf("relogin waited %v, want %v", got, want)
		}
		return g
	}
	src.Invalidate(g1)
	g2 := wantWait(5*time.Second, "ok2") // next account, 5s
	src.Invalidate(g1)                   // stale: ignored
	if g, _ := src.Grant(context.Background()); g != g2 {
		t.Fatal("a stale invalidate dropped the newer grant")
	}
	src.Invalidate(g2)
	g3 := wantWait(10*time.Second, "ok3")
	src.Invalidate(g3)
	g4 := wantWait(15*time.Second, "ok1") // wraps around
	src.Invalidate(g4)
	g5 := wantWait(20*time.Second, "ok2")
	src.Invalidate(g5)
	g6 := wantWait(20*time.Second, "ok3") // capped
	// A grant that lived a minute starts the count again.
	f.clk.add(ReloginReset)
	src.Invalidate(g6)
	wantWait(5*time.Second, "ok1")
	if n := f.srv.logins.Load(); n != 7 {
		t.Errorf("logins = %d, want 7 (one per relogin)", n)
	}
}

func TestPermanentFailureMovesToNextAccount(t *testing.T) {
	for _, first := range []string{"rate1", "captcha1"} {
		t.Run(first, func(t *testing.T) {
			f := newFixture(t)
			prof := f.profile(t, "shop", first, "ok2")
			g, err := f.source(t, "shop").Grant(context.Background())
			if err != nil || g.Account != "ok2" {
				t.Fatalf("grant %+v, %v; want account ok2", g, err)
			}
			if n := f.srv.count(first); n != 1 {
				t.Errorf("%s tried %d times; a permanent failure must not be retried", first, n)
			}
			// The burned account is skipped on the next login.
			if _, err := f.p.TryLogin(context.Background(), prof, Target{}); err != nil {
				t.Fatal(err)
			}
			if n := f.srv.count(first); n != 1 {
				t.Errorf("burned account %s retried within BurnFor", first)
			}
		})
	}
}

func TestAllAccountsBurnedIsExhaustedWithoutTraffic(t *testing.T) {
	f := newFixture(t)
	f.profile(t, "shop", "rate1", "captcha2")
	src := f.source(t, "shop")
	_, err := src.Grant(context.Background())
	if !errors.Is(err, executor.ErrAuthExhausted) {
		t.Fatalf("err = %v, want ErrAuthExhausted", err)
	}
	before := f.srv.logins.Load()
	if _, err := src.Grant(context.Background()); !errors.Is(err, executor.ErrAuthExhausted) {
		t.Fatalf("second err = %v", err)
	}
	if f.srv.logins.Load() != before {
		t.Error("exhausted profile sent another login")
	}
	if strings.Contains(err.Error(), "pw-rate1") {
		t.Errorf("password leaked into the error: %v", err)
	}
	// After BurnFor the accounts are tried again.
	f.clk.add(BurnFor + time.Second)
	_, _ = src.Grant(context.Background())
	if f.srv.logins.Load() == before {
		t.Error("accounts not retried after BurnFor")
	}
}

func TestTransientFailureRetriesThenBacksOff(t *testing.T) {
	f := newFixture(t)
	f.profile(t, "shop", "flaky1", "ok2")
	src := f.source(t, "shop")
	_, err := src.Grant(context.Background())
	if err == nil || errors.Is(err, executor.ErrAuthExhausted) {
		t.Fatalf("err = %v, want a transient failure", err)
	}
	if n := f.srv.count("flaky1"); n != 3 {
		t.Errorf("flaky1 tried %d times, want 1 + 2 retries", n)
	}
	if n := f.srv.count("ok2"); n != 0 {
		t.Errorf("a transient failure moved on to the next account (%d)", n)
	}
	// The next Grant waits for the backoff first (fake sleep advances the clock).
	sleeps := f.sleeps.Load()
	_, _ = src.Grant(context.Background())
	if f.sleeps.Load() == sleeps {
		t.Error("no backoff wait before the next attempt")
	}
	st := f.p.Status(f.mustID(t, "shop"), "")
	if st.LastError == "" || st.Cached {
		t.Errorf("status = %+v", st)
	}
}

func (f *fixture) mustID(t *testing.T, name string) string {
	p, err := f.st.GetAuthProfileByName(context.Background(), name)
	if err != nil {
		t.Fatal(err)
	}
	return p.ID
}

func TestTTLExpiresGrant(t *testing.T) {
	f := newFixture(t)
	prof := f.profile(t, "shop", "ok1")
	prof.TTLSeconds = 60
	prof, _ = f.st.UpdateAuthProfile(context.Background(), prof)
	src := f.source(t, "shop")
	g1, _ := src.Grant(context.Background())
	f.clk.add(30 * time.Second)
	if g, _ := src.Grant(context.Background()); g != g1 {
		t.Fatal("grant renewed before TTL")
	}
	st := f.p.Status(prof.ID, "")
	if !st.Cached || st.ExpiresAt == nil || st.Account != "ok1" || st.Logins != 1 {
		t.Errorf("status = %+v", st)
	}
	f.clk.add(31 * time.Second)
	if g, _ := src.Grant(context.Background()); g == g1 {
		t.Fatal("grant not renewed after TTL")
	}
}

func TestProfileChangeDropsCache(t *testing.T) {
	f := newFixture(t)
	prof := f.profile(t, "shop", "ok1")
	_, _ = f.source(t, "shop").Grant(context.Background())
	prof.Description = "changed"
	time.Sleep(2 * time.Millisecond) // UpdatedAt must move
	if _, err := f.st.UpdateAuthProfile(context.Background(), prof); err != nil {
		t.Fatal(err)
	}
	g, _ := f.source(t, "shop").Grant(context.Background())
	if g.Vars["token"] != "tok-ok1-2" {
		t.Fatalf("updated profile reused the old login: %v", g.Vars["token"])
	}
}

func TestSourceErrors(t *testing.T) {
	f := newFixture(t)
	if _, err := f.p.Source(context.Background(), "nope", Target{}); !errors.Is(err, ErrNotFound) {
		t.Errorf("unknown profile: %v", err)
	}
	f.profile(t, "shop", "ok1")
	f.p.opts.Allow = func(string) error { return errors.New("not allowed") }
	if _, err := f.p.Source(context.Background(), "shop", Target{}); err == nil || !strings.Contains(err.Error(), "not allowed") {
		t.Errorf("allowlist not applied: %v", err)
	}
}

func TestGrantHonoursCancel(t *testing.T) {
	f := newFixture(t)
	f.srv.delay = 300 * time.Millisecond
	f.profile(t, "shop", "ok1")
	src := f.source(t, "shop")
	go func() { _, _ = src.Grant(context.Background()) }()
	time.Sleep(50 * time.Millisecond)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	if _, err := src.Grant(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("waiting Grant err = %v", err)
	}
}

func TestValidate(t *testing.T) {
	ok := model.AuthProfile{Name: "a", Login: model.AuthProfileLogin{URL: "https://x/login"},
		Accounts: []model.AuthAccount{{Username: "u"}}}
	if err := Validate(ok); err != nil {
		t.Fatalf("valid profile: %v", err)
	}
	bad := model.AuthProfile{Login: model.AuthProfileLogin{URL: "/login", Method: "DELETE",
		Extract: []model.AuthExtract{{Var: "t", From: "xml", Expr: "x"}}},
		Accounts: []model.AuthAccount{{Username: "u"}, {Username: "u"}}, SecretVars: map[string]string{"password": "x"},
		Failure: model.AuthFailurePolicy{Retries: 99}, TTLSeconds: -1}
	err := Validate(bad)
	for _, want := range []string{"name:", "login.url:", "login.method:", "login.extract[0].from:", "duplicate", "secret_vars:", "failure.retries:", "ttl_seconds:"} {
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("missing %q in %v", want, err)
		}
	}
}

func TestVars(t *testing.T) {
	p := model.AuthProfile{Login: model.AuthProfileLogin{Extract: []model.AuthExtract{{Var: "token"}, {Var: "sid"}}},
		SecretVars: map[string]string{"basic_auth": "x", "token": "dup"}}
	if got := strings.Join(Vars(p), ","); got != "basic_auth,sid,token" {
		t.Errorf("Vars = %s", got)
	}
}

// --- environments -----------------------------------------------------------

// envFixture has a stage login server (the base) and a dev one. The profile
// "shop" is written for stage: top-level login URL and account "ok1";
// variants: "dev" (account "ok2", own secret gw "Basic dev-gw") and "own"
// (explicit URL of the stage server, to test the address check).
type envFixture struct {
	*fixture
	dev *loginServer
}

func (f *envFixture) stageTarget() Target {
	return Target{Name: "stage", Base: true, Values: map[string]string{"api": f.srv.URL}}
}

func (f *envFixture) devTarget() Target {
	return Target{Name: "dev", Values: map[string]string{"api": f.dev.URL},
		Hosts: []model.HostMapping{{From: f.srv.URL, To: f.dev.URL}}, URLs: []string{f.dev.URL}}
}

func newEnvFixture(t *testing.T) *envFixture {
	t.Helper()
	f := &envFixture{fixture: newFixture(t), dev: newLoginServer(t)}
	prof := f.profile(t, "shop", "ok1")
	prof.Environments = map[string]model.AuthProfileEnv{
		"dev": {Accounts: []model.AuthAccount{{Username: "ok2", Password: "pw-ok2"}}, SecretVars: map[string]string{"gw": "Basic dev-gw"}},
		"own": {URL: f.srv.URL + "/login", Accounts: []model.AuthAccount{{Username: "ok3", Password: "pw-ok3"}}},
	}
	if _, err := f.st.UpdateAuthProfile(context.Background(), prof); err != nil {
		t.Fatal(err)
	}
	return f
}

func (f *envFixture) grant(t *testing.T, name string, env Target) (*executor.AuthGrant, error) {
	t.Helper()
	src, err := f.p.Source(context.Background(), name, env)
	if err != nil {
		return nil, err
	}
	return src.Grant(context.Background())
}

func TestEnvironmentBaseAndVariantLogin(t *testing.T) {
	f := newEnvFixture(t)
	g, err := f.grant(t, "shop", f.stageTarget())
	if err != nil || g.Account != "ok1" || g.Vars["gw"] != "Basic gw-secret" {
		t.Fatalf("base grant = %+v, %v", g, err)
	}
	// The variant: its own account and secret, the base URL mapped to dev.
	g, err = f.grant(t, "shop", f.devTarget())
	if err != nil || g.Account != "ok2" || g.Vars["gw"] != "Basic dev-gw" {
		t.Fatalf("dev grant = %+v, %v", g, err)
	}
	if f.dev.count("ok2") != 1 || f.dev.count("ok1") != 0 || f.srv.count("ok2") != 0 {
		t.Errorf("logins: dev ok2=%d ok1=%d, stage ok2=%d", f.dev.count("ok2"), f.dev.count("ok1"), f.srv.count("ok2"))
	}
	if h, _ := f.dev.lastHdr.Load().(string); h != "Basic dev-gw" {
		t.Errorf("dev login sent X-Gw %q, want the dev secret", h)
	}
	// No environment (a server without environments): the top level.
	if g, err = f.grant(t, "shop", Target{}); err != nil || g.Account != "ok1" {
		t.Fatalf("zero target grant = %+v, %v", g, err)
	}
}

func TestEnvironmentWithoutVariantIsRefused(t *testing.T) {
	f := newEnvFixture(t)
	qa := Target{Name: "qa", Values: map[string]string{"api": f.dev.URL}, URLs: []string{f.dev.URL}}
	_, err := f.grant(t, "shop", qa)
	want := `auth profile "shop" has no accounts for environment "qa" (Settings › Auth profiles)`
	if err == nil || err.Error() != want {
		t.Fatalf("err = %v, want %q", err, want)
	}
	if f.srv.logins.Load()+f.dev.logins.Load() != 0 {
		t.Error("a login was sent for an environment without a variant")
	}
	prof, _ := f.st.GetAuthProfileByName(context.Background(), "shop")
	if _, err := f.p.TryLogin(context.Background(), prof, qa); err == nil || err.Error() != want {
		t.Fatalf("TryLogin err = %v", err)
	}
}

func TestEnvironmentURLReference(t *testing.T) {
	f := newEnvFixture(t)
	prof, _ := f.st.GetAuthProfileByName(context.Background(), "shop")
	prof.Login.URL = "{{env.api}}/login"
	if _, err := f.st.UpdateAuthProfile(context.Background(), prof); err != nil {
		t.Fatal(err)
	}
	if g, err := f.grant(t, "shop", f.stageTarget()); err != nil || g.Account != "ok1" || f.srv.count("ok1") != 1 {
		t.Fatalf("stage grant = %+v, %v", g, err)
	}
	// In dev the reference resolves to the dev address (no host mapping).
	dev := f.devTarget()
	dev.Hosts = nil
	if g, err := f.grant(t, "shop", dev); err != nil || g.Account != "ok2" || f.dev.count("ok2") != 1 {
		t.Fatalf("dev grant = %+v, %v", g, err)
	}
	// A reference without a value is an error naming key and environment.
	noVal := dev
	noVal.Values = map[string]string{}
	want := `auth profile "shop": login URL: {{env.api}} has no value in environment "dev"`
	if _, err := f.grant(t, "shop", noVal); err == nil || err.Error() != want {
		t.Fatalf("err = %v, want %q", err, want)
	}
	// A variant URL may use a reference too.
	prof, _ = f.st.GetAuthProfileByName(context.Background(), "shop")
	v := prof.Environments["dev"]
	v.URL = "{{env.api}}/login"
	prof.Environments["dev"] = v
	if _, err := f.st.UpdateAuthProfile(context.Background(), prof); err != nil {
		t.Fatal(err)
	}
	if _, err := f.grant(t, "shop", dev); err != nil || f.dev.count("ok2") != 2 {
		t.Fatalf("variant URL reference: %v (ok2 logins %d)", err, f.dev.count("ok2"))
	}
}

func TestEnvironmentURLMustBeAnAddressOfTheEnvironment(t *testing.T) {
	f := newEnvFixture(t)
	// The variant names the stage server explicitly and the table has no
	// mapping for it: not an address of the environment.
	own := Target{Name: "own", URLs: []string{f.dev.URL}}
	_, err := f.grant(t, "shop", own)
	want := fmt.Sprintf(`auth profile "shop": login URL %s/login is not an address of environment "own" (Settings › Environments)`, f.srv.URL)
	if err == nil || err.Error() != want {
		t.Fatalf("err = %v, want %q", err, want)
	}
	// Without a host mapping the unmapped base address is refused too.
	dev := f.devTarget()
	dev.Hosts = nil
	if _, err := f.grant(t, "shop", dev); err == nil || !strings.Contains(err.Error(), "is not an address of environment \"dev\"") {
		t.Fatalf("unmapped: %v", err)
	}
	// With the mapping the explicit base address is translated, like in tests.
	own.Hosts = f.devTarget().Hosts
	if g, err := f.grant(t, "shop", own); err != nil || g.Account != "ok3" || f.dev.count("ok3") != 1 {
		t.Fatalf("mapped: %+v, %v", g, err)
	}
	if f.srv.logins.Load() != 0 {
		t.Error("the stage login endpoint was called for another environment")
	}
}

func TestEnvironmentUseTopForTheEnvironmentsOwnProfile(t *testing.T) {
	f := newEnvFixture(t)
	// "ownprof" is the dev profile of the environment table: top-level
	// settings point at the dev server and have no variants.
	dp := f.profile(t, "ownprof", "ok4")
	dp.Login.URL = f.dev.URL + "/login"
	if _, err := f.st.UpdateAuthProfile(context.Background(), dp); err != nil {
		t.Fatal(err)
	}
	dev := f.devTarget()
	if _, err := f.grant(t, "ownprof", dev); err == nil || !strings.Contains(err.Error(), `has no accounts for environment "dev"`) {
		t.Fatalf("without UseTop: %v", err)
	}
	dev.UseTop = true
	g, err := f.grant(t, "ownprof", dev)
	if err != nil || g.Account != "ok4" || f.dev.count("ok4") != 1 {
		t.Fatalf("UseTop grant = %+v, %v", g, err)
	}
}

func TestTargetFor(t *testing.T) {
	cfg := model.EnvironmentConfig{Variables: []model.EnvVar{{Key: "api", Type: model.EnvVarURL}, {Key: "m", Type: model.EnvVarProfile}, {Key: "t", Type: model.EnvVarText}}}
	env := model.Environment{Name: "dev", Values: map[string]string{"api": "https://api.dev", "m": "p", "t": "x"},
		Hosts: []model.HostMapping{{From: "https://api.stage", To: "https://api.dev"}}}
	got := TargetFor(cfg, env, true)
	if got.Name != "dev" || got.Base || !got.UseTop || len(got.URLs) != 1 || got.URLs[0] != "https://api.dev" || len(got.Hosts) != 1 || got.Values["t"] != "x" {
		t.Fatalf("target = %+v", got)
	}
}

// A grant of one environment is never served to another, forgetting is per
// environment and the status is reported per environment.
func TestEnvironmentCacheIsolation(t *testing.T) {
	f := newEnvFixture(t)
	id := f.mustID(t, "shop")
	stage, dev := f.stageTarget(), f.devTarget()
	gs, err := f.grant(t, "shop", stage)
	if err != nil {
		t.Fatal(err)
	}
	gd, err := f.grant(t, "shop", dev)
	if err != nil {
		t.Fatal(err)
	}
	if gs == gd || gs.Account == gd.Account || gs.Vars["token"] == gd.Vars["token"] {
		t.Fatalf("stage and dev share a grant: %+v / %+v", gs, gd)
	}
	// The dev token comes from the dev server, the stage one from stage.
	if !strings.HasPrefix(gd.Vars["token"], "tok-ok2-") || !strings.HasPrefix(gs.Vars["token"], "tok-ok1-") {
		t.Errorf("tokens: stage %q, dev %q", gs.Vars["token"], gd.Vars["token"])
	}
	// Later callers get their own environment's cached grant, no new login.
	if g, _ := f.grant(t, "shop", stage); g != gs {
		t.Error("stage grant not reused")
	}
	if g, _ := f.grant(t, "shop", dev); g != gd {
		t.Error("dev grant not reused")
	}
	if f.srv.logins.Load() != 1 || f.dev.logins.Load() != 1 {
		t.Errorf("logins: stage %d, dev %d, want 1 each", f.srv.logins.Load(), f.dev.logins.Load())
	}

	if st := f.p.Status(id, ""); !st.Cached || st.Account != "ok1" {
		t.Errorf("base status = %+v", st)
	}
	if st := f.p.Status(id, "dev"); !st.Cached || st.Account != "ok2" {
		t.Errorf("dev status = %+v", st)
	}
	if all := f.p.EnvStatuses(id); len(all) != 1 || !all["dev"].Cached {
		t.Errorf("EnvStatuses = %+v, want only dev", all)
	}

	// Forgetting dev keeps stage.
	f.p.Forget(id, "dev")
	if st := f.p.Status(id, "dev"); st.Cached {
		t.Error("Forget(dev) kept the dev login")
	}
	if st := f.p.Status(id, ""); !st.Cached {
		t.Error("Forget(dev) dropped the stage login")
	}
	if _, err := f.grant(t, "shop", dev); err != nil || f.dev.logins.Load() != 2 || f.srv.logins.Load() != 1 {
		t.Fatalf("relogin: %v (dev %d, stage %d)", err, f.dev.logins.Load(), f.srv.logins.Load())
	}
	// Forgetting the base keeps dev.
	f.p.Forget(id, "")
	if f.p.Status(id, "").Cached || !f.p.Status(id, "dev").Cached {
		t.Error("Forget(\"\") must only drop the base login")
	}
	// ForgetAll drops every environment; Drop removes the entries.
	_, _ = f.grant(t, "shop", stage)
	f.p.ForgetAll(id)
	if f.p.Status(id, "").Cached || f.p.Status(id, "dev").Cached {
		t.Error("ForgetAll kept a login")
	}
	f.p.Drop(id)
	if len(f.p.EnvStatuses(id)) != 0 || f.p.Status(id, "dev").Logins != 0 {
		t.Error("Drop kept entries")
	}
}

// A failure in one environment is reported for it only.
func TestEnvironmentErrorsAreSeparate(t *testing.T) {
	f := newEnvFixture(t)
	id := f.mustID(t, "shop")
	prof, _ := f.st.GetAuthProfileByName(context.Background(), "shop")
	prof.Environments["dev"] = model.AuthProfileEnv{Accounts: []model.AuthAccount{{Username: "ok2", Password: "wrong"}}}
	if _, err := f.st.UpdateAuthProfile(context.Background(), prof); err != nil {
		t.Fatal(err)
	}
	if _, err := f.grant(t, "shop", f.devTarget()); err == nil {
		t.Fatal("dev login with a wrong password succeeded")
	}
	if g, err := f.grant(t, "shop", f.stageTarget()); err != nil || g.Account != "ok1" {
		t.Fatalf("stage was affected by the dev failure: %v", err)
	}
	if st := f.p.Status(id, "dev"); st.LastError == "" {
		t.Error("dev error not recorded")
	}
	if st := f.p.Status(id, ""); st.LastError != "" {
		t.Errorf("stage status carries the dev error: %q", st.LastError)
	}
}

func TestEnvironmentAllowlistChecksTheResolvedURL(t *testing.T) {
	f := newEnvFixture(t)
	f.p.opts.Allow = func(u string) error {
		if strings.HasPrefix(u, f.dev.URL) {
			return errors.New("dev not allowed")
		}
		return nil
	}
	if _, err := f.grant(t, "shop", f.stageTarget()); err != nil {
		t.Fatalf("stage: %v", err)
	}
	if _, err := f.grant(t, "shop", f.devTarget()); err == nil || !strings.Contains(err.Error(), "dev not allowed") {
		t.Fatalf("dev: %v", err)
	}
}

func TestValidateEnvironments(t *testing.T) {
	acc := []model.AuthAccount{{Username: "u"}}
	ok := model.AuthProfile{Name: "a", Login: model.AuthProfileLogin{URL: "{{env.api}}/auth/login"}, Accounts: acc,
		Environments: map[string]model.AuthProfileEnv{
			"dev": {URL: "https://api.dev/login", Accounts: acc},
			"qa":  {Accounts: acc, SecretVars: map[string]string{"gw": "x"}},
		}}
	if err := Validate(ok); err != nil {
		t.Fatalf("valid profile: %v", err)
	}
	bad := ok
	bad.Environments = map[string]model.AuthProfileEnv{
		"Dev Env": {Accounts: acc},
		"dev":     {URL: "/login", Accounts: []model.AuthAccount{{Username: "a"}, {Username: "a"}}, SecretVars: map[string]string{"password": "x"}},
		"qa":      {},
	}
	err := Validate(bad)
	for _, want := range []string{`environments: invalid environment name "Dev Env"`, "environments.dev.url:", `environments.dev.accounts[1].username: duplicate`,
		"environments.dev.secret_vars: invalid name", "environments.qa.accounts: at least one account is required"} {
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("missing %q in %v", want, err)
		}
	}
	if err := Validate(model.AuthProfile{Name: "a", Login: model.AuthProfileLogin{URL: "api/login"}, Accounts: acc}); err == nil || !strings.Contains(err.Error(), "login.url:") {
		t.Errorf("relative login URL accepted: %v", err)
	}
	if got := strings.Join(Vars(model.AuthProfile{SecretVars: map[string]string{"a": ""}, Environments: map[string]model.AuthProfileEnv{"dev": {SecretVars: map[string]string{"b": ""}}}}), ","); got != "a,b" {
		t.Errorf("Vars = %q", got)
	}
}

// A failed login names what the server answered (Example answers 200 with
// a statusCode / exception list), and a profile's SkipSeconds shortens the
// skip after a permanent failure.
func TestLoginErrorShowsResponseAndSkipSeconds(t *testing.T) {
	f := newFixture(t)
	prof := f.profile(t, "shop", "captcha1")
	prof.Failure.SkipSeconds = 120
	if _, err := f.st.UpdateAuthProfile(context.Background(), prof); err != nil {
		t.Fatal(err)
	}
	src := f.source(t, "shop")
	_, err := src.Grant(context.Background())
	if err == nil || !strings.Contains(err.Error(), "statusCode 429") || !strings.Contains(err.Error(), "HTTP 200") {
		t.Fatalf("err = %v; want the response summary (HTTP 200, statusCode 429)", err)
	}
	before := f.srv.logins.Load()
	f.clk.add(119 * time.Second)
	_, _ = src.Grant(context.Background())
	if f.srv.logins.Load() != before {
		t.Fatal("account retried before SkipSeconds")
	}
	f.clk.add(2 * time.Second)
	_, _ = src.Grant(context.Background())
	if f.srv.logins.Load() == before {
		t.Fatal("account not retried after SkipSeconds")
	}
}

func TestRespSummary(t *testing.T) {
	cases := []struct{ body, want string }{
		{`{"statusCode":429,"exceptionInfo":null,"data":null}`, "HTTP 200, statusCode 429"},
		{`{"statusCode":400,"exceptionInfoList":[{"code":"300","message":"Hesabın bloke edilmiştir."}]}`,
			"HTTP 200, statusCode 400, code 300, message Hesabın bloke edilmiştir."},
		{`not json, "token":"abc123secret"`, `HTTP 200, not json, "token":"***"`},
	}
	for _, c := range cases {
		got := respSummary(&httpx.Trace{Sent: true, Status: 200, Body: []byte(c.body)})
		if got != c.want {
			t.Errorf("respSummary(%s) = %q, want %q", c.body, got, c.want)
		}
	}
	if respSummary(nil) != "" || respSummary(&httpx.Trace{}) != "" {
		t.Error("no response must give no summary")
	}
}
