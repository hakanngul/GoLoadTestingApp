package api

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
)

func TestCapacityReport(t *testing.T) {
	e, st := newMemEnv(t)
	ctx := context.Background()
	tt := memTest(t, st, "checkout")
	seed := func(at time.Time, status model.RunStatus, active []int64, rps []float64) model.Run {
		run, err := st.CreateRun(ctx, model.Run{TestID: tt.ID, TestName: tt.Name, Status: model.RunRunning,
			YAML:      "name: x\ntarget:\n  base_url: https://WWW.Stage.Example.test:8443/app\nload:\n  model: closed\n  stages: [{duration: 3s, target: 5}]\nsteps: [{path: /}]\n",
			StartedAt: at})
		if err != nil {
			t.Fatal(err)
		}
		for i := range active {
			p := model.MetricPoint{T: at.Add(time.Duration(i+1) * time.Second), Elapsed: float64(i + 1), Active: active[i], RPS: rps[i]}
			if err := st.AppendMetric(ctx, run.ID, p, nil); err != nil {
				t.Fatal(err)
			}
		}
		fin := at.Add(time.Duration(len(active)) * time.Second)
		run.Status, run.FinishedAt = status, &fin
		run.Summary = &model.Summary{Requests: 30, P95Ms: 120, ByStep: map[string]model.Summary{"home": {Requests: 30, P95Ms: 120}}}
		if err := st.UpdateRun(ctx, run); err != nil {
			t.Fatal(err)
		}
		return run
	}
	day := time.Date(2026, 3, 10, 12, 0, 0, 0, time.UTC)
	a := seed(day, model.RunPassed, []int64{2, 5, 4}, []float64{10, 40, 90}) // last second is partial: 90 ignored; fewer than 5 seconds: peak = their mean (25)
	b := seed(day.Add(48*time.Hour), model.RunFailed, []int64{8}, []float64{25})
	_ = seed(day.Add(-30*24*time.Hour), model.RunPassed, []int64{1}, []float64{1}) // out of range
	running, _ := st.CreateRun(ctx, model.Run{TestID: tt.ID, Status: model.RunRunning, StartedAt: day.Add(time.Hour)})

	rec := e.do(t, "GET", "/api/reports/capacity?from=2026-03-01&to=2026-03-12", nil)
	wantStatus(t, rec, http.StatusOK)
	rep := decode[model.CapacityReport](t, rec)
	if len(rep.Runs) != 2 || rep.Runs[0].ID != b.ID || rep.Runs[1].ID != a.ID {
		t.Fatalf("runs = %+v", rep.Runs)
	}
	for _, r := range rep.Runs {
		if r.ID == running.ID {
			t.Fatal("a running run is listed")
		}
	}
	ra := rep.Runs[1]
	if ra.Host != "www.stage.example.test" || ra.LoadModel != "closed" || ra.PeakVUs != 5 || ra.PeakRPS != 25 || ra.DurationS != 3 {
		t.Fatalf("row = %+v", ra)
	}
	if ra.Summary == nil || ra.Summary.ByStep["home"].Requests != 30 {
		t.Fatalf("summary = %+v (by_step must be filled)", ra.Summary)
	}
	if rb := rep.Runs[0]; rb.PeakVUs != 8 || rb.PeakRPS != 25 {
		t.Fatalf("single point run = %+v", rb)
	}
	if !rep.To.Equal(time.Date(2026, 3, 12, 23, 59, 59, 999999000, time.UTC)) {
		t.Fatalf("to = %v (a date means the end of that day)", rep.To)
	}

	// Cached rows survive; Forget drops them with the run.
	if again := decode[model.CapacityReport](t, e.do(t, "GET", "/api/reports/capacity?from=2026-03-01&to=2026-03-12", nil)); len(again.Runs) != 2 {
		t.Fatalf("second call = %+v", again)
	}

	wantAPIError(t, e.do(t, "GET", "/api/reports/capacity?from=2026-03-12&to=2026-03-01", nil), 400, "to must be after from")
	wantAPIError(t, e.do(t, "GET", "/api/reports/capacity?from=2024-01-01&to=2026-03-01", nil), 400, "at most 366 days")
	wantAPIError(t, e.do(t, "GET", "/api/reports/capacity?from=yesterday", nil), 400, "from: use YYYY-MM-DD")
	wantStatus(t, e.do(t, "GET", "/api/reports/capacity", nil), http.StatusOK) // default: last 30 days
}
