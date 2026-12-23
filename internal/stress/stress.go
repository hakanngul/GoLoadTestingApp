// Package stress finds the load at which a target breaks.
//
// A stress run raises the load steadily; a Detector watches the per-second
// metric points of the run and decides when the target stopped coping: too
// many errors, latency far above what it was at low load, no answers at all
// or iterations that cannot start any more. The load of the last healthy
// second before that is the breakpoint.
package stress

import (
	"fmt"
	"slices"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
)

// Defaults for the zero values of model.StressSpec.
const (
	DefaultErrorRate = 0.05
	DefaultP95Factor = 5.0
	DefaultSustain   = 10 // seconds
	DefaultWarmup    = 30 // seconds
	// LatencyFloorMs is the lowest p95 that can count as "slow": a 3 ms
	// endpoint going to 15 ms did not break.
	LatencyFloorMs = 200.0
	// GeneratorCPU is the load generator CPU (0..1) from which a break is
	// attributed to the generator, not the target.
	GeneratorCPU = 0.8
	// SmoothS is how many seconds the RPS and p95 of the result are averaged
	// over. A single second is noisy (a second can hold two request waves or
	// none), and a one-second peak would overstate what the target sustained.
	SmoothS = 5
)

// Units of Breakpoint.Level.
const (
	UnitVUs = "vus"
	UnitIts = "its"
)

// Config is a resolved StressSpec.
type Config struct {
	ErrorRate float64
	P95Factor float64
	P95Ms     float64 // 0 = unused
	Sustain   int     // consecutive unhealthy seconds
	Warmup    int     // seconds
	Continue  bool    // keep running after a break
	Unit      string  // vus | its
	Ceiling   float64
}

// NewConfig applies the defaults to spec (nil = all defaults).
func NewConfig(spec *model.StressSpec, unit string, ceiling float64) Config {
	c := Config{
		ErrorRate: DefaultErrorRate,
		P95Factor: DefaultP95Factor,
		Sustain:   DefaultSustain,
		Warmup:    DefaultWarmup,
		Unit:      unit,
		Ceiling:   ceiling,
	}
	if spec == nil {
		return c
	}
	if spec.ErrorRate > 0 {
		c.ErrorRate = spec.ErrorRate
	}
	if spec.P95Factor > 0 {
		c.P95Factor = spec.P95Factor
	}
	c.P95Ms = spec.P95Ms
	if spec.SustainS > 0 {
		c.Sustain = spec.SustainS
	}
	if spec.WarmupS > 0 {
		c.Warmup = spec.WarmupS
	}
	c.Continue = spec.Continue
	return c
}

// Validate reports problems with a StressSpec as "path: message" details.
func Validate(spec *model.StressSpec) []string {
	if spec == nil {
		return nil
	}
	var d []string
	add := func(f string, a ...any) { d = append(d, fmt.Sprintf(f, a...)) }
	if spec.ErrorRate < 0 || spec.ErrorRate > 1 {
		add("load.stress.error_rate: must be between 0 and 1 (a fraction, 0.05 = 5%%)")
	}
	if spec.P95Factor < 0 || (spec.P95Factor > 0 && spec.P95Factor < 1) {
		add("load.stress.p95_factor: must be at least 1")
	}
	if spec.P95Ms < 0 {
		add("load.stress.p95_ms: must not be negative")
	}
	if spec.SustainS < 0 || spec.SustainS > 600 {
		add("load.stress.sustain_s: must be between 1 and 600")
	}
	if spec.WarmupS < 0 || spec.WarmupS > 3600 {
		add("load.stress.warmup_s: must be between 0 and 3600")
	}
	return d
}

// Detector decides, second by second, whether the target has broken. It is
// not safe for concurrent use; the runner calls it from one goroutine.
type Detector struct {
	cfg Config

	warm     []float64 // p95 (ms) of warm-up seconds that had traffic
	baseline float64   // median of warm; 0 until the warm-up ended

	lastHealthy *model.MetricPoint
	peakRPS     float64 // best smoothed RPS of a healthy second

	recentRPS []float64 // the last SmoothS points (any health)
	recentP95 []float64

	streak     int
	streakFrom float64 // elapsed of the first unhealthy second of the streak
	reason     string
	breach     model.MetricPoint // the worst-known point of the streak (last)
	maxCPU     float64

	last   float64 // Elapsed of the last point taken
	done   bool
	result model.Breakpoint
}

// minGap is the least time between two points. A shorter one is the partial
// tail a run emits when it ends: its rate is noise and its target is already
// winding down, so it is ignored.
const minGap = 0.5

// New returns a Detector for cfg.
func New(cfg Config) *Detector { return &Detector{cfg: cfg} }

// Config returns the resolved configuration.
func (d *Detector) Config() Config { return d.cfg }

// Done reports whether a verdict (broke or generator_limited) was reached.
func (d *Detector) Done() bool { return d.done }

// ShouldStop reports whether the run should stop now: a verdict was reached
// and the spec did not ask to continue.
func (d *Detector) ShouldStop() bool { return d.done && !d.cfg.Continue }

// Observe feeds one per-second point and reports whether a verdict was
// reached by this point.
func (d *Detector) Observe(p model.MetricPoint) bool {
	if d.done || p.Elapsed-d.last < minGap || p.TargetRate <= 0 {
		return false
	}
	d.last = p.Elapsed
	d.recentRPS = pushRecent(d.recentRPS, p.RPS)
	if p.Requests > 0 {
		d.recentP95 = pushRecent(d.recentP95, p.P95Ms)
	}
	warming := p.Elapsed <= float64(d.cfg.Warmup)
	if warming {
		if p.Requests > 0 {
			d.warm = append(d.warm, p.P95Ms)
		}
		if p.Requests > 0 && p.ErrorRate < d.cfg.ErrorRate {
			d.healthy(p)
		}
		return false
	}
	if d.baseline == 0 && len(d.warm) > 0 {
		d.baseline = median(d.warm)
	}

	reason := d.unhealthy(p)
	if reason == "" {
		d.streak = 0
		d.healthy(p)
		return false
	}
	if d.streak == 0 {
		d.streakFrom = p.Elapsed
		d.reason = reason
		d.maxCPU = 0
	}
	d.streak++
	d.breach = p
	d.maxCPU = max(d.maxCPU, p.CPU)
	if d.streak < d.cfg.Sustain {
		return false
	}
	d.done = true
	d.result = d.verdict()
	return true
}

// unhealthy returns why the second p is unhealthy, "" when it is healthy.
func (d *Detector) unhealthy(p model.MetricPoint) string {
	switch {
	case p.Requests > 0 && p.ErrorRate >= d.cfg.ErrorRate:
		return "errors"
	case p.Requests > 0 && d.slow(p.P95Ms):
		return "latency"
	case p.Requests == 0 && p.TargetRate > 0:
		return "stalled"
	case p.Dropped > 0:
		return "dropped"
	}
	return ""
}

func (d *Detector) slow(p95 float64) bool {
	if d.cfg.P95Ms > 0 && p95 >= d.cfg.P95Ms {
		return true
	}
	return d.baseline > 0 && p95 >= max(d.baseline*d.cfg.P95Factor, LatencyFloorMs)
}

// healthy records p as the latest healthy second. Its RPS and p95 are
// replaced by the average and the median of the last SmoothS seconds.
func (d *Detector) healthy(p model.MetricPoint) {
	cp := p
	cp.RPS = mean(d.recentRPS)
	if len(d.recentP95) > 0 {
		cp.P95Ms = median(d.recentP95)
	}
	d.lastHealthy = &cp
	d.peakRPS = max(d.peakRPS, cp.RPS)
}

func pushRecent(v []float64, x float64) []float64 {
	v = append(v, x)
	if len(v) > SmoothS {
		v = v[len(v)-SmoothS:]
	}
	return v
}

func mean(v []float64) float64 {
	if len(v) == 0 {
		return 0
	}
	var sum float64
	for _, x := range v {
		sum += x
	}
	return sum / float64(len(v))
}

// verdict builds the result of a decided break.
func (d *Detector) verdict() model.Breakpoint {
	b := d.base()
	b.Reason = d.reason
	b.AtS = d.streakFrom
	b.ErrorRate = d.breach.ErrorRate
	b.BreachP95Ms = d.breach.P95Ms
	b.GeneratorCPU = d.maxCPU
	if d.maxCPU >= GeneratorCPU {
		b.Verdict = model.BreakGeneratorLimited
		b.Message = fmt.Sprintf("The load generator reached %.0f%% CPU at %s: the limit measured here may be the generator's, not the target's. Add workers and run again.",
			d.maxCPU*100, d.levelText(b))
		return b
	}
	b.Verdict = model.BreakBroke
	b.Message = fmt.Sprintf("The target broke after %s (%s). Last healthy second: %s, %.1f req/s, p95 %.0f ms.",
		d.levelText(b), reasonText(d.reason), d.levelText(b), b.RPS, b.P95Ms)
	return b
}

// base fills the fields shared by every verdict.
func (d *Detector) base() model.Breakpoint {
	b := model.Breakpoint{
		Unit:          d.cfg.Unit,
		PeakRPS:       d.peakRPS,
		BaselineP95Ms: d.baseline,
		Ceiling:       d.cfg.Ceiling,
	}
	if d.lastHealthy != nil {
		b.Level = d.lastHealthy.TargetRate
		b.RPS = d.lastHealthy.RPS
		b.P95Ms = d.lastHealthy.P95Ms
	}
	return b
}

func (d *Detector) levelText(b model.Breakpoint) string {
	unit := "VUs"
	if d.cfg.Unit == UnitIts {
		unit = "it/s"
	}
	return fmt.Sprintf("%.0f %s", b.Level, unit)
}

func reasonText(r string) string {
	switch r {
	case "errors":
		return "error rate"
	case "latency":
		return "latency"
	case "stalled":
		return "no responses"
	case "dropped":
		return "iterations could not start"
	}
	return r
}

// Result returns the outcome. Call it when the run has ended: stopped is
// true when the run was stopped by hand before the detector decided.
func (d *Detector) Result(stopped bool) model.Breakpoint {
	if d.done {
		return d.result
	}
	b := d.base()
	switch {
	case stopped:
		b.Verdict = model.BreakStopped
		b.Message = fmt.Sprintf("The run was stopped before the target broke. Highest healthy load seen: %s, best %.1f req/s.", d.levelText(b), b.PeakRPS)
	default:
		b.Verdict = model.BreakNotReached
		b.Message = fmt.Sprintf("The target did not break up to the ceiling of %.0f %s. Raise the ceiling or lengthen the window and run again. Best healthy rate: %.1f req/s.",
			b.Ceiling, unitName(d.cfg.Unit), b.PeakRPS)
		if d.streak > 0 {
			b.Reason = d.reason
			b.AtS = d.streakFrom
			b.Message += fmt.Sprintf(" Degradation (%s) began at %.0f s but did not last %d s.", reasonText(d.reason), d.streakFrom, d.cfg.Sustain)
		}
	}
	return b
}

func unitName(u string) string {
	if u == UnitIts {
		return "it/s"
	}
	return "VUs"
}

func median(v []float64) float64 {
	s := slices.Clone(v)
	slices.Sort(s)
	n := len(s)
	if n%2 == 1 {
		return s[n/2]
	}
	return (s[n/2-1] + s[n/2]) / 2
}
