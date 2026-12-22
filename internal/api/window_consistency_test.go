package api

import (
	"context"
	"testing"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/metrics"
	"github.com/hakanngul/GoLoadTestingApp/internal/model"
	"github.com/hakanngul/GoLoadTestingApp/internal/protocol"
	"github.com/hakanngul/GoLoadTestingApp/internal/report"
	"github.com/hakanngul/GoLoadTestingApp/internal/store"
)

// seedCumulativeRun is seedRun with a stored run summary that is the real
// cumulative summary of the run (what the runner stores). Like seedRun it
// has ramp seconds (1-5, 16-20) at 900 ms and steady seconds at 10..50 ms
// (times scale); additionally one request per ramp second fails, so the
// whole-run error rate differs from the steady one.
func seedCumulativeRun(t *testing.T, st store.Store, testID string, scale float64, startOffset time.Duration) model.Run {
	t.Helper()
	ctx := context.Background()
	start := rt0.Add(startOffset)
	run, err := st.CreateRun(ctx, model.Run{TestID: testID, Status: model.RunRunning, YAML: rampYAML, StartedAt: start})
	if err != nil {
		t.Fatal(err)
	}
	col := metrics.NewCollector(start)
	for k := 1; k <= 20; k++ {
		ramp := k <= 5 || k > 15
		for i := 1; i <= 5; i++ {
			res := protocol.Result{Step: "home", Status: 200, Latency: time.Duration(float64(i*10)*scale) * time.Millisecond}
			if ramp {
				res.Latency = 900 * time.Millisecond
				if i == 1 {
					res.Status, res.Err = 500, errBoom
				}
			}
			col.Record(res)
		}
		end := start.Add(time.Duration(k) * time.Second)
		snap := col.Flush(end)
		blob, _ := snap.MarshalBinary()
		s := metrics.Summarize(snap)
		p := model.MetricPoint{T: end, Elapsed: float64(k), TargetRate: 10, Requests: s.Requests, RPS: s.RPS,
			P50Ms: float64(s.P50) / 1e6, P90Ms: float64(s.P90) / 1e6, P95Ms: float64(s.P95) / 1e6, P99Ms: float64(s.P99) / 1e6, Workers: 1}
		if err := st.AppendMetric(ctx, run.ID, p, blob); err != nil {
			t.Fatal(err)
		}
	}
	fin := start.Add(20 * time.Second)
	run.Status, run.FinishedAt = model.RunPassed, &fin
	sum := report.ToModelSummary(metrics.Summarize(col.Cumulative()))
	run.Summary = &sum
	if err := st.UpdateRun(ctx, run); err != nil {
		t.Fatal(err)
	}
	run, err = st.GetRun(ctx, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	return run
}

type boomError struct{}

func (boomError) Error() string { return "boom" }

var errBoom error = boomError{}

// TestDefaultWindowConsistency guards the rule that every default view of a
// run (list summary, report, trend, overview baseline comparison) shows the
// same numbers: they all cover the whole run, like the stored summary that
// thresholds and regression rules are evaluated on.
func TestDefaultWindowConsistency(t *testing.T) {
	e, st := newMemEnv(t)
	tt := memTest(t, st, "consistency")
	// Relative to now so both runs fall inside the overview's default period.
	off := time.Since(rt0) - 3*time.Hour
	base := seedCumulativeRun(t, st, tt.ID, 1, off)
	run := seedCumulativeRun(t, st, tt.ID, 2, off+time.Hour)
	if _, err := st.SetBaseline(context.Background(), tt.ID, base.ID); err != nil {
		t.Fatal(err)
	}

	type view struct {
		p50, p95, p99, errRate float64
		requests               int64
	}
	of := func(s model.Summary) view {
		return view{p50: s.P50Ms, p95: s.P95Ms, p99: s.P99Ms, errRate: s.ErrorRate, requests: s.Requests}
	}

	stored := decode[model.Run](t, e.do(t, "GET", "/api/runs/"+run.ID, nil))
	if stored.Summary == nil {
		t.Fatal("run has no stored summary")
	}
	want := of(*stored.Summary)
	if want.requests != 100 || want.errRate == 0 || want.p50 == 0 {
		t.Fatalf("stored summary is not the whole run: %+v", want)
	}

	rep := decode[model.RunReport](t, e.do(t, "GET", "/api/runs/"+run.ID+"/report", nil))
	if rep.Window.Kind != model.WindowFull {
		t.Errorf("default report window = %+v, want full", rep.Window)
	}
	if got := of(rep.Summary); got != want {
		t.Errorf("report summary = %+v, stored summary = %+v", got, want)
	}

	var trend *model.TrendPoint
	pts := decode[[]model.TrendPoint](t, e.do(t, "GET", "/api/tests/"+tt.ID+"/trend", nil))
	for i := range pts {
		if pts[i].RunID == run.ID {
			trend = &pts[i]
		}
	}
	if trend == nil {
		t.Fatalf("run %s missing from trend %+v", run.ID, pts)
	}
	if got := of(trend.Summary); got != want {
		t.Errorf("trend summary = %+v, stored summary = %+v", got, want)
	}

	ov := decode[model.Overview](t, e.do(t, "GET", "/api/reports/overview", nil))
	if len(ov.Tests) != 1 || ov.Tests[0].Baseline == nil {
		t.Fatalf("overview tests = %+v", ov.Tests)
	}
	if ov.Tests[0].Baseline.CandidateRunID != run.ID {
		t.Fatalf("overview candidate = %s, want %s", ov.Tests[0].Baseline.CandidateRunID, run.ID)
	}
	found := false
	for _, m := range ov.Tests[0].Baseline.Metrics {
		if m.Metric == "p95_ms" {
			found = true
			if m.Candidate != want.p95 {
				t.Errorf("overview candidate p95_ms = %v, stored summary = %v", m.Candidate, want.p95)
			}
		}
	}
	if !found {
		t.Errorf("overview baseline has no p95_ms metric: %+v", ov.Tests[0].Baseline.Metrics)
	}
}
