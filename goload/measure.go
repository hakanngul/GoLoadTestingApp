package goload

import (
	"context"
	"time"
)

// Measure runs fn and records its duration and error as the step name, next
// to the HTTP steps in reports, thresholds and the web UI. Use it for anything
// this package has no client for: SQL, Redis, Kafka, a vendor SDK, or a group
// of requests (requests made inside fn are still recorded on their own).
//
// ctx ends when the run stops or the scenario's Timeout elapses; pass it on.
// The error is returned, so the caller can end the iteration. An iteration cut
// off by the end of the run is not recorded.
//
// What fn connects to is not checked against the server's target allowlist.
func (u *User) Measure(name string, fn func(ctx context.Context) error) error {
	start := time.Now()
	if !u.intended.IsZero() && u.intended.Before(start) {
		start = u.intended // coordinated omission, as in Do
	}
	u.intended = time.Time{}
	if err := u.ctx.Err(); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(u.ctx, u.e.timeout)
	defer cancel()
	err := fn(ctx)
	d := time.Since(start)
	if err != nil && u.ctx.Err() != nil {
		return err // run stopped: not a failure of the target
	}
	u.record(name, 0, d, 0, err)
	return err
}

type userKey struct{}

// UserFrom returns the virtual user ctx belongs to (see User.Context and
// Measure), or nil. Client middleware uses it to measure calls by itself; see
// package grpcload.
func UserFrom(ctx context.Context) *User {
	u, _ := ctx.Value(userKey{}).(*User)
	return u
}

// setContext makes ctx the user's context and the user findable from it.
func (u *User) setContext(ctx context.Context) { u.ctx = context.WithValue(ctx, userKey{}, u) }
