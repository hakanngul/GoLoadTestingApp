package engine

import (
	"context"
	"math"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/protocol"
)

// closedTick is how often the closed-model controller re-evaluates the
// desired VU count. Ramps are linear, so 50ms keeps the VU curve within one
// tick of the exact profile without measurable overhead.
const closedTick = 50 * time.Millisecond

// runClosed drives the closed (fixed virtual users) model.
//
// A controller (the caller) samples the profile every closedTick and sets
// the number of running VUs to round(target(t)). Each VU is a goroutine that
// loops: fetch a row, Iterate with intended = time.Now() (a closed model has
// no schedule to fall behind), repeat. Ramping down signals the
// highest-index VUs to stop; a signalled VU finishes its current iteration
// and exits. At the end of the profile, on ctx cancellation or on feeder
// failure, every VU is signalled. runClosed does not wait for VUs to exit
// (Run does, bounded by the grace period).
func (e *Engine) runClosed(ctx context.Context, r *runState, segs []segment, start time.Time) {
	var stops []chan struct{} // stops[i] signals VU i to exit
	setVUs := func(n int) {
		for len(stops) < n {
			stop := make(chan struct{})
			stops = append(stops, stop)
			r.wg.Add(1)
			e.vus.Add(1)
			go e.vu(ctx, r, stop, len(stops)-1)
		}
		for len(stops) > n {
			last := len(stops) - 1
			close(stops[last])
			stops = stops[:last]
		}
	}
	defer setVUs(0)

	end := start.Add(profileLength(segs))
	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		now := time.Now()
		if !now.Before(end) {
			return
		}
		setVUs(int(math.Round(targetAt(segs, now.Sub(start)))))

		timer.Reset(min(closedTick, end.Sub(now)))
		select {
		case <-timer.C:
		case <-ctx.Done():
			return
		}
	}
}

// startOffset is the delay before the first iteration of the VU with the
// given index: index * golden ratio, modulo 1, of the spread. Such a sequence
// covers [0, spread) evenly for any number of VUs (random offsets leave
// gaps and clumps, and a VU keeps its phase for the whole run, so a gap
// shows up as a dip in the request rate every think-time period).
func startOffset(spread time.Duration, index int) time.Duration {
	const golden = 0.6180339887498949
	frac := math.Mod(float64(index+1)*golden, 1)
	return time.Duration(float64(spread) * frac)
}

// vu is one closed-model virtual user. It exits after its current iteration
// once stop is closed or ctx (the scheduling context) is done.
//
// The VU owns one protocol.Session (its cookie jar) for its whole life, so
// cookies set in one iteration are sent in the next, like a Locust user or
// a JMeter thread. A VU started later (ramp-up) starts with an empty jar.
func (e *Engine) vu(ctx context.Context, r *runState, stop <-chan struct{}, index int) {
	defer r.wg.Done()
	defer e.vus.Add(-1)
	session := protocol.NewSession()
	defer session.Close() // before wg.Done: its requests belong to the run
	iterCtx := protocol.WithSession(r.iterCtx, session)
	if spread := e.opts.StartSpread; spread > 0 {
		// The VU counts as running while it waits for its slot.
		e.active.Add(1)
		t := time.NewTimer(startOffset(spread, index))
		select {
		case <-t.C:
		case <-stop:
			t.Stop()
			e.active.Add(-1)
			return
		case <-ctx.Done():
			t.Stop()
			e.active.Add(-1)
			return
		}
		e.active.Add(-1)
	}
	for {
		select {
		case <-stop:
			return
		case <-ctx.Done():
			return
		default:
		}
		e.active.Add(1)
		ok := r.iterate(iterCtx, time.Now())
		e.active.Add(-1)
		if !ok {
			return
		}
	}
}
