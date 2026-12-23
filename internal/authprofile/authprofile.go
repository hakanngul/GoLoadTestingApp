// Package authprofile logs in with server-side auth profiles
// (model.AuthProfile, docs/auth-profiles.md) and shares the result.
//
// A Provider keeps one cache entry per profile and environment (a profile
// can have a login URL, accounts and secret values of its own for each
// environment, see Target). The first caller that
// needs a login performs it; concurrent callers wait for that login
// (singleflight). The result (an executor.AuthGrant: extracted variables,
// the profile's secret variables and the login's cookies) is reused by
// every run, suite and worker until a step answers 401 (Invalidate) or the
// profile's TTL passes. Changing or deleting a profile drops its entries.
// Environments never see each other's login: the entry of a profile in
// "stage" is not used for "dev".
//
// Failure policy, per login attempt:
//   - Accounts are tried in order. A permanent failure (status in
//     Failure.PermanentStatus or body containing one of
//     Failure.PermanentBody: rate limit, captcha, locked account) skips
//     the account for BurnFor and moves to the next one after
//     Failure.BetweenAccountsMs.
//   - Any other failure is transient: the same account is retried up to
//     Failure.Retries times, waiting 1s, 2s, 4s ... in between.
//   - When every account failed permanently (or is still skipped) Grant
//     returns an error wrapping executor.ErrAuthExhausted without sending
//     anything: the caller ends the run.
//   - After an attempt that failed transiently, the next attempt waits a
//     backoff (1s doubling, at most 30s); callers wait meanwhile instead
//     of hammering the login endpoint.
//   - A 401 (Invalidate) drops the login; the next one starts with the
//     account after the rejected one and waits 5s, 10s, 15s, then 20s for
//     consecutive 401-driven relogins (reset after a login lived 1 min).
package authprofile

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/environ"
	"github.com/hakanngul/GoLoadTestingApp/internal/model"
	"github.com/hakanngul/GoLoadTestingApp/internal/protocol"
	"github.com/hakanngul/GoLoadTestingApp/internal/protocol/executor"
	"github.com/hakanngul/GoLoadTestingApp/internal/protocol/httpx"
	"github.com/hakanngul/GoLoadTestingApp/internal/scenario"
	"github.com/hakanngul/GoLoadTestingApp/internal/store"
)

// Defaults and limits of the failure policy.
const (
	DefaultRetries         = 2
	MaxRetries             = 10
	DefaultBetweenAccounts = time.Second
	// BurnFor is how long an account that failed permanently is skipped.
	BurnFor = 15 * time.Minute
	// LoginTimeout bounds one login request.
	LoginTimeout = 20 * time.Second
	// ReloginStep and ReloginMax pace logins caused by a 401: the n-th
	// relogin in a row waits n * ReloginStep (5s, 10s, 15s, then 20s at
	// most), so an endpoint that always answers 401 cannot cause a login
	// storm. A grant that lived ReloginReset or longer before its 401
	// starts the count again.
	ReloginStep  = 5 * time.Second
	ReloginMax   = 20 * time.Second
	ReloginReset = time.Minute
	backoffBase  = time.Second
	backoffMax   = 30 * time.Second
)

// ErrNotFound is returned for an unknown profile name.
var ErrNotFound = executor.ErrAuthProfileNotFound

// Options configures a Provider.
type Options struct {
	// Store looks profiles up. Required.
	Store store.AuthProfileStore
	// Allow, if set, vets the login URL and its redirect hops (the
	// server's target allowlist).
	Allow func(rawURL string) error
	// HTTP tunes the login requests (tests use a fast transport).
	HTTP httpx.Options
	// Sleep waits d or until ctx is done (false then). Default: a timer.
	Sleep func(ctx context.Context, d time.Duration) bool
	// Now is the clock. Default time.Now.
	Now func() time.Time
}

// Provider logs in with auth profiles and caches the results. It is safe
// for concurrent use.
type Provider struct {
	opts    Options
	version atomic.Int64

	mu      sync.Mutex
	entries map[string]map[string]*entry // by profile ID, then environment key
}

// entry is the cache state of one profile in one environment.
type entry struct {
	// profile is the profile as resolved for the environment (its login
	// URL, accounts and secret values; no variants). UpdatedAt identifies
	// the version.
	profile model.AuthProfile

	grant    *executor.AuthGrant
	inflight chan struct{} // closed when the login in progress ends
	result   error         // error of the last finished login attempt

	burned  map[string]time.Time // username -> skipped until
	failN   int                  // consecutive transient attempt failures
	retryAt time.Time            // no attempt before this
	start   int                  // first account to try (rotates after a 401)
	relogN  int                  // consecutive 401-driven relogins

	logins      atomic.Int64
	lastErr     string
	lastErrAt   time.Time
	grantExpiry time.Time // zero = no TTL
}

// New returns a Provider.
func New(opts Options) *Provider {
	if opts.Sleep == nil {
		opts.Sleep = sleep
	}
	if opts.Now == nil {
		opts.Now = time.Now
	}
	return &Provider{opts: opts, entries: map[string]map[string]*entry{}}
}

// Target is the environment a login is for.
type Target struct {
	// Name of the environment; "" for a server without environments.
	Name string
	// Base marks the base environment (the one tests are written for).
	Base bool
	// Values are the environment's variable values ({{env.KEY}}).
	Values map[string]string
	// Hosts map the base environment's addresses to this environment's.
	Hosts []model.HostMapping
	// URLs are the origins of the environment's url variables.
	URLs []string
	// UseTop is set when the environment table renamed the profile to
	// this environment's own profile: its top-level login settings apply.
	UseTop bool
}

// TargetFor returns the Target of env, taken from cfg (see environ.Derive).
// useTop is environ.Result.UseTopProfile.
func TargetFor(cfg model.EnvironmentConfig, env model.Environment, useTop bool) Target {
	t := Target{Name: env.Name, Base: env.Base, Values: env.Values, Hosts: env.Hosts, UseTop: useTop}
	for _, v := range cfg.Variables {
		if v.Type == model.EnvVarURL && env.Values[v.Key] != "" {
			t.URLs = append(t.URLs, env.Values[v.Key])
		}
	}
	return t
}

// key is the cache key of the environment: "" for the base environment
// and for a server without environments (the same entry).
func (t Target) key() string {
	if t.Base {
		return ""
	}
	return t.Name
}

// resolve returns prof as it applies to t: the login URL (references and
// host mapping applied), accounts and secret values of the environment.
// The result has no variants.
func resolve(prof model.AuthProfile, t Target) (model.AuthProfile, error) {
	out := prof
	out.Environments = nil
	rawURL := prof.Login.URL
	variant := false
	if t.Name != "" && !t.Base && !t.UseTop {
		v, ok := prof.Environments[t.Name]
		if !ok {
			return out, fmt.Errorf("auth profile %q has no accounts for environment %q (Settings › Auth profiles)", prof.Name, t.Name)
		}
		out.Accounts, out.SecretVars = v.Accounts, v.SecretVars
		if u := strings.TrimSpace(v.URL); u != "" {
			rawURL = u
		}
		variant = true
	}
	u, missing := environ.ExpandRefs(rawURL, t.Values)
	if missing != "" {
		return out, fmt.Errorf("auth profile %q: login URL: {{env.%s}} has no value in environment %q", prof.Name, missing, t.Name)
	}
	if variant {
		if u == rawURL { // no {{env}} reference: map the base address
			u = environ.MapOrigins(u, t.Hosts)
		}
		o := environ.Origin(u)
		if o == "" || !slices.ContainsFunc(t.URLs, func(x string) bool { return strings.EqualFold(strings.TrimSuffix(x, "/"), o) }) {
			return out, fmt.Errorf("auth profile %q: login URL %s is not an address of environment %q (Settings › Environments)", prof.Name, u, t.Name)
		}
	}
	out.Login.URL = u
	return out, nil
}

// Source returns the AuthSource of the profile named name in the
// environment env, for one run.
func (p *Provider) Source(ctx context.Context, name string, env Target) (executor.AuthSource, error) {
	prof, err := p.opts.Store.GetAuthProfileByName(ctx, name)
	if errors.Is(err, store.ErrNotFound) {
		return nil, fmt.Errorf("%w: %q", ErrNotFound, name)
	}
	if err != nil {
		return nil, err
	}
	if err := Validate(prof); err != nil {
		return nil, fmt.Errorf("auth profile %q: %w", name, err)
	}
	res, err := resolve(prof, env)
	if err != nil {
		return nil, err
	}
	if p.opts.Allow != nil {
		if err := p.opts.Allow(res.Login.URL); err != nil {
			return nil, fmt.Errorf("auth profile %q: login URL: %w", name, err)
		}
	}
	return &source{p: p, e: p.entryFor(res, env.key())}, nil
}

// Vars lists the variables a profile defines for steps: its extracts and
// the secret variable names of every environment, sorted.
func Vars(prof model.AuthProfile) []string {
	var out []string
	for _, x := range prof.Login.Extract {
		if v := strings.TrimSpace(x.Var); v != "" {
			out = append(out, v)
		}
	}
	for k := range prof.SecretVars {
		out = append(out, k)
	}
	for _, v := range prof.Environments {
		for k := range v.SecretVars {
			out = append(out, k)
		}
	}
	slices.Sort(out)
	return slices.Compact(out)
}

// entryFor returns the cache entry of prof (resolved for an environment)
// in the environment envKey, replacing an entry of an older version of the
// profile or of another login URL.
func (p *Provider) entryFor(prof model.AuthProfile, envKey string) *entry {
	p.mu.Lock()
	defer p.mu.Unlock()
	byEnv := p.entries[prof.ID]
	if byEnv == nil {
		byEnv = map[string]*entry{}
		p.entries[prof.ID] = byEnv
	}
	e := byEnv[envKey]
	if e == nil || !e.profile.UpdatedAt.Equal(prof.UpdatedAt) || e.profile.Login.URL != prof.Login.URL {
		e = &entry{profile: prof, burned: map[string]time.Time{}}
		byEnv[envKey] = e
	}
	return e
}

// Forget drops the cached login of a profile in one environment ("Forget
// token"); env "" is the base environment. The next Grant logs in again.
// Accounts skipped after a permanent failure stay skipped.
func (p *Provider) Forget(id, env string) {
	p.mu.Lock()
	if e := p.entries[id][env]; e != nil {
		e.grant = nil
	}
	p.mu.Unlock()
}

// ForgetAll drops the cached logins of a profile in every environment.
func (p *Provider) ForgetAll(id string) {
	p.mu.Lock()
	for _, e := range p.entries[id] {
		e.grant = nil
	}
	p.mu.Unlock()
}

// Drop removes everything cached for a profile, in every environment
// (after it was changed or deleted). An updated profile gets fresh entries
// by itself (see entryFor).
func (p *Provider) Drop(id string) {
	p.mu.Lock()
	delete(p.entries, id)
	p.mu.Unlock()
}

// Status reports the cache state of a profile in one environment ("" is
// the base environment).
func (p *Provider) Status(id, env string) model.AuthProfileStatus {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.statusLocked(p.entries[id][env])
}

// EnvStatuses reports the cache state of a profile in every environment
// other than the base one that has an entry.
func (p *Provider) EnvStatuses(id string) map[string]model.AuthProfileStatus {
	p.mu.Lock()
	defer p.mu.Unlock()
	out := map[string]model.AuthProfileStatus{}
	for env, e := range p.entries[id] {
		if env != "" {
			out[env] = p.statusLocked(e)
		}
	}
	return out
}

func (p *Provider) statusLocked(e *entry) model.AuthProfileStatus {
	if e == nil {
		return model.AuthProfileStatus{}
	}
	st := model.AuthProfileStatus{Logins: e.logins.Load(), LastError: e.lastErr}
	if !e.lastErrAt.IsZero() {
		t := e.lastErrAt
		st.LastErrorAt = &t
	}
	if g := e.grant; g != nil && p.valid(e) {
		st.Cached, st.Account = true, g.Account
		t := g.Obtained
		st.ObtainedAt = &t
		if !e.grantExpiry.IsZero() {
			x := e.grantExpiry
			st.ExpiresAt = &x
		}
	}
	return st
}

// TryLogin forgets the cached login of prof in env and logs in now (the
// "Try login" button). It returns the account used.
func (p *Provider) TryLogin(ctx context.Context, prof model.AuthProfile, env Target) (string, error) {
	if err := Validate(prof); err != nil {
		return "", err
	}
	res, err := resolve(prof, env)
	if err != nil {
		return "", err
	}
	if p.opts.Allow != nil {
		if err := p.opts.Allow(res.Login.URL); err != nil {
			return "", fmt.Errorf("login URL: %w", err)
		}
	}
	p.Forget(prof.ID, env.key())
	g, err := (&source{p: p, e: p.entryFor(res, env.key())}).Grant(ctx)
	if err != nil {
		return "", err
	}
	return g.Account, nil
}

// valid reports whether e holds a usable grant. p.mu must be held.
func (p *Provider) valid(e *entry) bool {
	return e.grant != nil && (e.grantExpiry.IsZero() || p.opts.Now().Before(e.grantExpiry))
}

// source is the executor.AuthSource of one profile entry.
type source struct {
	p *Provider
	e *entry
}

// Grant implements executor.AuthSource.
func (s *source) Grant(ctx context.Context) (*executor.AuthGrant, error) {
	p, e := s.p, s.e
	for {
		p.mu.Lock()
		if p.valid(e) {
			g := e.grant
			p.mu.Unlock()
			return g, nil
		}
		if c := e.inflight; c != nil {
			p.mu.Unlock()
			select {
			case <-c:
			case <-ctx.Done():
				return nil, ctx.Err()
			}
			p.mu.Lock()
			g, err := e.grant, e.result
			p.mu.Unlock()
			if g != nil {
				return g, nil
			}
			if err != nil && !errors.Is(err, context.Canceled) {
				return nil, err
			}
			continue // the leader was cancelled: try ourselves
		}
		if d := e.retryAt.Sub(p.opts.Now()); d > 0 {
			p.mu.Unlock()
			if !p.opts.Sleep(ctx, d) {
				return nil, ctx.Err()
			}
			continue
		}
		c := make(chan struct{})
		e.inflight = c
		p.mu.Unlock()

		g, err := p.attempt(ctx, e)

		p.mu.Lock()
		e.inflight = nil
		e.result = err
		switch {
		case err == nil:
			e.grant, e.failN, e.retryAt = g, 0, time.Time{}
			e.grantExpiry = time.Time{}
			if ttl := e.profile.TTLSeconds; ttl > 0 {
				e.grantExpiry = g.Obtained.Add(time.Duration(ttl) * time.Second)
			}
		case ctx.Err() != nil:
			err = ctx.Err()
			e.result = err
		default:
			e.lastErr, e.lastErrAt = err.Error(), p.opts.Now()
			if !errors.Is(err, executor.ErrAuthExhausted) {
				e.failN++
				d := backoffBase << min(e.failN-1, 5)
				e.retryAt = p.opts.Now().Add(min(d, backoffMax))
			}
		}
		p.mu.Unlock()
		close(c)
		return g, err
	}
}

// Invalidate implements executor.AuthSource: after a 401 the next login
// uses the account after g's (the rejected account may be the problem)
// and waits ReloginStep, 2*ReloginStep ... (at most ReloginMax).
func (s *source) Invalidate(g *executor.AuthGrant) {
	p, e := s.p, s.e
	p.mu.Lock()
	defer p.mu.Unlock()
	if e.grant != g || g == nil {
		return // already replaced (or dropped) by someone else
	}
	e.grant = nil
	for i, a := range e.profile.Accounts {
		if a.Username == g.Account {
			e.start = (i + 1) % len(e.profile.Accounts)
			break
		}
	}
	now := p.opts.Now()
	if now.Sub(g.Obtained) >= ReloginReset {
		e.relogN = 0
	}
	e.relogN++
	if at := now.Add(min(time.Duration(e.relogN)*ReloginStep, ReloginMax)); at.After(e.retryAt) {
		e.retryAt = at
	}
}

// attempt runs one login attempt over the accounts (see the package
// comment). It does not hold p.mu.
func (p *Provider) attempt(ctx context.Context, e *entry) (*executor.AuthGrant, error) {
	prof := e.profile
	retries := prof.Failure.Retries
	if retries <= 0 {
		retries = DefaultRetries
	}
	retries = min(retries, MaxRetries)
	between := DefaultBetweenAccounts
	if ms := prof.Failure.BetweenAccountsMs; ms > 0 {
		between = time.Duration(ms) * time.Millisecond
	}

	p.mu.Lock()
	first := e.start
	p.mu.Unlock()
	order := append(slices.Clone(prof.Accounts[first%len(prof.Accounts):]), prof.Accounts[:first%len(prof.Accounts)]...)

	var errs []string
	tried := 0
	for _, acc := range order {
		p.mu.Lock()
		until, burned := e.burned[acc.Username]
		p.mu.Unlock()
		if burned && p.opts.Now().Before(until) {
			errs = append(errs, fmt.Sprintf("%s: skipped until %s after a permanent failure", acc.Username, until.Format(time.TimeOnly)))
			continue
		}
		if tried > 0 && !p.opts.Sleep(ctx, between) {
			return nil, ctx.Err()
		}
		tried++
		for try := 0; ; try++ {
			e.logins.Add(1)
			g, permanent, err := p.login(ctx, prof, acc)
			if err == nil {
				p.mu.Lock()
				delete(e.burned, acc.Username)
				p.mu.Unlock()
				return g, nil
			}
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			if permanent {
				p.mu.Lock()
				e.burned[acc.Username] = p.opts.Now().Add(skipFor(prof.Failure))
				p.mu.Unlock()
				errs = append(errs, fmt.Sprintf("%s: %v (permanent)", acc.Username, err))
				break
			}
			if try >= retries {
				return nil, fmt.Errorf("login as %s failed %d times: %w", acc.Username, try+1, err)
			}
			if !p.opts.Sleep(ctx, backoffBase<<try) {
				return nil, ctx.Err()
			}
		}
	}
	return nil, fmt.Errorf("%w (%s)", executor.ErrAuthExhausted, strings.Join(errs, "; "))
}

// login sends one login request as acc. permanent reports a failure that
// matches the profile's permanent rules.
func (p *Provider) login(ctx context.Context, prof model.AuthProfile, acc model.AuthAccount) (*executor.AuthGrant, bool, error) {
	l := prof.Login
	method := strings.ToUpper(strings.TrimSpace(l.Method))
	if method == "" {
		method = "POST"
	}
	st := scenario.Step{Name: scenario.AuthLoginStep, Method: method, Path: l.URL, Headers: l.Headers, Body: l.Body}
	for _, x := range l.Extract {
		st.Extract = append(st.Extract, scenario.Extract{Var: x.Var, From: scenario.ExtractSource(x.From), Expr: x.Expr})
	}
	if l.ExpectStatus > 0 {
		st.Assert = []scenario.Assert{{Type: scenario.AssertStatus, Op: "eq", Value: fmt.Sprint(l.ExpectStatus)}}
	}
	sc := scenario.Scenario{Name: "auth profile " + prof.Name, Target: scenario.Target{Timeout: scenario.Duration{Duration: LoginTimeout}},
		Steps: []scenario.Step{st}}

	var tr *httpx.Trace
	hopts := p.opts.HTTP
	hopts.CheckRedirect = p.opts.Allow
	hopts.Trace = func(t *httpx.Trace) { tr = t }
	ex, err := httpx.New(&sc, hopts)
	if err != nil {
		return nil, false, err
	}
	defer ex.Close()

	vars := make(map[string]string, len(prof.SecretVars)+2)
	maps.Copy(vars, prof.SecretVars)
	vars["username"], vars["password"] = acc.Username, acc.Password

	rec := protocol.NewRecordingSession()
	res, extracted := ex.Step(protocol.WithSession(ctx, rec), 0, vars, time.Now())
	if res.Err != nil {
		perm := false
		if tr != nil {
			perm = slices.Contains(prof.Failure.PermanentStatus, tr.Status)
			for _, b := range prof.Failure.PermanentBody {
				if b != "" && strings.Contains(string(tr.Body), b) {
					perm = true
				}
			}
		}
		err := res.Err
		if sum := respSummary(tr); sum != "" {
			err = fmt.Errorf("%w (response: %s)", err, sum)
		}
		return nil, perm, scrub(err, acc.Password, prof.SecretVars)
	}
	g := &executor.AuthGrant{Vars: make(map[string]string, len(extracted)/2+len(prof.SecretVars)), Cookies: rec.Recorded(),
		Account: acc.Username, Version: p.version.Add(1), Obtained: p.opts.Now()}
	maps.Copy(g.Vars, prof.SecretVars)
	for j := 0; j+1 < len(extracted); j += 2 {
		g.Vars[extracted[j]] = extracted[j+1]
	}
	return g, false, nil
}

// scrub removes secret values from an error message.
// MaxSkipSeconds caps Failure.SkipSeconds (24 hours).
const MaxSkipSeconds = 24 * 60 * 60

// skipFor is how long an account is skipped after a permanent failure.
func skipFor(f model.AuthFailurePolicy) time.Duration {
	if f.SkipSeconds > 0 {
		return time.Duration(min(f.SkipSeconds, MaxSkipSeconds)) * time.Second
	}
	return BurnFor
}

// respSummaryMax caps the response part of a login error.
const respSummaryMax = 200

// secretFieldRE matches JSON string fields whose value must not appear in
// an error (tokens, passwords, keys).
var secretFieldRE = regexp.MustCompile(`(?i)("[^"]*(token|password|secret|key|session|cookie|auth)[^"]*"\s*:\s*)"[^"]*"`)

// respSummary describes a failed login response for the error message:
// the HTTP status, and for a JSON body its statusCode / code / message
// fields (APIs like Example answer 200 with {"statusCode":429} or
// {"exceptionInfoList":[{"code":"300","message":"..."}]}); otherwise the
// start of the body with secret-looking fields blanked.
func respSummary(tr *httpx.Trace) string {
	if tr == nil || !tr.Sent {
		return ""
	}
	parts := []string{fmt.Sprintf("HTTP %d", tr.Status)}
	var doc any
	if json.Unmarshal(tr.Body, &doc) == nil {
		var walk func(v any, depth int)
		seen := map[string]bool{}
		add := func(s string) {
			if s != "" && !seen[s] {
				seen[s] = true
				parts = append(parts, s)
			}
		}
		walk = func(v any, depth int) {
			if depth > 3 {
				return
			}
			switch x := v.(type) {
			case map[string]any:
				for _, k := range []string{"statusCode", "status", "code", "errorCode", "message", "error", "title"} {
					if val, ok := x[k]; ok {
						switch t := val.(type) {
						case string:
							add(k + " " + t)
						case float64:
							add(k + " " + strconv.FormatFloat(t, 'f', -1, 64))
						}
					}
				}
				for k, val := range x {
					if strings.Contains(strings.ToLower(k), "exception") || strings.Contains(strings.ToLower(k), "error") {
						walk(val, depth+1)
					}
				}
			case []any:
				for _, it := range x {
					walk(it, depth+1)
				}
			}
		}
		walk(doc, 0)
	} else if b := strings.TrimSpace(string(tr.Body)); b != "" {
		parts = append(parts, secretFieldRE.ReplaceAllString(b, `$1"***"`))
	}
	out := strings.Join(parts, ", ")
	if r := []rune(out); len(r) > respSummaryMax {
		out = string(r[:respSummaryMax]) + "…"
	}
	return out
}

func scrub(err error, password string, vars map[string]string) error {
	msg := err.Error()
	repl := []string{}
	if password != "" {
		repl = append(repl, password, model.MaskedSecret)
	}
	for _, v := range vars {
		if len(v) >= 4 {
			repl = append(repl, v, model.MaskedSecret)
		}
	}
	if len(repl) == 0 {
		return err
	}
	return errors.New(strings.NewReplacer(repl...).Replace(msg))
}

// EnvNameRE is the form of an environment name (same as in Settings ›
// Environments).
var EnvNameRE = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,39}$`)

// validLoginURL reports whether raw is an absolute http(s) URL or starts
// with an {{env.KEY}} reference (resolved per environment at login time).
func validLoginURL(raw string) bool {
	raw = strings.TrimSpace(raw)
	if environ.HasRefPrefix(raw) {
		return true
	}
	u, err := url.Parse(raw)
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Host != ""
}

// Validate checks a profile definition ("field: message" errors joined).
// Variant names are checked for their form only; the API checks them
// against the environments setting.
func Validate(prof model.AuthProfile) error {
	var errs []error
	add := func(f, m string, a ...any) { errs = append(errs, fmt.Errorf("%s: "+m, append([]any{f}, a...)...)) }
	if n := strings.TrimSpace(prof.Name); n == "" {
		add("name", "must not be empty")
	} else if len(n) > scenario.MaxProfileNameLen {
		add("name", "must be at most %d characters", scenario.MaxProfileNameLen)
	}
	if !validLoginURL(prof.Login.URL) {
		add("login.url", "must be an absolute http(s) URL or start with {{env.KEY}}, got %q", prof.Login.URL)
	}
	switch strings.ToUpper(strings.TrimSpace(prof.Login.Method)) {
	case "", "GET", "POST", "PUT", "PATCH":
	default:
		add("login.method", "must be GET, POST, PUT or PATCH")
	}
	for i, x := range prof.Login.Extract {
		if strings.TrimSpace(x.Var) == "" || strings.TrimSpace(x.Expr) == "" {
			add(fmt.Sprintf("login.extract[%d]", i), "var and expr are required")
		}
		switch x.From {
		case "json", "header", "regex":
		default:
			add(fmt.Sprintf("login.extract[%d].from", i), "must be json, header or regex")
		}
	}
	if s := prof.Login.ExpectStatus; s != 0 && (s < 100 || s > 599) {
		add("login.expect_status", "must be an HTTP status or 0")
	}
	validateCredentials(add, "", prof.Accounts, prof.SecretVars)
	for _, name := range slices.Sorted(maps.Keys(prof.Environments)) {
		v := prof.Environments[name]
		p := "environments." + name
		if !EnvNameRE.MatchString(name) {
			add("environments", "invalid environment name %q (1-40 lower-case letters, digits or '-')", name)
			continue
		}
		if u := strings.TrimSpace(v.URL); u != "" && !validLoginURL(u) {
			add(p+".url", "must be an absolute http(s) URL or start with {{env.KEY}}, got %q", v.URL)
		}
		validateCredentials(add, p+".", v.Accounts, v.SecretVars)
	}
	if r := prof.Failure.Retries; r < 0 || r > MaxRetries {
		add("failure.retries", "must be between 0 and %d", MaxRetries)
	}
	if v := prof.Failure.SkipSeconds; v < 0 || v > MaxSkipSeconds {
		add("failure.skip_seconds", "must be between 0 and %d", MaxSkipSeconds)
	}
	if ms := prof.Failure.BetweenAccountsMs; ms < 0 || ms > 60000 {
		add("failure.between_accounts_ms", "must be between 0 and 60000")
	}
	if prof.TTLSeconds < 0 || prof.TTLSeconds > 7*24*3600 {
		add("ttl_seconds", "must be between 0 and 604800")
	}
	return errors.Join(errs...)
}

// validateCredentials checks accounts and secret variables; prefix is ""
// for the base environment or "environments.<name>." for a variant.
func validateCredentials(add func(f, m string, a ...any), prefix string, accounts []model.AuthAccount, vars map[string]string) {
	if len(accounts) == 0 {
		add(prefix+"accounts", "at least one account is required")
	}
	seen := map[string]bool{}
	for i, a := range accounts {
		if strings.TrimSpace(a.Username) == "" {
			add(fmt.Sprintf("%saccounts[%d].username", prefix, i), "must not be empty")
		}
		if seen[a.Username] {
			add(fmt.Sprintf("%saccounts[%d].username", prefix, i), "duplicate %q", a.Username)
		}
		seen[a.Username] = true
	}
	for k := range vars {
		if k == "" || k == "username" || k == "password" || strings.ContainsAny(k, "{} \t\n") {
			add(prefix+"secret_vars", "invalid name %q (username and password are reserved)", k)
		}
	}
}

func sleep(ctx context.Context, d time.Duration) bool {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-t.C:
		return true
	case <-ctx.Done():
		return false
	}
}
