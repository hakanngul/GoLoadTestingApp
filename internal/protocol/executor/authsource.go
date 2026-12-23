package executor

import (
	"context"
	"errors"
	"maps"
	"net/http"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/protocol"
	"github.com/hakanngul/GoLoadTestingApp/internal/scenario"
)

// AuthSource supplies the shared login of an auth profile
// (scenario auth.profile). On the master it is the profile provider
// (package authprofile), which logs in once and caches the result across
// runs; on a worker it is the grant the master sent, refreshed through
// the master after a 401 (package cluster).
//
// Implementations must be safe for concurrent use.
type AuthSource interface {
	// Grant returns the current login, logging in (or waiting for a
	// login in progress) if needed. An error wrapping ErrAuthExhausted
	// means no account can log in: the run cannot continue.
	Grant(ctx context.Context) (*AuthGrant, error)
	// Invalidate reports that g was rejected (a step answered 401). If g
	// is still the current login it is dropped, so the next Grant logs
	// in again; a newer login is kept.
	Invalidate(g *AuthGrant)
}

// AuthGrant is one successful login of a profile. It is never modified
// after creation.
type AuthGrant struct {
	// Vars are the extracted variables and the profile's secret
	// variables, available as {{name}} in every step.
	Vars map[string]string
	// Cookies are replayed into the session of every virtual user.
	Cookies []protocol.CookieSet
	// Account is the username that logged in (informational).
	Account string
	// Version increases with every new login of the profile.
	Version  int64
	Obtained time.Time
}

// ErrAuthExhausted is wrapped by AuthSource.Grant when every account of
// the profile failed permanently (or the master gave up refreshing).
var ErrAuthExhausted = errors.New("no account of the auth profile can log in")

// ErrAuthProfileNotFound marks an unknown auth profile name.
var ErrAuthProfileNotFound = errors.New("auth profile not found")

// profileExec runs the scenario with the grant of an AuthSource.
type profileExec struct {
	inner      protocol.Executor
	closeInner func()
	src        AuthSource
	cookies    bool
	headerTmpl string // injected header value template ("" = none)
	onFatal    func(error)
}

func newProfile(sc *scenario.Scenario, opts Options, inner protocol.Executor, closeInner func(), headerTmpl string) (protocol.Executor, func(), error) {
	if opts.Auth == nil {
		closeInner()
		return nil, nil, errors.New("executor: auth profile " + sc.Auth.Profile + " needs the GoLoad server (profiles are not available to the plain CLI run)")
	}
	pe := &profileExec{inner: inner, closeInner: closeInner, src: opts.Auth, cookies: sc.Target.CookiesEnabled(),
		headerTmpl: headerTmpl, onFatal: opts.OnAuthFatal}
	return pe, pe.close, nil
}

func (pe *profileExec) close() { pe.closeInner() }

// Iterate implements protocol.Executor.
func (pe *profileExec) Iterate(ctx context.Context, vars map[string]string, intended time.Time, sink func(protocol.Result)) {
	var sess *protocol.Session
	if pe.cookies {
		ctx, sess = protocol.EnsureSession(ctx)
	}
	start := time.Now()
	if !intended.IsZero() && intended.Before(start) {
		start = intended
	}
	g, err := pe.src.Grant(ctx)
	if err != nil {
		if ctx.Err() != nil {
			return // run cancelled: not a failure of the target
		}
		sink(protocol.Result{Step: scenario.AuthLoginStep, Latency: time.Since(start), Err: err})
		if errors.Is(err, ErrAuthExhausted) && pe.onFatal != nil {
			pe.onFatal(err)
		}
		return
	}
	if vars == nil {
		vars = make(map[string]string, len(g.Vars)+1)
	}
	maps.Copy(vars, g.Vars)
	if len(g.Cookies) > 0 {
		sess.Seed(g, g.Cookies)
	}
	if pe.headerTmpl != "" {
		vars[authHeaderVar] = scenario.Render(pe.headerTmpl, vars)
	}
	pe.inner.Iterate(ctx, vars, intended, func(r protocol.Result) {
		if r.Status == http.StatusUnauthorized {
			pe.src.Invalidate(g)
		}
		sink(r)
	})
}
