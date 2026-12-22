package report

import (
	"context"
	"fmt"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
	"github.com/hakanngul/GoLoadTestingApp/internal/scenario"
)

// Capacity limits.
const (
	// MaxCapacityRuns caps the runs one capacity report returns (newest
	// first); Truncated says when more matched.
	MaxCapacityRuns = 1000
	// MaxCapacityDays is the longest range a capacity report may cover.
	MaxCapacityDays = 366
	// maxCapacityCache bounds the per-run cache.
	maxCapacityCache = 4096
)

// capacityDetail is what a capacity row needs beyond the run list: peaks
// from the per-second points, the per-step summary and the target host.
// It is computed once per finished run (finished runs do not change).
type capacityDetail struct {
	peakVUs  int64
	peakRPS  float64
	byStep   map[string]model.Summary
	host     string
	loadKind string
}

type capacityCache struct {
	mu sync.Mutex
	m  map[string]capacityDetail
}

func (c *capacityCache) get(id string) (capacityDetail, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	d, ok := c.m[id]
	return d, ok
}

func (c *capacityCache) put(id string, d capacityDetail) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.m == nil || len(c.m) >= maxCapacityCache {
		c.m = make(map[string]capacityDetail) // simple reset; recomputing is cheap
	}
	c.m[id] = d
}

// Capacity lists the finished runs that started in [from, to] with what a
// capacity view needs: target host, load model, peak concurrency (most
// active virtual users / in-flight iterations in any second), peak
// requests per second and the whole-run summary including per-step
// numbers. Newest first, at most MaxCapacityRuns. Filtering by host, test
// and status is left to the caller (the UI does it in the browser).
func (r *Reporter) Capacity(ctx context.Context, from, to time.Time) (model.CapacityReport, error) {
	from, to = from.UTC(), to.UTC()
	if !to.After(from) {
		return model.CapacityReport{}, fmt.Errorf("%w: to must be after from", ErrBadRequest)
	}
	if to.Sub(from) > MaxCapacityDays*24*time.Hour {
		return model.CapacityReport{}, fmt.Errorf("%w: the range may cover at most %d days", ErrBadRequest, MaxCapacityDays)
	}
	runs, err := r.st.RunsSince(ctx, from)
	if err != nil {
		return model.CapacityReport{}, err
	}
	out := model.CapacityReport{From: from, To: to, Runs: []model.CapacityRun{}}
	for _, run := range runs {
		if run.StartedAt.After(to) || !run.Status.Finished() {
			continue
		}
		if len(out.Runs) == MaxCapacityRuns {
			out.Truncated = true
			break
		}
		d, err := r.capacityDetail(ctx, run)
		if err != nil {
			return model.CapacityReport{}, err
		}
		row := model.CapacityRun{
			ID: run.ID, TestID: run.TestID, TestName: run.TestName, Status: run.Status, Label: run.Label,
			StartedAt: run.StartedAt, FinishedAt: run.FinishedAt, Workers: run.Workers,
			Host: d.host, LoadModel: d.loadKind, PeakVUs: d.peakVUs, PeakRPS: d.peakRPS,
		}
		if run.FinishedAt != nil {
			row.DurationS = run.FinishedAt.Sub(run.StartedAt).Seconds()
		}
		if run.Summary != nil {
			s := *run.Summary
			s.ByStep = d.byStep
			row.Summary = &s
		}
		out.Runs = append(out.Runs, row)
	}
	return out, nil
}

func (r *Reporter) capacityDetail(ctx context.Context, run model.Run) (capacityDetail, error) {
	if d, ok := r.capacity.get(run.ID); ok {
		return d, nil
	}
	d := capacityDetail{}
	d.host, d.loadKind = scenarioTarget(run.YAML)
	pts, err := r.st.ListMetrics(ctx, run.ID)
	if err != nil {
		return capacityDetail{}, err
	}
	// The last point of a finished run usually covers part of a second: its
	// RPS is noise (a tiny interval can give a huge rate), so it is left
	// out of the RPS peak, but still counted for concurrency.
	rates := make([]float64, 0, len(pts))
	for i, p := range pts {
		if p.Active > d.peakVUs {
			d.peakVUs = p.Active
		}
		if i < len(pts)-1 || len(pts) == 1 {
			rates = append(rates, p.RPS)
		}
	}
	d.peakRPS = PeakMean(rates, PeakWindow)
	full, err := r.st.GetRun(ctx, run.ID) // RunsSince drops by_step
	if err != nil {
		return capacityDetail{}, err
	}
	if full.Summary != nil {
		d.byStep = full.Summary.ByStep
	}
	r.capacity.put(run.ID, d)
	return d, nil
}

// scenarioTarget returns the lower-case host of the scenario's base_url and
// its load model ("open" or "closed"); empty when the YAML does not parse.
func scenarioTarget(yaml string) (host, loadModel string) {
	sc, err := scenario.Parse([]byte(yaml))
	if err != nil || sc == nil {
		return "", ""
	}
	if u, err := url.Parse(sc.Target.BaseURL); err == nil {
		host = strings.ToLower(u.Hostname())
	}
	return host, string(sc.Load.Model)
}

// PeakWindow is the number of seconds the RPS peak of a run is averaged
// over. A single second can hold two request waves or none (the best one
// would overstate what the target sustained); Locust likewise reports an
// average over its last 10 seconds.
const PeakWindow = 5

// PeakMean is the highest mean of any window consecutive values of v. With
// fewer values than a window it is their plain mean; 0 for none.
func PeakMean(v []float64, window int) float64 {
	if len(v) == 0 || window < 1 {
		return 0
	}
	if len(v) < window {
		window = len(v)
	}
	var sum, best float64
	for i, x := range v {
		sum += x
		if i >= window {
			sum -= v[i-window]
		}
		if i >= window-1 {
			best = max(best, sum/float64(window))
		}
	}
	return best
}
