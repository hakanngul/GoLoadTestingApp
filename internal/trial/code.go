package trial

import (
	"context"
	"maps"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/codescn"
	"github.com/hakanngul/GoLoadTestingApp/internal/model"
	"github.com/hakanngul/GoLoadTestingApp/internal/protocol"
	"github.com/hakanngul/GoLoadTestingApp/internal/protocol/executor"
	"github.com/hakanngul/GoLoadTestingApp/internal/protocol/httpx"
	"github.com/hakanngul/GoLoadTestingApp/internal/scenario"
)

// runCode tries one iteration of a Go scenario (of each of its user types). Its steps are only known as
// they run, and requests are not traced.
func runCode(ctx context.Context, sc *scenario.Scenario, opts Options, res model.TryResult,
	started time.Time, hints []model.TryHint) model.TryResult {
	done := func(ok bool) model.TryResult {
		res.OK, res.DurationMs, res.Hints = ok, ms(time.Since(started)), hints
		if res.Hints == nil {
			res.Hints = []model.TryHint{}
		}
		return res
	}
	res.Steps = []model.TryStep{}
	ex, closeEx, err := executor.New(sc, executor.Options{HTTP: httpx.Options{
		MaxConnsPerHost: 4, CheckURL: opts.Allow, CheckRedirect: opts.Allow,
	}})
	if err != nil {
		hints = append(hints, model.TryHint{Level: "error", Message: "The scenario cannot be executed: " + err.Error()})
		return done(false)
	}
	defer closeEx()
	ictx, cancel := context.WithTimeout(codescn.WithoutThink(ctx), opts.Timeout)
	defer cancel()
	ok := true
	types := []string{""}
	if t, isTyped := ex.(codescn.Typed); isTyped {
		types = t.UserTypes()
	}
	for i, typ := range types {
		vars := maps.Clone(opts.Vars)
		if vars == nil {
			vars = map[string]string{}
		}
		before := len(res.Steps)
		ex.Iterate(codescn.WithUserType(ictx, i), vars, time.Now(), func(r protocol.Result) {
			st := model.TryStep{Name: r.Step, Kind: "http", State: model.TryPassed,
				Status: r.Status, DurationMs: ms(r.Latency), Bytes: r.Bytes}
			if len(types) > 1 {
				st.Name = typ + ": " + r.Step
			}
			if r.Err != nil {
				st.State, st.Error, ok = model.TryFailed, r.Err.Error(), false
			}
			st.Index = len(res.Steps)
			st.RequestHeaders, st.ResponseHeaders = []model.TryHeader{}, []model.TryHeader{}
			st.Extracted, st.Assertions = []model.TryExtract{}, []model.TryAssertion{}
			res.Steps = append(res.Steps, st)
		})
		ok = ok && len(res.Steps) > before
	}
	if ictx.Err() != nil {
		hints = append(hints, model.TryHint{Level: "error", Message: "The trial did not finish within " + opts.Timeout.String() + "."})
		ok = false
	}
	return done(ok)
}
