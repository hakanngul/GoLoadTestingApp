package runner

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

	"github.com/hakanngul/GoLoadTestingApp/internal/authprofile"
	"github.com/hakanngul/GoLoadTestingApp/internal/environ"
	"github.com/hakanngul/GoLoadTestingApp/internal/model"
	"github.com/hakanngul/GoLoadTestingApp/internal/protocol/executor"
	"github.com/hakanngul/GoLoadTestingApp/internal/store"
)

// fakeProfiles serves one profile "shop" whose logins are counted.
type fakeProfiles struct {
	mu     sync.Mutex
	cur    *executor.AuthGrant
	logins atomic.Int64
	fail   error // returned by Grant when set
	// targets lists the environment of every Source call.
	targets []authprofile.Target
}

func (f *fakeProfiles) Source(_ context.Context, name string, env authprofile.Target) (executor.AuthSource, error) {
	f.targets = append(f.targets, env)
	if name != "shop" {
		return nil, fmt.Errorf("%w: %q", ErrProfileNotFound, name)
	}
	return f, nil
}

func (f *fakeProfiles) Grant(context.Context) (*executor.AuthGrant, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.fail != nil {
		return nil, f.fail
	}
	if f.cur == nil {
		n := f.logins.Add(1)
		f.cur = &executor.AuthGrant{Vars: map[string]string{"token": fmt.Sprint("t", n)}, Version: n, Account: "acc"}
	}
	return f.cur, nil
}

func (f *fakeProfiles) Invalidate(g *executor.AuthGrant) {
	f.mu.Lock()
	if f.cur == g {
		f.cur = nil
	}
	f.mu.Unlock()
}

func (f *fakeProfiles) setFail(err error) {
	f.mu.Lock()
	f.fail, f.cur = err, nil
	f.mu.Unlock()
}

func profileTarget(t *testing.T, want *atomic.Value) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("token") != want.Load().(string) {
			http.Error(w, "no", http.StatusUnauthorized)
			return
		}
		w.Write([]byte("ok"))
	}))
	t.Cleanup(srv.Close)
	return srv
}

func profileScenario(base, duration, profile string) string {
	return fmt.Sprintf(`name: p
target: {base_url: %s, timeout: 2s}
load: {model: open, stages: [{duration: 100ms, target: 20}, {duration: %s, target: 20}]}
auth: {profile: %s}
steps:
  - name: data
    path: /data
    headers: {token: "{{token}}"}
    assert: [{type: status, value: "200"}]
`, base, duration, profile)
}

func TestProfileRunsShareOneLogin(t *testing.T) {
	want := &atomic.Value{}
	want.Store("t1")
	srv := profileTarget(t, want)
	st := newFakeStore()
	fp := &fakeProfiles{}
	m := newManager(t, st, func(o *Options) { o.AuthProfiles = fp })
	for range 2 {
		run, err := m.Start(context.Background(), testFor(profileScenario(srv.URL, "300ms", "shop")), model.StartRunRequest{})
		if err != nil {
			t.Fatal(err)
		}
		if got := waitFinished(t, st, run.ID, 10*time.Second); got.Status != model.RunPassed {
			t.Fatalf("run %s: %s (%s)", run.ID, got.Status, got.Error)
		}
	}
	if n := fp.logins.Load(); n != 1 {
		t.Errorf("logins = %d over two runs, want 1", n)
	}
}

func TestProfileStartErrors(t *testing.T) {
	st := newFakeStore()
	fp := &fakeProfiles{}
	m := newManager(t, st, func(o *Options) { o.AuthProfiles = fp })
	var ve *ValidationError

	_, err := m.Start(context.Background(), testFor(profileScenario("http://127.0.0.1:1", "1s", "nope")), model.StartRunRequest{})
	if !errors.As(err, &ve) || !strings.Contains(ve.Error(), `unknown auth profile "nope"`) {
		t.Errorf("unknown profile: %v", err)
	}
	fp.setFail(fmt.Errorf("shop: %w", executor.ErrAuthExhausted))
	_, err = m.Start(context.Background(), testFor(profileScenario("http://127.0.0.1:1", "1s", "shop")), model.StartRunRequest{})
	if !errors.As(err, &ve) || !strings.Contains(ve.Error(), "could not log in") {
		t.Errorf("login failure: %v", err)
	}
	if runs, _ := st.ListRuns(context.Background(), store.RunFilter{}); len(runs) != 0 {
		t.Errorf("a run was created although the login failed: %d", len(runs))
	}

	none := newManager(t, newFakeStore(), nil)
	_, err = none.Start(context.Background(), testFor(profileScenario("http://127.0.0.1:1", "1s", "shop")), model.StartRunRequest{})
	if !errors.As(err, &ve) || !strings.Contains(ve.Error(), "not available") {
		t.Errorf("no provider: %v", err)
	}
}

// When the token is revoked and the profile cannot log in any more, the
// run ends with status error and the profile's message, instead of
// running on with failed requests.
func TestProfileExhaustedMidRunEndsRun(t *testing.T) {
	want := &atomic.Value{}
	want.Store("t1")
	srv := profileTarget(t, want)
	st := newFakeStore()
	fp := &fakeProfiles{}
	m := newManager(t, st, func(o *Options) { o.AuthProfiles = fp })
	run, err := m.Start(context.Background(), testFor(profileScenario(srv.URL, "20s", "shop")), model.StartRunRequest{})
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(300 * time.Millisecond)
	fp.setFail(fmt.Errorf("shop: %w (acc: captcha)", executor.ErrAuthExhausted))
	want.Store("revoked")
	start := time.Now()
	got := waitFinished(t, st, run.ID, 10*time.Second)
	if got.Status != model.RunError || !strings.Contains(got.Error, "captcha") {
		t.Fatalf("run = %s (%q), want error with the profile message", got.Status, got.Error)
	}
	if time.Since(start) > 8*time.Second {
		t.Errorf("run did not end promptly")
	}
}

// envLogin is a login + target server of one environment: POST /login
// answers a token naming the environment and the user, GET /data accepts
// only tokens of this environment.
type envLogin struct {
	*httptest.Server
	logins  atomic.Int64
	users   sync.Map // user -> bool
	badData atomic.Int64
}

func newEnvLogin(t *testing.T, env string) *envLogin {
	t.Helper()
	s := &envLogin{}
	s.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/login":
			var in struct{ U string }
			_ = json.NewDecoder(r.Body).Decode(&in)
			s.logins.Add(1)
			s.users.Store(in.U, true)
			fmt.Fprintf(w, `{"token":"tok-%s-%s"}`, env, in.U)
		case "/data":
			if !strings.HasPrefix(r.Header.Get("token"), "tok-"+env+"-") {
				s.badData.Add(1)
				http.Error(w, "wrong environment", http.StatusForbidden)
				return
			}
			w.Write([]byte("ok"))
		}
	}))
	t.Cleanup(s.Close)
	return s
}

func (s *envLogin) hasUser(u string) bool { _, ok := s.users.Load(u); return ok }

// envProfileFixture wires a real auth profile provider and an environment
// table: stage (base), dev and qa; profile "shop" has top-level (stage)
// accounts and a variant for dev only. The table maps the profile
// variable "member": stage "shop-stage" -> dev "shop-dev" (own login URL).
type envProfileFixture struct {
	stage, dev, qa *envLogin
	st             *fakeStore
	m              *Manager
	profiles       *store.Memory
}

func newEnvProfileFixture(t *testing.T) *envProfileFixture {
	t.Helper()
	f := &envProfileFixture{stage: newEnvLogin(t, "stage"), dev: newEnvLogin(t, "dev"), qa: newEnvLogin(t, "qa"),
		st: newFakeStore(), profiles: store.NewMemory()}
	cfg := model.EnvironmentConfig{Version: model.EnvironmentConfigVersion, Default: "stage",
		Variables: []model.EnvVar{{Key: "api", Type: model.EnvVarURL}, {Key: "member", Type: model.EnvVarProfile}},
		Environments: []model.Environment{
			{Name: "stage", Enabled: true, Base: true, Values: map[string]string{"api": f.stage.URL, "member": "shop-stage"}},
			{Name: "dev", Enabled: true, Values: map[string]string{"api": f.dev.URL, "member": "shop-dev"}},
			{Name: "qa", Enabled: true, Values: map[string]string{"api": f.qa.URL}},
		}}
	if d := environ.Validate(&cfg); len(d) > 0 {
		t.Fatal(d)
	}
	cfg = environ.Derive(cfg)
	login := func(url string) model.AuthProfileLogin {
		return model.AuthProfileLogin{URL: url + "/login", Headers: map[string]string{"Content-Type": "application/json"},
			Body: `{"u":"{{username}}"}`, Extract: []model.AuthExtract{{Var: "token", From: "json", Expr: "token"}}}
	}
	acc := func(u string) []model.AuthAccount { return []model.AuthAccount{{Username: u, Password: "pw"}} }
	ctx := context.Background()
	for _, p := range []model.AuthProfile{
		{Name: "shop", Login: login(f.stage.URL), Accounts: acc("stage-user"),
			Environments: map[string]model.AuthProfileEnv{"dev": {Accounts: acc("dev-user")}}},
		{Name: "shop-stage", Login: login(f.stage.URL), Accounts: acc("stage-member")},
		{Name: "shop-dev", Login: login(f.dev.URL), Accounts: acc("dev-member")},
	} {
		if _, err := f.profiles.CreateAuthProfile(ctx, p); err != nil {
			t.Fatal(err)
		}
	}
	prov := authprofile.New(authprofile.Options{Store: f.profiles})
	f.m = newManager(t, f.st, func(o *Options) {
		o.AuthProfiles = prov
		o.Environments = func(context.Context) (model.EnvironmentConfig, error) { return cfg, nil }
	})
	return f
}

func (f *envProfileFixture) run(t *testing.T, base, profile, env string) (model.Run, error) {
	t.Helper()
	run, err := f.m.Start(context.Background(), testFor(profileScenario(base, "200ms", profile)), model.StartRunRequest{Environment: env})
	if err != nil {
		return model.Run{}, err
	}
	return waitFinished(t, f.st, run.ID, 10*time.Second), nil
}

// A stage test with a profile the table does not map logs in with the
// profile's dev variant (dev account, dev login URL); the stage login is
// never used; qa has no variant and is refused.
func TestProfileVariantInEnvironment(t *testing.T) {
	f := newEnvProfileFixture(t)
	got, err := f.run(t, f.stage.URL, "shop", "dev")
	if err != nil || got.Status != model.RunPassed {
		t.Fatalf("dev run: %v / %+v", err, got)
	}
	if !f.dev.hasUser("dev-user") || f.stage.logins.Load() != 0 || f.dev.badData.Load() != 0 {
		t.Fatalf("dev logins as dev-user %v, stage logins %d, bad data %d", f.dev.hasUser("dev-user"), f.stage.logins.Load(), f.dev.badData.Load())
	}
	// The base run logs in separately with the stage account.
	if got, err = f.run(t, f.stage.URL, "shop", "stage"); err != nil || got.Status != model.RunPassed {
		t.Fatalf("stage run: %v / %+v", err, got)
	}
	if !f.stage.hasUser("stage-user") || f.stage.hasUser("dev-user") {
		t.Fatalf("stage users: stage-user %v dev-user %v", f.stage.hasUser("stage-user"), f.stage.hasUser("dev-user"))
	}
	_, err = f.run(t, f.stage.URL, "shop", "qa")
	var ve *ValidationError
	if !errors.As(err, &ve) || !strings.Contains(err.Error(), `auth.profile: auth profile "shop" has no accounts for environment "qa"`) {
		t.Fatalf("qa: %v", err)
	}
}

// A profile the table renames to the environment's own profile uses that
// profile's top-level login (no variant needed); naming the own profile
// directly does the same.
func TestProfileRenamedByTableUsesTop(t *testing.T) {
	f := newEnvProfileFixture(t)
	for _, name := range []string{"shop-stage", "shop-dev"} {
		got, err := f.run(t, f.stage.URL, name, "dev")
		if err != nil || got.Status != model.RunPassed {
			t.Fatalf("%s in dev: %v / %+v", name, err, got)
		}
	}
	if !f.dev.hasUser("dev-member") || f.stage.logins.Load() != 0 {
		t.Fatalf("dev-member %v, stage logins %d", f.dev.hasUser("dev-member"), f.stage.logins.Load())
	}
}

// The test request ("Try") builds the same environment target as a run.
func TestTryInUsesEnvironmentLogin(t *testing.T) {
	f := newEnvProfileFixture(t)
	y := profileScenario(f.stage.URL, "1s", "shop")
	res, err := f.m.TryIn(context.Background(), testFor(y), "dev")
	if err != nil || !res.OK {
		t.Fatalf("TryIn dev: %v / %+v", err, res)
	}
	if !f.dev.hasUser("dev-user") || f.stage.logins.Load() != 0 {
		t.Fatalf("dev-user %v, stage logins %d", f.dev.hasUser("dev-user"), f.stage.logins.Load())
	}
	if _, err := f.m.TryIn(context.Background(), testFor(y), "qa"); err == nil || !strings.Contains(err.Error(), "has no accounts for environment") {
		t.Fatalf("TryIn qa: %v", err)
	}
}

// Without environments the provider gets the zero Target.
func TestProfileSourceTargetWithoutEnvironments(t *testing.T) {
	want := &atomic.Value{}
	want.Store("t1")
	srv := profileTarget(t, want)
	fp := &fakeProfiles{}
	m := newManager(t, newFakeStore(), func(o *Options) { o.AuthProfiles = fp })
	if _, err := m.Try(context.Background(), testFor(profileScenario(srv.URL, "1s", "shop"))); err != nil {
		t.Fatal(err)
	}
	if len(fp.targets) != 1 || len(fp.targets[0].URLs) != 0 || fp.targets[0].Name != "" || fp.targets[0].UseTop {
		t.Fatalf("targets = %+v", fp.targets)
	}
}
