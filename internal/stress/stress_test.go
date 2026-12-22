package stress

import (
	"strings"
	"testing"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
)

// pt builds one second at load level target.
func pt(sec int, target, rps, p95, errRate float64) model.MetricPoint {
	return model.MetricPoint{
		Elapsed: float64(sec), TargetRate: target, Requests: int64(rps), RPS: rps,
		P95Ms: p95, ErrorRate: errRate,
	}
}

// feed observes points and returns the second at which a verdict came (-1 = none).
func feed(d *Detector, pts []model.MetricPoint) int {
	for _, p := range pts {
		if d.Observe(p) {
			return int(p.Elapsed)
		}
	}
	return -1
}

// healthyUntil returns healthy seconds 1..n at level = second.
func healthyUntil(n int) []model.MetricPoint {
	var out []model.MetricPoint
	for s := 1; s <= n; s++ {
		out = append(out, pt(s, float64(s), float64(s)*10, 40, 0))
	}
	return out
}

func cfg() Config {
	c := NewConfig(nil, UnitVUs, 200)
	c.Warmup = 5
	c.Sustain = 4
	return c
}

func TestDefaults(t *testing.T) {
	c := NewConfig(nil, UnitVUs, 200)
	if c.ErrorRate != 0.05 || c.P95Factor != 5 || c.Sustain != 10 || c.Warmup != 30 || c.Continue {
		t.Fatalf("defaults = %+v", c)
	}
	c = NewConfig(&model.StressSpec{ErrorRate: 0.2, SustainS: 3, WarmupS: 2, Continue: true, P95Ms: 900}, UnitIts, 50)
	if c.ErrorRate != 0.2 || c.Sustain != 3 || c.Warmup != 2 || !c.Continue || c.P95Ms != 900 || c.Unit != UnitIts {
		t.Fatalf("custom = %+v", c)
	}
}

func TestValidate(t *testing.T) {
	if d := Validate(nil); len(d) != 0 {
		t.Fatalf("nil: %v", d)
	}
	bad := &model.StressSpec{ErrorRate: 2, P95Factor: 0.5, P95Ms: -1, SustainS: 700, WarmupS: -1}
	if d := Validate(bad); len(d) != 5 {
		t.Fatalf("details = %v", d)
	}
	if d := Validate(&model.StressSpec{ErrorRate: 0.1, P95Factor: 3}); len(d) != 0 {
		t.Fatalf("valid spec rejected: %v", d)
	}
}

func TestErrorsBreak(t *testing.T) {
	d := New(cfg())
	pts := healthyUntil(20)
	for s := 21; s <= 30; s++ {
		pts = append(pts, pt(s, float64(s), 200, 50, 0.4))
	}
	at := feed(d, pts)
	if at != 24 { // sustain 4 unhealthy seconds: 21..24
		t.Fatalf("verdict at %d, want 24", at)
	}
	b := d.Result(false)
	if b.Verdict != model.BreakBroke || b.Reason != "errors" {
		t.Fatalf("result = %+v", b)
	}
	// RPS and peak are the mean of the last 5 healthy seconds (160..200 -> 180).
	if b.Level != 20 || b.AtS != 21 || b.RPS != 180 || b.PeakRPS != 180 {
		t.Fatalf("level/at/rps = %+v", b)
	}
	if !d.ShouldStop() {
		t.Fatal("a break must stop the run by default")
	}
	if !strings.Contains(b.Message, "20 VUs") {
		t.Fatalf("message = %q", b.Message)
	}
}

func TestLatencyBreakUsesWarmupBaselineAndFloor(t *testing.T) {
	d := New(cfg())
	pts := healthyUntil(10) // baseline p95 40 ms, so the limit is max(200, 200) = 200
	// 150 ms is 3.7x the baseline but below the floor: not a break.
	for s := 11; s <= 16; s++ {
		pts = append(pts, pt(s, float64(s), 100, 150, 0))
	}
	if at := feed(d, pts); at != -1 {
		t.Fatalf("150 ms under the 200 ms floor broke the run at %d", at)
	}
	slow := []model.MetricPoint{}
	for s := 17; s <= 22; s++ {
		slow = append(slow, pt(s, float64(s), 100, 900, 0))
	}
	at := feed(d, slow)
	if at != 20 {
		t.Fatalf("verdict at %d, want 20", at)
	}
	b := d.Result(false)
	if b.Reason != "latency" || b.Level != 16 || b.BaselineP95Ms != 40 || b.BreachP95Ms != 900 {
		t.Fatalf("result = %+v", b)
	}
}

func TestLatencyFactorOnSlowBaseline(t *testing.T) {
	d := New(cfg())
	var pts []model.MetricPoint
	for s := 1; s <= 10; s++ {
		pts = append(pts, pt(s, float64(s), 50, 400, 0)) // baseline 400 -> limit 2000
	}
	for s := 11; s <= 16; s++ {
		pts = append(pts, pt(s, float64(s), 50, 1500, 0))
	}
	if at := feed(d, pts); at != -1 {
		t.Fatalf("1500 ms under 5x400 broke at %d", at)
	}
	for s := 17; s <= 20; s++ {
		pts = []model.MetricPoint{pt(s, float64(s), 50, 2500, 0)}
		feed(d, pts)
	}
	if !d.Done() || d.Result(false).Reason != "latency" {
		t.Fatalf("result = %+v", d.Result(false))
	}
}

func TestAbsoluteP95(t *testing.T) {
	c := cfg()
	c.P95Ms = 300
	d := New(c)
	pts := healthyUntil(10)
	for s := 11; s <= 14; s++ {
		pts = append(pts, pt(s, float64(s), 100, 350, 0))
	}
	if at := feed(d, pts); at != 14 {
		t.Fatalf("verdict at %d, want 14", at)
	}
}

func TestSpikeDoesNotBreak(t *testing.T) {
	d := New(cfg())
	pts := healthyUntil(10)
	for round := 0; round < 5; round++ { // 3 bad seconds, 1 good: never sustained
		base := 11 + round*4
		for i := 0; i < 3; i++ {
			pts = append(pts, pt(base+i, 50, 100, 50, 0.9))
		}
		pts = append(pts, pt(base+3, 50, 100, 50, 0))
	}
	if at := feed(d, pts); at != -1 {
		t.Fatalf("intermittent spikes broke the run at %d", at)
	}
	b := d.Result(false)
	if b.Verdict != model.BreakNotReached {
		t.Fatalf("verdict = %q", b.Verdict)
	}
}

func TestNoBreakBeforeWarmupEnds(t *testing.T) {
	d := New(cfg())
	var pts []model.MetricPoint
	for s := 1; s <= 5; s++ { // warm-up seconds are all errors
		pts = append(pts, pt(s, float64(s), 10, 50, 1))
	}
	if at := feed(d, pts); at != -1 {
		t.Fatalf("broke during warm-up at %d", at)
	}
	if b := d.Result(false); b.Level != 0 {
		t.Fatalf("a failing warm-up second counted as healthy: %+v", b)
	}
}

func TestStalledAndDropped(t *testing.T) {
	d := New(cfg())
	pts := healthyUntil(10)
	for s := 11; s <= 14; s++ {
		pts = append(pts, model.MetricPoint{Elapsed: float64(s), TargetRate: float64(s)})
	}
	if at := feed(d, pts); at != 14 {
		t.Fatalf("stalled verdict at %d, want 14", at)
	}
	if b := d.Result(false); b.Reason != "stalled" || b.Level != 10 {
		t.Fatalf("result = %+v", b)
	}

	d = New(cfg())
	pts = healthyUntil(10)
	for s := 11; s <= 14; s++ {
		p := pt(s, float64(s), 100, 50, 0)
		p.Dropped = 7
		pts = append(pts, p)
	}
	if at := feed(d, pts); at != 14 {
		t.Fatalf("dropped verdict at %d, want 14", at)
	}
	if b := d.Result(false); b.Reason != "dropped" {
		t.Fatalf("result = %+v", b)
	}
}

func TestGeneratorLimited(t *testing.T) {
	d := New(cfg())
	pts := healthyUntil(10)
	for s := 11; s <= 14; s++ {
		p := pt(s, float64(s), 100, 900, 0.5)
		p.CPU = 0.93
		pts = append(pts, p)
	}
	feed(d, pts)
	b := d.Result(false)
	if b.Verdict != model.BreakGeneratorLimited || b.GeneratorCPU < 0.9 {
		t.Fatalf("result = %+v", b)
	}
	if !strings.Contains(b.Message, "workers") {
		t.Fatalf("message = %q", b.Message)
	}
}

func TestNotReachedAndStopped(t *testing.T) {
	d := New(cfg())
	feed(d, healthyUntil(40))
	b := d.Result(false)
	if b.Verdict != model.BreakNotReached || b.Level != 40 || b.PeakRPS != 380 || b.Ceiling != 200 {
		t.Fatalf("not reached = %+v", b)
	}
	if d.ShouldStop() {
		t.Fatal("no verdict, nothing to stop")
	}
	b = d.Result(true)
	if b.Verdict != model.BreakStopped {
		t.Fatalf("stopped = %+v", b)
	}
}

func TestPartialDegradationIsNoted(t *testing.T) {
	d := New(cfg())
	pts := healthyUntil(10)
	pts = append(pts, pt(11, 11, 100, 50, 0.9), pt(12, 12, 100, 50, 0.9))
	feed(d, pts)
	b := d.Result(false)
	if b.Verdict != model.BreakNotReached || b.Reason != "errors" || b.AtS != 11 {
		t.Fatalf("result = %+v", b)
	}
}

func TestContinueKeepsRunning(t *testing.T) {
	c := cfg()
	c.Continue = true
	d := New(c)
	pts := healthyUntil(10)
	for s := 11; s <= 14; s++ {
		pts = append(pts, pt(s, float64(s), 100, 50, 0.9))
	}
	feed(d, pts)
	if !d.Done() || d.ShouldStop() {
		t.Fatalf("done=%v shouldStop=%v", d.Done(), d.ShouldStop())
	}
	if d.Observe(pt(15, 15, 100, 50, 0)) {
		t.Fatal("a second verdict after done")
	}
}

func TestOpenModelUnit(t *testing.T) {
	c := cfg()
	c.Unit = UnitIts
	d := New(c)
	pts := healthyUntil(10)
	for s := 11; s <= 14; s++ {
		pts = append(pts, pt(s, float64(s), 100, 50, 0.9))
	}
	feed(d, pts)
	b := d.Result(false)
	if b.Unit != UnitIts || !strings.Contains(b.Message, "it/s") {
		t.Fatalf("result = %+v", b)
	}
}

func TestPartialTailAndWindDownAreIgnored(t *testing.T) {
	d := New(cfg())
	feed(d, healthyUntil(20))
	// The tail of a run: 30 ms after the last tick, huge RPS, target already 0.
	d.Observe(model.MetricPoint{Elapsed: 20.03, TargetRate: 20, Requests: 2000, RPS: 60000, P95Ms: 1})
	d.Observe(model.MetricPoint{Elapsed: 21, TargetRate: 0, Requests: 5, RPS: 5, P95Ms: 1})
	b := d.Result(false)
	if b.Level != 20 || b.PeakRPS != 180 {
		t.Fatalf("tail distorted the result: %+v", b)
	}
}

// One second with a burst must not become the reported "best RPS".
func TestPeakRPSIsSmoothed(t *testing.T) {
	d := New(cfg())
	var pts []model.MetricPoint
	for s := 1; s <= 20; s++ {
		rps := 100.0
		if s == 12 {
			rps = 400 // a one-second burst
		}
		pts = append(pts, pt(s, 20, rps, 40, 0))
	}
	feed(d, pts)
	b := d.Result(false)
	if b.PeakRPS < 100 || b.PeakRPS > 160 {
		t.Fatalf("peak RPS = %.0f, want the 5 s average around 100-160, not the 400 burst", b.PeakRPS)
	}
	if b.RPS != 100 {
		t.Fatalf("RPS = %.0f, want 100", b.RPS)
	}
}
