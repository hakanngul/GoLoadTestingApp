package cluster

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/url"
	"sync"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/cluster/pb"
	"github.com/hakanngul/GoLoadTestingApp/internal/protocol"
	"github.com/hakanngul/GoLoadTestingApp/internal/protocol/executor"
)

// AuthSpec carries the shared login of a run whose scenario uses an auth
// profile (auth.profile). The master logs in (Grant, obtained before the
// run is dispatched) and sends it to every worker in StartRun; workers
// never log in. When a worker's step answers 401 the worker reports
// AuthExpired; the master then invalidates the grant at Source, obtains a
// new one (one login for everybody) and sends AuthUpdate to every worker
// of the run. If Source reports executor.ErrAuthExhausted, OnFatal is
// called so the run can end with that error.
type AuthSpec struct {
	Source  executor.AuthSource
	Grant   *executor.AuthGrant
	OnFatal func(error)
}

// WorkerAuthWait bounds how long a worker waits for a new grant from the
// master after a 401 before failing the iteration.
var WorkerAuthWait = time.Minute

func grantToPB(g *executor.AuthGrant) *pb.AuthGrant {
	if g == nil {
		return nil
	}
	out := &pb.AuthGrant{Vars: maps.Clone(g.Vars), Account: g.Account, Version: g.Version, ObtainedUnixNano: g.Obtained.UnixNano()}
	for _, cs := range g.Cookies {
		set := &pb.AuthCookieSet{}
		if cs.URL != nil {
			set.Url = cs.URL.String()
		}
		for _, c := range cs.Cookies {
			set.SetCookie = append(set.SetCookie, c.String())
		}
		out.Cookies = append(out.Cookies, set)
	}
	return out
}

func grantFromPB(in *pb.AuthGrant) (*executor.AuthGrant, error) {
	if in == nil {
		return nil, nil
	}
	g := &executor.AuthGrant{Vars: maps.Clone(in.GetVars()), Account: in.GetAccount(), Version: in.GetVersion(),
		Obtained: time.Unix(0, in.GetObtainedUnixNano())}
	if g.Vars == nil {
		g.Vars = map[string]string{}
	}
	for _, set := range in.GetCookies() {
		u, err := url.Parse(set.GetUrl())
		if err != nil {
			return nil, fmt.Errorf("auth cookie url: %w", err)
		}
		cs := protocol.CookieSet{URL: u}
		for _, line := range set.GetSetCookie() {
			c, err := http.ParseSetCookie(line)
			if err != nil {
				return nil, fmt.Errorf("auth cookie: %w", err)
			}
			cs.Cookies = append(cs.Cookies, c)
		}
		g.Cookies = append(g.Cookies, cs)
	}
	return g, nil
}

// ---- master side ----

// runAuth is the master's auth state of one remote run.
type runAuth struct {
	spec *AuthSpec
	run  *remoteRun

	mu         sync.Mutex
	cur        *executor.AuthGrant
	refreshing bool
}

// expired handles AuthExpired(version) from a worker.
func (ra *runAuth) expired(version int64) {
	ra.mu.Lock()
	if ra.refreshing {
		ra.mu.Unlock()
		return // a refresh is under way; its AuthUpdate reaches everybody
	}
	cur := ra.cur
	if cur != nil && cur.Version > version {
		ra.mu.Unlock()
		ra.broadcast(cur) // the worker missed a newer grant
		return
	}
	ra.refreshing = true
	ra.mu.Unlock()

	go func() {
		if cur != nil {
			ra.spec.Source.Invalidate(cur)
		}
		ctx, cancel := context.WithTimeout(context.Background(), WorkerAuthWait)
		g, err := ra.spec.Source.Grant(ctx)
		cancel()
		ra.mu.Lock()
		ra.refreshing = false
		if err == nil {
			ra.cur = g
		}
		ra.mu.Unlock()
		if err != nil {
			ra.run.log.Warn("cluster: auth refresh failed", "run", ra.run.id, "error", err)
			if errors.Is(err, executor.ErrAuthExhausted) && ra.spec.OnFatal != nil {
				ra.spec.OnFatal(err)
			}
			return
		}
		ra.broadcast(g)
	}()
}

// broadcast sends g to every live worker of the run.
func (ra *runAuth) broadcast(g *executor.AuthGrant) {
	msg := &pb.MasterMessage{Msg: &pb.MasterMessage_AuthUpdate{AuthUpdate: &pb.AuthUpdate{RunId: ra.run.id, Grant: grantToPB(g)}}}
	ra.run.mu.Lock()
	var conns []*workerConn
	for _, id := range ra.run.order {
		if mb := ra.run.members[id]; mb != nil && mb.live() {
			conns = append(conns, mb.wc)
		}
	}
	ra.run.mu.Unlock()
	for _, wc := range conns {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		wc.enqueue(ctx, msg)
		cancel()
	}
}

// ---- worker side ----

// remoteAuth is the worker's executor.AuthSource: the grant sent by the
// master, replaced by AuthUpdate.
type remoteAuth struct {
	runID string
	send  func(*pb.WorkerMessage) bool

	mu       sync.Mutex
	grant    *executor.AuthGrant
	updated  chan struct{} // closed and replaced on every update
	reported int64         // highest version reported as expired
}

func newRemoteAuth(runID string, g *executor.AuthGrant, send func(*pb.WorkerMessage) bool) *remoteAuth {
	return &remoteAuth{runID: runID, grant: g, updated: make(chan struct{}), send: send}
}

// Grant implements executor.AuthSource.
func (ra *remoteAuth) Grant(ctx context.Context) (*executor.AuthGrant, error) {
	ra.mu.Lock()
	g, ch := ra.grant, ra.updated
	ra.mu.Unlock()
	if g != nil {
		return g, nil
	}
	t := time.NewTimer(WorkerAuthWait)
	defer t.Stop()
	select {
	case <-ch:
		ra.mu.Lock()
		g = ra.grant
		ra.mu.Unlock()
		if g == nil {
			return nil, errors.New("auth profile: no login from the master")
		}
		return g, nil
	case <-t.C:
		return nil, fmt.Errorf("auth profile: no new login from the master within %s", WorkerAuthWait)
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// Invalidate implements executor.AuthSource: drop g and ask the master
// for a new login (once per grant version).
func (ra *remoteAuth) Invalidate(g *executor.AuthGrant) {
	ra.mu.Lock()
	if ra.grant != g || g == nil {
		ra.mu.Unlock()
		return
	}
	ra.grant = nil
	report := g.Version > ra.reported
	if report {
		ra.reported = g.Version
	}
	ra.mu.Unlock()
	if report {
		ra.send(&pb.WorkerMessage{Msg: &pb.WorkerMessage_AuthExpired{AuthExpired: &pb.AuthExpired{RunId: ra.runID, Version: g.Version}}})
	}
}

// update installs a grant from AuthUpdate (older versions are ignored).
func (ra *remoteAuth) update(g *executor.AuthGrant) {
	ra.mu.Lock()
	defer ra.mu.Unlock()
	if g == nil || (ra.grant != nil && ra.grant.Version >= g.Version) {
		return
	}
	ra.grant = g
	close(ra.updated)
	ra.updated = make(chan struct{})
}
