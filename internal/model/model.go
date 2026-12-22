// Package model holds the JSON shapes shared by the REST API, the store,
// the runner and the web UI (web/src/api/types.ts mirrors this file).
//
// CONTRACT FILE. All durations in JSON are milliseconds (float) and all
// timestamps are RFC 3339.
package model

import "time"

// Test is a saved scenario definition.
type Test struct {
	ID        string     `json:"id"`
	Name      string     `json:"name"`
	YAML      string     `json:"yaml"`
	Files     []FileInfo `json:"files"` // attached data files (CSV)
	CreatedAt time.Time  `json:"created_at"`
	UpdatedAt time.Time  `json:"updated_at"`
	LastRun   *Run       `json:"last_run,omitempty"` // filled by ListTests only (Summary may be nil)
	// BaselineRunID is the reference run new runs are compared against
	// (empty = none). Cleared when that run is deleted.
	BaselineRunID string `json:"baseline_run_id,omitempty"`
}

// FileInfo describes a data file attached to a test. Scenario `data.file`
// refers to it by Name.
type FileInfo struct {
	Name string `json:"name"`
	Size int64  `json:"size"`
}

// RunStatus is the lifecycle state of a run.
type RunStatus string

const (
	RunQueued  RunStatus = "queued"
	RunRunning RunStatus = "running"
	RunPassed  RunStatus = "passed"  // finished, all thresholds passed
	RunFailed  RunStatus = "failed"  // finished, a threshold failed
	RunStopped RunStatus = "stopped" // stopped by user; partial results
	RunError   RunStatus = "error"   // could not run / crashed
)

// Finished reports whether the status is terminal.
func (s RunStatus) Finished() bool {
	return s == RunPassed || s == RunFailed || s == RunStopped || s == RunError
}

// Run is one execution of a test.
type Run struct {
	ID         string            `json:"id"`
	TestID     string            `json:"test_id"`
	TestName   string            `json:"test_name"`
	Status     RunStatus         `json:"status"`
	YAML       string            `json:"yaml"` // scenario frozen at start
	Workers    int               `json:"workers"`
	StartedAt  time.Time         `json:"started_at"`
	FinishedAt *time.Time        `json:"finished_at,omitempty"`
	Summary    *Summary          `json:"summary,omitempty"`
	Thresholds []ThresholdResult `json:"thresholds"`
	PeakCPU    float64           `json:"peak_cpu"` // 0..1, highest load-generator CPU seen
	Warnings   []string          `json:"warnings"` // e.g. high CPU, missing worker
	Error      string            `json:"error,omitempty"`
	Label      string            `json:"label"` // short tag, e.g. "v1.4.2" (<= 100 chars)
	Notes      string            `json:"notes"` // free text (<= 10k chars)
	// ScheduleID is the schedule that started the run ("" = started by
	// hand). It is set when the run is created and never changes; the
	// schedule may have been deleted since.
	ScheduleID string `json:"schedule_id,omitempty"`
	// Pinned protects the run from retention pruning (set by the user via
	// PATCH /api/runs/{id}). Deleting the run by hand still works.
	Pinned bool `json:"pinned,omitempty"`
	// StartedBy records who started the run: "admin" (master token),
	// "token:<name>", "schedule:<name>" or "" (auth disabled / unknown).
	StartedBy string `json:"started_by,omitempty"`
	// Environment is the environment the run was started in ("" for runs
	// from before environments existed). The run's YAML has its addresses.
	Environment string `json:"environment,omitempty"`
}

// Summary is an aggregate over a time window (whole run or one step).
type Summary struct {
	Requests  int64              `json:"requests"`
	Errors    int64              `json:"errors"`
	Dropped   int64              `json:"dropped"`
	ErrorRate float64            `json:"error_rate"` // fraction
	RPS       float64            `json:"rps"`
	MeanMs    float64            `json:"mean_ms"`
	P50Ms     float64            `json:"p50_ms"`
	P90Ms     float64            `json:"p90_ms"`
	P95Ms     float64            `json:"p95_ms"`
	P99Ms     float64            `json:"p99_ms"`
	MaxMs     float64            `json:"max_ms"`
	ByStep    map[string]Summary `json:"by_step,omitempty"`
	// Breakpoint is set on stress runs only.
	Breakpoint *Breakpoint `json:"breakpoint,omitempty"`
}

// ThresholdResult is a threshold and its evaluated outcome.
type ThresholdResult struct {
	Metric string  `json:"metric"`
	Op     string  `json:"op"`
	Value  float64 `json:"value"`
	Actual float64 `json:"actual"`
	Passed bool    `json:"passed"`
	// Baseline is the baseline run's value of the metric. Set only on
	// regression results (Metric "<name> vs baseline"); Value is then the
	// allowed limit derived from it.
	Baseline *float64 `json:"baseline,omitempty"`
}

// MetricPoint is one second of a run (live stream and stored time series).
type MetricPoint struct {
	T          time.Time `json:"t"`
	Elapsed    float64   `json:"elapsed"` // seconds since run start
	TargetRate float64   `json:"target"`  // target rps (open) or VUs (closed)
	Active     int64     `json:"active"`  // in-flight iterations
	Requests   int64     `json:"requests"`
	Errors     int64     `json:"errors"`
	Dropped    int64     `json:"dropped"`
	RPS        float64   `json:"rps"`
	ErrorRate  float64   `json:"error_rate"`
	MeanMs     float64   `json:"mean_ms"`
	P50Ms      float64   `json:"p50_ms"`
	P90Ms      float64   `json:"p90_ms,omitempty"` // 0 for points stored before it existed
	P95Ms      float64   `json:"p95_ms"`
	P99Ms      float64   `json:"p99_ms"`
	MaxMs      float64   `json:"max_ms"`
	CPU        float64   `json:"cpu"`     // 0..1, max across workers
	Workers    int       `json:"workers"` // connected workers this second
}

// ErrorSample is one failed request kept for diagnosis (bounded per run).
type ErrorSample struct {
	T       time.Time `json:"t"`
	Step    string    `json:"step"`
	Status  int       `json:"status"`
	Message string    `json:"message"`
}

// Worker is a load generator known to the master.
type Worker struct {
	ID       string    `json:"id"`
	Addr     string    `json:"addr"`
	State    string    `json:"state"` // idle, busy, lost
	RunID    string    `json:"run_id,omitempty"`
	CPU      float64   `json:"cpu"`
	LastSeen time.Time `json:"last_seen"`
	Version  string    `json:"version"`
}

// ValidateResult is returned by POST /api/validate.
type ValidateResult struct {
	Valid    bool     `json:"valid"`
	Errors   []string `json:"errors"` // "path: message"
	Model    string   `json:"model,omitempty"`
	Duration float64  `json:"duration_s,omitempty"`
	Steps    int      `json:"steps,omitempty"`
	// Warnings are problems that do not prevent a run, e.g. {{var}}
	// references no source defines ("path: message"). Always present.
	Warnings []string `json:"warnings"`
}

// ValidateRequest is the body of POST /api/validate. TestID (optional)
// lets the server read the header of the test's uploaded data file.
type ValidateRequest struct {
	YAML   string `json:"yaml"`
	TestID string `json:"test_id,omitempty"`
}

// TryRequest is the body of POST /api/tests/try: run one iteration of a
// (possibly unsaved) scenario. TestID (optional) lets the server use the
// test's uploaded data file (its first row supplies the {{vars}}).
type TryRequest struct {
	YAML   string `json:"yaml"`
	TestID string `json:"test_id,omitempty"`
	// Environment sends the request to this environment's addresses (""
	// = the default environment), like a run.
	Environment string `json:"environment,omitempty"`
}

// Try step states.
const (
	TryPassed = "passed"
	TryFailed = "failed"
	TryNotRun = "not_run"
)

// TryResult is the outcome of one trial iteration (POST /api/tests/try,
// `goloadtest try`).
type TryResult struct {
	// OK is true when every step ran and passed.
	OK         bool    `json:"ok"`
	DurationMs float64 `json:"duration_ms"`
	// Data is the CSV row used for {{vars}} (sensitive-looking values
	// masked); empty without data.
	Data map[string]string `json:"data"`
	// DataNote explains why no data row was used, if the scenario has a
	// data file that was not available.
	DataNote string    `json:"data_note,omitempty"`
	Steps    []TryStep `json:"steps"`
	Hints    []TryHint `json:"hints"`
}

// TryStep reports one step of a trial iteration (the login request of
// auth type login comes first, as step "auth:login").
type TryStep struct {
	Name string `json:"name"`
	// Kind is http, ws or login.
	Kind string `json:"kind"`
	// Index is the position in scenario steps (-1 for auth:login).
	Index int `json:"index"`
	// State is passed, failed or not_run.
	State          string      `json:"state"`
	Method         string      `json:"method,omitempty"`
	URL            string      `json:"url,omitempty"`
	RequestHeaders []TryHeader `json:"request_headers"`
	RequestBody    string      `json:"request_body,omitempty"`
	Status         int         `json:"status"`
	DurationMs     float64     `json:"duration_ms"`
	Bytes          int64       `json:"bytes"`
	// ResponseHeaders lists selected response headers (set-cookie: cookie
	// names only).
	ResponseHeaders []TryHeader `json:"response_headers"`
	// Body is the start of the response body (text only, capped).
	Body          string `json:"body,omitempty"`
	BodyTruncated bool   `json:"body_truncated,omitempty"`
	BodyBinary    bool   `json:"body_binary,omitempty"`
	// Location is the resolved redirect target of a final 3xx response
	// (one that was not followed).
	Location string `json:"location,omitempty"`
	// Redirects lists the redirects that were followed before the final
	// response, in order. URL is then the first request and FinalURL the
	// one that produced Status, the response headers and the body.
	Redirects []TryRedirect `json:"redirects,omitempty"`
	FinalURL  string        `json:"final_url,omitempty"`
	// CookiesSent names the cookies sent with the (final) request,
	// CookiesSet those its response stored in the virtual user's cookie
	// jar. Names only; values are never reported.
	CookiesSent []string       `json:"cookies_sent,omitempty"`
	CookiesSet  []string       `json:"cookies_set,omitempty"`
	Extracted   []TryExtract   `json:"extracted"`
	Assertions  []TryAssertion `json:"assertions"`
	// Messages are the per-message results of a ws step.
	Messages []TryMessage `json:"messages,omitempty"`
	Error    string       `json:"error,omitempty"`
}

// TryRedirect is one followed redirect of a trial step: the request that
// was answered with a 3xx and where it led. Cookies are names only.
type TryRedirect struct {
	Status      int      `json:"status"`
	Method      string   `json:"method"`
	URL         string   `json:"url"`
	Location    string   `json:"location"`
	CookiesSent []string `json:"cookies_sent,omitempty"`
	CookiesSet  []string `json:"cookies_set,omitempty"`
}

// TryHeader is one header (values of sensitive headers are masked).
type TryHeader struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

// TryExtract is the outcome of one extract.
type TryExtract struct {
	Var    string `json:"var"`
	Source string `json:"source"`
	Expr   string `json:"expr"`
	Value  string `json:"value,omitempty"` // truncated / masked
	OK     bool   `json:"ok"`
	Error  string `json:"error,omitempty"`
}

// TryAssertion is the outcome of one assertion.
type TryAssertion struct {
	Assertion string `json:"assertion"` // e.g. "status eq 200"
	Passed    bool   `json:"passed"`
	Message   string `json:"message,omitempty"`
}

// TryMessage is one ws message result ("<step>:<n>" or "<step>:hold").
type TryMessage struct {
	Name       string  `json:"name"`
	DurationMs float64 `json:"duration_ms"`
	Error      string  `json:"error,omitempty"`
}

// TryHint is a diagnosis computed from a trial iteration.
type TryHint struct {
	// Level is error, warning or info.
	Level string `json:"level"`
	// Step names the step the hint is about ("" = whole scenario).
	Step    string  `json:"step,omitempty"`
	Message string  `json:"message"`
	Fix     *TryFix `json:"fix,omitempty"`
}

// TryFix is a suggested scenario edit that a client can apply.
type TryFix struct {
	// Kind is base_url (set target.base_url to Value) or step_path (set
	// the path of steps[Step], or of auth.login when Step is -1).
	Kind  string `json:"kind"`
	Step  int    `json:"step"`
	Value string `json:"value"`
	// Label is a short button text, e.g. "Use https://www.example.com".
	Label string `json:"label"`
}

// StartRunRequest is the body of POST /api/tests/{id}/runs.
type StartRunRequest struct {
	Workers int    `json:"workers"` // 0 => 1 (local)
	Label   string `json:"label,omitempty"`
	Notes   string `json:"notes,omitempty"`
	// Load overrides the test's load for this run only (nil = the test's
	// own load). Applied to a copy of the scenario; the test is not
	// changed (same semantics as a schedule's or suite item's override).
	Load *LoadOverride `json:"load,omitempty"`
	// Environment runs the test against this environment's addresses (see
	// EnvironmentConfig); "" = the default environment. The API resolves
	// it and rewrites the scenario before Start; Start records the name.
	Environment string `json:"environment,omitempty"`
	// ScheduleID is set by the scheduler (never from a request body) and
	// recorded as Run.ScheduleID.
	ScheduleID string `json:"-"`
	// StartedBy is set by the API or scheduler (never from a request body)
	// and recorded as Run.StartedBy.
	StartedBy string `json:"-"`
}

// UpdateRunRequest is the body of PATCH /api/runs/{id}; nil = unchanged.
type UpdateRunRequest struct {
	Label  *string `json:"label,omitempty"`
	Notes  *string `json:"notes,omitempty"`
	Pinned *bool   `json:"pinned,omitempty"`
}

// ---- Reporting ----

// WindowKind selects the part of a run a report aggregates.
type WindowKind string

const (
	WindowFull   WindowKind = "full"   // whole run
	WindowSteady WindowKind = "steady" // without the initial ramp-up and a final ramp-down (from the scenario stages)
	WindowCustom WindowKind = "custom" // [From, To) seconds since run start
)

// Window is a resolved time range of a run, in seconds since start.
type Window struct {
	Kind WindowKind `json:"kind"`
	From float64    `json:"from"`
	To   float64    `json:"to"`
}

// RunReport is a run aggregated exactly (merged HDR histograms, never
// averaged percentiles) over a window. GET /api/runs/{id}/report.
type RunReport struct {
	Run        Run               `json:"run"`
	Window     Window            `json:"window"`
	Summary    Summary           `json:"summary"`            // over Window (incl. by_step)
	Thresholds []ThresholdResult `json:"thresholds"`         // re-evaluated over Window
	Baseline   *Comparison       `json:"baseline,omitempty"` // vs the test's baseline run, same window kind
	// Histogram is the latency distribution of Window (all steps), from the
	// merged HDR histograms; omitted when no snapshots were available.
	Histogram []HistBucket `json:"histogram,omitempty"`
}

// HistBucket is one bucket of a latency distribution: Count requests took
// [FromMs, ToMs) milliseconds. Buckets are log-spaced and ordered.
type HistBucket struct {
	FromMs float64 `json:"from_ms"`
	ToMs   float64 `json:"to_ms"`
	Count  int64   `json:"count"`
}

// Verdict classifies a metric change between a reference and a candidate.
type Verdict string

const (
	VerdictBetter Verdict = "better"
	VerdictSame   Verdict = "same"  // within tolerance
	VerdictWorse  Verdict = "worse" // regression
	VerdictNA     Verdict = "n/a"   // not comparable (e.g. zero reference)
)

// MetricDelta is one metric of a comparison. Delta is relative
// ((cand-ref)/ref) except for error_rate where it is absolute
// (percentage points as a fraction).
type MetricDelta struct {
	Metric    string  `json:"metric"` // p50_ms p90_ms p95_ms p99_ms max_ms mean_ms rps error_rate
	Reference float64 `json:"reference"`
	Candidate float64 `json:"candidate"`
	Delta     float64 `json:"delta"`
	Verdict   Verdict `json:"verdict"`
}

// Comparison compares a candidate run with a reference run.
type Comparison struct {
	ReferenceRunID string        `json:"reference_run_id"`
	CandidateRunID string        `json:"candidate_run_id"`
	Tolerance      float64       `json:"tolerance"` // relative, default 0.10; error_rate uses tolerance/10 absolute
	Metrics        []MetricDelta `json:"metrics"`
	Regression     bool          `json:"regression"` // any metric worse
	// ByStep compares steps present in both runs (same metrics).
	ByStep map[string][]MetricDelta `json:"by_step,omitempty"`
}

// CompareResult is GET /api/compare?runs=a,b,c&window=...&tolerance=...
// Runs[0] is the reference; Comparisons[i] compares Runs[i+1] to it.
type CompareResult struct {
	Runs        []RunReport  `json:"runs"`
	Comparisons []Comparison `json:"comparisons"`
}

// TrendPoint is one finished run of a test, aggregated over a window.
// GET /api/tests/{id}/trend?limit=&window= (oldest first).
type TrendPoint struct {
	RunID      string    `json:"run_id"`
	StartedAt  time.Time `json:"started_at"`
	Label      string    `json:"label"`
	Status     RunStatus `json:"status"`
	Workers    int       `json:"workers"`
	Summary    Summary   `json:"summary"` // without by_step
	IsBaseline bool      `json:"is_baseline"`
}

// CapacityReport is GET /api/reports/capacity: finished runs of a date
// range with the numbers a capacity view needs. Newest first.
type CapacityReport struct {
	From time.Time     `json:"from"`
	To   time.Time     `json:"to"`
	Runs []CapacityRun `json:"runs"`
	// Truncated: more runs matched than the report returns (the oldest
	// were left out).
	Truncated bool `json:"truncated,omitempty"`
}

// CapacityRun is one row of a CapacityReport.
type CapacityRun struct {
	ID         string     `json:"id"`
	TestID     string     `json:"test_id"`
	TestName   string     `json:"test_name"`
	Status     RunStatus  `json:"status"`
	Label      string     `json:"label,omitempty"`
	StartedAt  time.Time  `json:"started_at"`
	FinishedAt *time.Time `json:"finished_at,omitempty"`
	DurationS  float64    `json:"duration_s"`
	Workers    int        `json:"workers"`
	// Host is the lower-case host of the scenario's target.base_url ("" if
	// the scenario does not parse).
	Host string `json:"host"`
	// LoadModel is "open" or "closed".
	LoadModel string `json:"load_model"`
	// PeakVUs is the most concurrent virtual users (closed model) or
	// in-flight iterations (open model) in any second of the run.
	PeakVUs int64 `json:"peak_vus"`
	// PeakRPS is the highest requests per second in a full second.
	PeakRPS float64 `json:"peak_rps"`
	// Summary is the whole-run summary with by_step; nil for runs that
	// recorded nothing.
	Summary *Summary `json:"summary,omitempty"`
}

// Overview is GET /api/reports/overview: the reporting dashboard.
type Overview struct {
	Since      time.Time    `json:"since"` // ?days= window start (default 30 days)
	Runs       int          `json:"runs"`
	Passed     int          `json:"passed"`
	Failed     int          `json:"failed"`
	Errored    int          `json:"errored"` // error + stopped
	Requests   int64        `json:"requests"`
	Tests      []TestHealth `json:"tests"`
	RecentRuns []Run        `json:"recent_runs"` // newest first, max 10, summaries without by_step
	RunsPerDay []DayCount   `json:"runs_per_day"`
}

// TestHealth is one row of the overview: a test's latest run vs baseline.
type TestHealth struct {
	TestID    string      `json:"test_id"`
	TestName  string      `json:"test_name"`
	LatestRun *Run        `json:"latest_run,omitempty"`
	Baseline  *Comparison `json:"baseline,omitempty"` // latest vs baseline (whole run)
	PassRate  float64     `json:"pass_rate"`          // passed / finished runs in the period
	RunCount  int         `json:"run_count"`
}

// DayCount is runs started on one UTC day, by outcome.
type DayCount struct {
	Day    string `json:"day"` // YYYY-MM-DD
	Passed int    `json:"passed"`
	Failed int    `json:"failed"`
	Other  int    `json:"other"`
}

// APIError is the body of every non-2xx response.
type APIError struct {
	Error   string   `json:"error"`
	Details []string `json:"details,omitempty"`
}

// ---- Live statistics (Locust-style live tables) ----

// LiveStats is sent on the run stream as `event: stats` once per second
// (and once right after subscribing) while a run is active. It is not
// stored per second; only the final error groups are persisted.
type LiveStats struct {
	Elapsed float64 `json:"elapsed"` // seconds since run start
	// Total is cumulative since the start of the run (by_step filled):
	// the live per-endpoint table. Percentiles come from merged HDR
	// histograms.
	Total Summary `json:"total"`
	// Current is the last one-second interval (by_step filled).
	Current Summary `json:"current"`
	// Errors groups every failed request so far (not just the sampled
	// ones), most frequent first, at most MaxErrorGroups entries; further
	// distinct errors are counted in a final group with Message
	// ErrorGroupOther.
	Errors []ErrorGroup `json:"errors"`
}

// ErrorGroup counts failed requests with the same step, status and
// (normalized) message.
type ErrorGroup struct {
	Step   string `json:"step"`
	Status int    `json:"status"` // 0 = transport error / timeout
	// Message is the normalized message: request-specific parts (IDs,
	// URL values, timestamps, ephemeral ports) replaced by placeholders
	// such as {n}, {uuid}, {id}, {v}, {ts}, {port} (see
	// metrics.NormalizeErrorMessage).
	Message string `json:"message"`
	// Sample is the first raw message seen for the group (cut to 300
	// runes); it may equal Message. Empty in groups stored before
	// normalization existed.
	Sample string    `json:"sample,omitempty"`
	Count  int64     `json:"count"`
	First  time.Time `json:"first"`
	Last   time.Time `json:"last"`
}

// MaxErrorGroups caps the distinct error groups tracked per run.
const MaxErrorGroups = 100

// ErrorGroupOther is the Message of the overflow group.
const ErrorGroupOther = "(other errors)"

// ---- Schedules ----

// ScheduleKind selects how a schedule fires.
type ScheduleKind string

const (
	// ScheduleOnce fires once at ScheduleSpec.At, then disables itself.
	ScheduleOnce ScheduleKind = "once"
	// ScheduleRecurring fires at every time matching ScheduleSpec.Cron.
	ScheduleRecurring ScheduleKind = "recurring"
)

// OverlapPolicy decides what a schedule does when it fires while another
// run is active on the server.
type OverlapPolicy string

const (
	// OverlapSkip (default) skips the occurrence (last_status skipped).
	OverlapSkip OverlapPolicy = "skip"
	// OverlapQueue waits until no run is active, at most
	// ScheduleSpec.QueueTimeoutMs, then starts the run or skips it.
	OverlapQueue OverlapPolicy = "queue"
)

// Load override modes (LoadOverride.Mode).
const (
	// LoadScale keeps the scenario's stage shape and model and scales
	// every stage target so the peak equals Users (closed) or Rate (open).
	LoadScale = "scale"
	// LoadProfile replaces the stages with ramp-up, hold and an optional
	// ramp-down to 0; Users selects the closed model, Rate the open one.
	LoadProfile = "profile"
	// LoadStress ramps the load linearly from From to the ceiling (Users or
	// Rate) over WindowMs and stops the run when the target breaks: see
	// StressSpec and Breakpoint. Single runs only (not schedules or suites).
	LoadStress = "stress"
)

// LoadOverride changes the load of a scheduled run. Exactly one of Users
// and Rate is set. The stored test is never modified: the override is
// applied to a copy of the scenario when the schedule fires.
type LoadOverride struct {
	Mode       string  `json:"mode"`                   // scale | profile | stress
	Users      int     `json:"users,omitempty"`        // peak virtual users (closed model); stress: ceiling
	Rate       int     `json:"rate,omitempty"`         // peak iterations per second (open model); stress: ceiling
	RampUpMs   float64 `json:"ramp_up_ms,omitempty"`   // profile: 0 = start at full load
	HoldMs     float64 `json:"hold_ms,omitempty"`      // profile: required (> 0)
	RampDownMs float64 `json:"ramp_down_ms,omitempty"` // profile: 0 = stop at full load
	// Stress mode only. From is the starting level (VUs or it/s, default 1),
	// WindowMs the time over which the load rises to the ceiling.
	From     int         `json:"from,omitempty"`
	WindowMs float64     `json:"window_ms,omitempty"`
	Stress   *StressSpec `json:"stress,omitempty"` // nil = defaults
}

// StressSpec tunes what counts as "the target broke" in a stress run. Zero
// values mean the default; the defaults are in package stress.
type StressSpec struct {
	// ErrorRate is the error fraction (0..1) at or above which a second is
	// unhealthy. Default 0.05.
	ErrorRate float64 `json:"error_rate,omitempty"`
	// P95Factor: a second is unhealthy when its p95 is at least this many
	// times the warm-up p95 (and at least 200 ms). Default 5.
	P95Factor float64 `json:"p95_factor,omitempty"`
	// P95Ms is an optional absolute p95 (milliseconds) that also marks a
	// second unhealthy. 0 = not used.
	P95Ms float64 `json:"p95_ms,omitempty"`
	// SustainS is the number of consecutive unhealthy seconds that make the
	// break. Default 10.
	SustainS int `json:"sustain_s,omitempty"`
	// WarmupS is the time at the start used to learn the normal p95; no
	// break is declared before it ends. Default 30.
	WarmupS int `json:"warmup_s,omitempty"`
	// Continue keeps the run going after a break (default: stop it).
	Continue bool `json:"continue,omitempty"`
}

// Breakpoint verdicts.
const (
	BreakBroke            = "broke"             // the target broke at Level
	BreakNotReached       = "not_reached"       // no break up to the ceiling
	BreakGeneratorLimited = "generator_limited" // the load generator saturated first
	BreakStopped          = "stopped"           // the run was stopped before a verdict
)

// Breakpoint is the result of a stress run (Summary.Breakpoint).
type Breakpoint struct {
	Verdict string `json:"verdict"`
	// Reason is what broke: errors | latency | stalled | dropped ("" unless
	// Verdict is broke or generator_limited).
	Reason string  `json:"reason,omitempty"`
	AtS    float64 `json:"at_s,omitempty"` // second the degradation began
	// Level is the load (VUs or it/s, see Unit) of the last healthy second
	// before the break, with the RPS and p95 measured then.
	Level   float64 `json:"level"`
	Unit    string  `json:"unit"` // vus | its
	RPS     float64 `json:"rps"`
	P95Ms   float64 `json:"p95_ms"`
	PeakRPS float64 `json:"peak_rps"` // best RPS seen in a healthy second
	// BaselineP95Ms is the warm-up p95 the latency rule is relative to.
	BaselineP95Ms float64 `json:"baseline_p95_ms,omitempty"`
	ErrorRate     float64 `json:"error_rate,omitempty"`    // at the break
	BreachP95Ms   float64 `json:"breach_p95_ms,omitempty"` // at the break
	GeneratorCPU  float64 `json:"generator_cpu,omitempty"` // 0..1 at the break
	Ceiling       float64 `json:"ceiling"`
	Message       string  `json:"message"`
}

// ScheduleSpec is the user-editable part of a schedule.
type ScheduleSpec struct {
	// TestID is the test a run is started for. Exactly one of TestID and
	// SuiteID is set.
	TestID string `json:"test_id,omitempty"`
	// SuiteID is the test suite a suite run is started for. A suite
	// schedule has no Load and no Workers: the suite items carry their own.
	SuiteID string       `json:"suite_id,omitempty"`
	Name    string       `json:"name"`
	Kind    ScheduleKind `json:"kind"`
	// At is the local wall-clock time of a once schedule in Timezone,
	// "YYYY-MM-DDTHH:MM".
	At string `json:"at,omitempty"`
	// Cron is the 5-field cron expression of a recurring schedule
	// (minute hour day-of-month month day-of-week), evaluated in Timezone.
	Cron string `json:"cron,omitempty"`
	// Timezone is an IANA name such as Europe/Istanbul (default UTC).
	Timezone string        `json:"timezone"`
	Load     *LoadOverride `json:"load,omitempty"` // nil = scenario load as is
	Workers  int           `json:"workers"`        // 0 => 1 (local)
	Label    string        `json:"label"`          // run label; "" = "scheduled: <name>"
	Notes    string        `json:"notes"`          // copied to the run
	Overlap  OverlapPolicy `json:"overlap"`        // default skip
	// QueueTimeoutMs bounds the wait of the queue policy (default 30 min).
	QueueTimeoutMs int64 `json:"queue_timeout_ms,omitempty"`
}

// Schedule status values (Schedule.LastStatus).
const (
	ScheduleStarted = "started" // a run was started (LastRunID)
	ScheduleQueued  = "queued"  // waiting for active runs to finish
	ScheduleSkipped = "skipped" // another run was active
	ScheduleMissed  = "missed"  // the server was not running at fire time
	ScheduleError   = "error"   // the run could not be started (LastMessage)
)

// Schedule starts runs of a test (or suite runs of a test suite) at
// planned times. GET /api/schedules. LastRunID is a run ID, or a suite
// run ID for a suite schedule.
type Schedule struct {
	ID string `json:"id"`
	ScheduleSpec
	TestName  string    `json:"test_name"`            // filled on read; "" for a suite schedule
	SuiteName string    `json:"suite_name,omitempty"` // filled on read; suite schedules only
	Enabled   bool      `json:"enabled"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
	// NextRunAt is the next fire time (nil when disabled or done).
	NextRunAt *time.Time `json:"next_run_at,omitempty"`
	// LastRunAt is the due time of the last occurrence handled (started,
	// queued, skipped, missed or error) or the time of a run-now.
	LastRunAt   *time.Time `json:"last_run_at,omitempty"`
	LastRunID   string     `json:"last_run_id,omitempty"`
	LastStatus  string     `json:"last_status,omitempty"`
	LastMessage string     `json:"last_message,omitempty"`
}

// ScheduleRequest is the body of POST /api/schedules and
// PUT /api/schedules/{id}. Enabled defaults to true.
type ScheduleRequest struct {
	ScheduleSpec
	Enabled *bool `json:"enabled,omitempty"`
}

// SchedulePreviewRequest is the body of POST /api/schedules/preview.
type SchedulePreviewRequest struct {
	Kind     ScheduleKind `json:"kind"`
	At       string       `json:"at,omitempty"`
	Cron     string       `json:"cron,omitempty"`
	Timezone string       `json:"timezone"`
	Count    int          `json:"count,omitempty"` // default 5, max 50
}

// SchedulePreview lists upcoming fire times (RFC 3339 instants) or the
// validation problems of the definition.
type SchedulePreview struct {
	Valid  bool        `json:"valid"`
	Errors []string    `json:"errors"`
	Times  []time.Time `json:"times"`
}

// ---- Test suites ----

// SuiteMode is how a suite runs its tests.
type SuiteMode string

const (
	// SuiteSequential runs the tests one after another, in order.
	SuiteSequential SuiteMode = "sequential"
	// SuiteParallel starts every test at once.
	SuiteParallel SuiteMode = "parallel"
)

// Suite item states (SuiteRunItem.Status). A started item takes the
// status of its run (RunStatus values); the two below are suite-only.
const (
	SuiteItemPending = "pending" // not started yet
	SuiteItemSkipped = "skipped" // never started (suite stopped or an earlier test failed)
)

// SuiteItem is one test case of a suite.
type SuiteItem struct {
	TestID string `json:"test_id"`
	// TestName is filled on read; empty when the test has been deleted
	// (the item is then skipped when the suite runs).
	TestName string `json:"test_name"`
	// Workers for this test's run (0 = 1, local).
	Workers int `json:"workers"`
	// Load overrides the test's load for this item (nil = the test's own
	// load). Applied to a copy of the scenario; the test is not changed.
	Load *LoadOverride `json:"load,omitempty"`
}

// Suite is an ordered group of saved tests that run together.
type Suite struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	Description string    `json:"description"`
	Mode        SuiteMode `json:"mode"`
	// StopOnFailure (sequential only): when a test fails or errors, the
	// remaining tests are skipped.
	StopOnFailure bool `json:"stop_on_failure"`
	// GapMs (sequential only) is the pause between two tests.
	GapMs     int64       `json:"gap_ms"`
	Items     []SuiteItem `json:"items"`
	CreatedAt time.Time   `json:"created_at"`
	UpdatedAt time.Time   `json:"updated_at"`
	// LastRun is filled by list endpoints.
	LastRun *SuiteRun `json:"last_run,omitempty"`
}

// SuiteRequest is the body of POST /api/suites and PUT /api/suites/{id}.
type SuiteRequest struct {
	Name          string      `json:"name"`
	Description   string      `json:"description"`
	Mode          SuiteMode   `json:"mode"` // "" = sequential
	StopOnFailure bool        `json:"stop_on_failure"`
	GapMs         int64       `json:"gap_ms"`
	Items         []SuiteItem `json:"items"` // TestID, Workers and Load are read
}

// StartSuiteRequest is the body of POST /api/suites/{id}/runs.
type StartSuiteRequest struct {
	// Label is given to the suite run and to each test run it starts.
	Label string `json:"label,omitempty"`
	// StartedBy is set by the API or scheduler (never from a request body)
	// and recorded as SuiteRun.StartedBy; its item runs inherit it.
	StartedBy string `json:"-"`
}

// SuiteRunItem is the state of one test case within a suite run.
type SuiteRunItem struct {
	TestID   string `json:"test_id"`
	TestName string `json:"test_name"`
	Workers  int    `json:"workers"`
	// Load is the item's load override (nil = the test's own load).
	Load *LoadOverride `json:"load,omitempty"`
	// RunID is the run started for this item ("" until started, or if it
	// could not start).
	RunID string `json:"run_id,omitempty"`
	// Status is pending, skipped or the run's status.
	Status     string     `json:"status"`
	Error      string     `json:"error,omitempty"`
	StartedAt  *time.Time `json:"started_at,omitempty"`
	FinishedAt *time.Time `json:"finished_at,omitempty"`
	// Summary is copied from the run when it finishes (without by_step).
	Summary *Summary `json:"summary,omitempty"`
}

// SuiteRun is one execution of a suite. Its Status is queued/running
// while active, then passed (every test passed), failed (a test failed,
// errored or was skipped after a failure), stopped (by the user) or error
// (interrupted, e.g. by a server restart).
type SuiteRun struct {
	ID            string         `json:"id"`
	SuiteID       string         `json:"suite_id"`
	SuiteName     string         `json:"suite_name"`
	Status        RunStatus      `json:"status"`
	Mode          SuiteMode      `json:"mode"`
	StopOnFailure bool           `json:"stop_on_failure"`
	GapMs         int64          `json:"gap_ms"`
	Label         string         `json:"label"`
	StartedAt     time.Time      `json:"started_at"`
	FinishedAt    *time.Time     `json:"finished_at,omitempty"`
	Items         []SuiteRunItem `json:"items"`
	Error         string         `json:"error,omitempty"`
	// StartedBy records who started the suite run (see Run.StartedBy).
	StartedBy string `json:"started_by,omitempty"`
}

// ---- Notifications ---------------------------------------------------------

// Notification channel kinds.
const (
	// NotifySlack posts {"text": ...} to a Slack incoming webhook.
	NotifySlack = "slack"
	// NotifyWebhook posts a JSON event document to any HTTP endpoint.
	NotifyWebhook = "webhook"
	// NotifySlackApp posts through a Slack app (bot token and channel id)
	// and attaches the run's HTML report as a file.
	NotifySlackApp = "slack_app"
)

// Notification events a channel can subscribe to.
const (
	// EventRunFinished fires when a run reaches a final status (passed,
	// failed, stopped or error), including runs started by a suite.
	EventRunFinished = "run_finished"
	// EventSuiteFinished fires when a suite run reaches a final status.
	EventSuiteFinished = "suite_finished"
)

// NotificationChannel is a destination for finish notifications. URL is a
// secret (a Slack webhook URL grants posting rights): it is only held by
// the stores and the notifier. API responses use NotificationView, which
// carries a masked form instead.
type NotificationChannel struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	// Kind is NotifySlack, NotifyWebhook or NotifySlackApp.
	Kind string `json:"kind"`
	// URL is the channel's secret destination: the webhook URL, or for
	// NotifySlackApp the encoded channel id and bot token (see
	// notify.SlackAppURL).
	URL string `json:"url"`
	// Events lists the subscribed events (EventRunFinished,
	// EventSuiteFinished).
	Events []string `json:"events"`
	// OnlyFailures limits notifications to failed or errored runs
	// (stopped is not a failure).
	OnlyFailures bool      `json:"only_failures"`
	Enabled      bool      `json:"enabled"`
	CreatedAt    time.Time `json:"created_at"`
	UpdatedAt    time.Time `json:"updated_at"`
}

// NotificationView is the API representation of a NotificationChannel:
// the URL is never returned, only URLMasked.
type NotificationView struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Kind      string `json:"kind"`
	URLMasked string `json:"url_masked"`
	// SlackChannel is the Slack channel id of a NotifySlackApp channel.
	SlackChannel string    `json:"slack_channel,omitempty"`
	Events       []string  `json:"events"`
	OnlyFailures bool      `json:"only_failures"`
	Enabled      bool      `json:"enabled"`
	CreatedAt    time.Time `json:"created_at"`
	UpdatedAt    time.Time `json:"updated_at"`
}

// NotificationRequest is the body of POST /api/notifications and
// PUT /api/notifications/{id}. On update an empty URL keeps the stored one.
// Enabled defaults to true on create and keeps the stored value on update
// when omitted.
type NotificationRequest struct {
	Name string `json:"name"`
	Kind string `json:"kind"`
	URL  string `json:"url"`
	// SlackChannel and SlackToken configure a NotifySlackApp channel (URL
	// is not used). On update an empty token keeps the stored one.
	SlackChannel string   `json:"slack_channel,omitempty"`
	SlackToken   string   `json:"slack_token,omitempty"`
	Events       []string `json:"events"`
	OnlyFailures bool     `json:"only_failures"`
	Enabled      *bool    `json:"enabled,omitempty"`
}
