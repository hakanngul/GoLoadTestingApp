package api

import (
	"archive/zip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/hakanngul/GoLoadTestingApp/internal/environ"
	"github.com/hakanngul/GoLoadTestingApp/internal/model"
	"github.com/hakanngul/GoLoadTestingApp/internal/scenario"
	"github.com/hakanngul/GoLoadTestingApp/internal/secret"
	"github.com/hakanngul/GoLoadTestingApp/internal/store"
	"github.com/hakanngul/GoLoadTestingApp/internal/suite"
)

// Data cleanup and export (superadmin only; see docs/cleanup-api.md).
//
// Deletions reuse the paths of the single-item routes so side effects stay
// the same: runs are deleted like DELETE /api/runs/{id} (cached reports are
// forgotten), suites through the suite service (which refuses a suite with
// an active run), schedules through the scheduler (which wakes up), API
// tokens like DELETE /api/tokens/{id} (the token cache forgets them) and
// tests like DELETE /api/tests/{id}. Active items are never deleted.

var errNoCleanupStore = &httpError{status: http.StatusServiceUnavailable, msg: "this store does not support data cleanup"}

// errResetDisabled answers a reset request on a server started without
// -allow-reset.
var errResetDisabled = &httpError{status: http.StatusForbidden,
	msg: "full reset is disabled on this server; start it with GOLOAD_ALLOW_RESET=1"}

const (
	// estBytesPerRunSecond is the storage estimate of one second of run
	// (about 4 KiB, see the README Retention section).
	estBytesPerRunSecond = 4096
	// cleanupListLimit caps the runs listed in a cleanup response.
	cleanupListLimit = 200
	// topTestsLimit is the number of tests in the summary's top_tests.
	topTestsLimit = 10
	// bigLimit is a list limit meaning "everything" for the suite-run list.
	bigLimit = 1 << 30
)

// ---- request and response bodies --------------------------------------------

type cleanupRequest struct {
	DryRun    bool              `json:"dry_run"`
	Runs      *cleanupRuns      `json:"runs"`
	Tests     *cleanupIDs       `json:"tests"`
	Suites    *cleanupIDs       `json:"suites"`
	SuiteRuns *cleanupSuiteRuns `json:"suite_runs"`
	Schedules *cleanupIDs       `json:"schedules"`
	Files     *cleanupFiles     `json:"files"`
	Tokens    *cleanupTokens    `json:"tokens"`
	Reset     bool              `json:"reset"`
}

type cleanupIDs struct {
	IDs []string `json:"ids"`
}

type cleanupRuns struct {
	IDs              []string          `json:"ids"`
	Filter           *cleanupRunFilter `json:"filter"`
	IncludePinned    bool              `json:"include_pinned"`
	IncludeBaselines bool              `json:"include_baselines"`
}

type cleanupRunFilter struct {
	TestID   string   `json:"test_id"`
	Statuses []string `json:"statuses"`
	From     string   `json:"from"`
	To       string   `json:"to"`
	Host     string   `json:"host"`
	Problem  bool     `json:"problem"`
}

type cleanupSuiteRuns struct {
	IDs         []string `json:"ids"`
	SuiteID     string   `json:"suite_id"`
	AllFinished bool     `json:"all_finished"`
}

type cleanupFiles struct {
	Unused bool             `json:"unused"`
	Items  []cleanupFileRef `json:"items"`
}

type cleanupFileRef struct {
	TestID string `json:"test_id"`
	Name   string `json:"name"`
}

type cleanupTokens struct {
	Expired bool     `json:"expired"`
	IDs     []string `json:"ids"`
}

type cleanupCounts struct {
	Runs      int `json:"runs"`
	Tests     int `json:"tests"`
	Suites    int `json:"suites"`
	SuiteRuns int `json:"suite_runs"`
	Schedules int `json:"schedules"`
	Files     int `json:"files"`
	Tokens    int `json:"tokens"`
}

type cleanupSkipped struct {
	Active    int `json:"active"`
	Pinned    int `json:"pinned"`
	Baselines int `json:"baselines"`
}

type cleanupRunItem struct {
	ID        string          `json:"id"`
	TestName  string          `json:"test_name"`
	StartedAt time.Time       `json:"started_at"`
	Status    model.RunStatus `json:"status"`
}

type cleanupNamed struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type cleanupFileItem struct {
	TestID   string `json:"test_id"`
	TestName string `json:"test_name"`
	Name     string `json:"name"`
}

type cleanupResponse struct {
	DryRun    bool              `json:"dry_run"`
	Deleted   cleanupCounts     `json:"deleted"`
	Skipped   cleanupSkipped    `json:"skipped"`
	Runs      []cleanupRunItem  `json:"runs"`
	Tests     []cleanupNamed    `json:"tests"`
	Suites    []cleanupNamed    `json:"suites"`
	Schedules []cleanupNamed    `json:"schedules"`
	Files     []cleanupFileItem `json:"files"`
	Tokens    []cleanupNamed    `json:"tokens"`
	Reclaimed bool              `json:"reclaimed"`
}

type cleanupTopTest struct {
	TestID     string `json:"test_id"`
	Name       string `json:"name"`
	Runs       int    `json:"runs"`
	RunSeconds int64  `json:"run_seconds"`
	EstBytes   int64  `json:"est_bytes"`
}

type cleanupSummary struct {
	Store            string           `json:"store"`
	DBBytes          *int64           `json:"db_bytes"`
	Runs             int              `json:"runs"`
	ActiveRuns       int              `json:"active_runs"`
	PinnedRuns       int              `json:"pinned_runs"`
	BaselineRuns     int              `json:"baseline_runs"`
	ProblemRuns      int              `json:"problem_runs"`
	Tests            int              `json:"tests"`
	Suites           int              `json:"suites"`
	SuiteRuns        int              `json:"suite_runs"`
	ActiveSuiteRuns  int              `json:"active_suite_runs"`
	Schedules        int              `json:"schedules"`
	Files            int              `json:"files"`
	FilesBytes       int64            `json:"files_bytes"`
	UnusedFiles      int              `json:"unused_files"`
	UnusedFileBytes  int64            `json:"unused_files_bytes"`
	Tokens           int              `json:"tokens"`
	ExpiredTokens    int              `json:"expired_tokens"`
	RetentionSeconds int64            `json:"retention_seconds"`
	ResetAllowed     bool             `json:"reset_allowed"`
	TopTests         []cleanupTopTest `json:"top_tests"`
}

// ---- shared helpers ----------------------------------------------------------

// epoch is the "since" of a query for every run.
var epoch = time.Unix(0, 0).UTC()

// runIsActive reports whether r is queued or running (by its stored status
// or because the runner still holds it).
func runIsActive(r model.Run, live map[string]bool) bool {
	return !r.Status.Finished() || live[r.ID]
}

// runIsProblem is the "problem" run filter: the run errored, made no
// requests (a finished run without a summary counts as none) or failed
// almost every request.
func runIsProblem(r model.Run) bool {
	if r.Status == model.RunError {
		return true
	}
	if !r.Status.Finished() {
		return false
	}
	return r.Summary == nil || r.Summary.Requests == 0 || r.Summary.ErrorRate >= 0.999
}

// normHost lower-cases a host and drops a leading "www.".
func normHost(h string) string {
	h = strings.ToLower(strings.TrimSpace(h))
	return strings.TrimPrefix(h, "www.")
}

// scenarioHost returns the normalised host of the scenario's base_url, or
// "" when the YAML does not parse. (Same parsing as report's scenarioTarget,
// which is unexported.)
func scenarioHost(yaml string) string {
	sc, err := scenario.Parse([]byte(yaml))
	if err != nil || sc == nil {
		return ""
	}
	u, err := url.Parse(sc.Target.BaseURL)
	if err != nil {
		return ""
	}
	return normHost(u.Hostname())
}

// dataFile returns the base name of the data file a scenario reads ("" when
// it reads none) and whether the YAML parsed.
func dataFile(yaml string) (name string, ok bool) {
	sc, err := scenario.Parse([]byte(yaml))
	if err != nil || sc == nil {
		return "", false
	}
	if sc.Data == nil || sc.Data.File == "" {
		return "", true
	}
	return filepath.Base(sc.Data.File), true
}

// unusedFiles lists the files of t its scenario does not reference. A test
// whose YAML does not parse has none (its files count as used).
func unusedFiles(t model.Test) []model.FileInfo {
	used, ok := dataFile(t.YAML)
	if !ok {
		return nil
	}
	var out []model.FileInfo
	for _, f := range t.Files {
		if f.Name != used {
			out = append(out, f)
		}
	}
	return out
}

func setOf(ids []string) map[string]bool {
	m := make(map[string]bool, len(ids))
	for _, id := range ids {
		m[id] = true
	}
	return m
}

func (s *server) liveRuns() map[string]bool {
	return setOf(s.runner.Active())
}

// tokenExpired reports whether an API token's expiry has passed.
func tokenExpired(t model.APIToken, at time.Time) bool {
	return t.ExpiresAt != nil && !t.ExpiresAt.After(at)
}

// ---- GET /api/admin/cleanup/summary -------------------------------------------

func (s *server) handleCleanupSummary(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	out := cleanupSummary{
		Store:            store.KindMemory,
		RetentionSeconds: int64(s.currentRetention() / time.Second),
		ResetAllowed:     s.allowReset,
		TopTests:         []cleanupTopTest{},
	}
	if m, ok := s.store.(store.Maintenance); ok {
		out.Store = m.Kind()
		n, known, err := m.DatabaseSize(ctx)
		if err != nil {
			s.log.Warn("cleanup summary: database size", "error", err)
		} else if known {
			out.DBBytes = &n
		}
	}
	tests, err := s.store.ListTests(ctx)
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	runs, err := s.store.RunsSince(ctx, epoch)
	if err != nil {
		s.writeErr(w, r, err)
		return
	}

	live := s.liveRuns()
	baselines := map[string]bool{}
	names := make(map[string]string, len(tests))
	out.Tests = len(tests)
	for _, t := range tests {
		names[t.ID] = t.Name
		if t.BaselineRunID != "" {
			baselines[t.BaselineRunID] = true
		}
		out.Files += len(t.Files)
		for _, f := range t.Files {
			out.FilesBytes += f.Size
		}
		for _, f := range unusedFiles(t) {
			out.UnusedFiles++
			out.UnusedFileBytes += f.Size
		}
	}
	type agg struct {
		runs    int
		seconds int64
	}
	byTest := map[string]*agg{}
	out.Runs = len(runs)
	for _, run := range runs {
		switch {
		case runIsActive(run, live):
			out.ActiveRuns++
		case runIsProblem(run):
			out.ProblemRuns++
		}
		if run.Pinned {
			out.PinnedRuns++
		}
		if baselines[run.ID] {
			out.BaselineRuns++
		}
		a := byTest[run.TestID]
		if a == nil {
			a = &agg{}
			byTest[run.TestID] = a
		}
		a.runs++
		if run.FinishedAt != nil && run.FinishedAt.After(run.StartedAt) {
			a.seconds += int64(run.FinishedAt.Sub(run.StartedAt).Round(time.Second) / time.Second)
		}
	}
	for id, a := range byTest {
		name := names[id]
		if name == "" {
			continue
		}
		out.TopTests = append(out.TopTests, cleanupTopTest{TestID: id, Name: name, Runs: a.runs,
			RunSeconds: a.seconds, EstBytes: a.seconds * estBytesPerRunSecond})
	}
	slices.SortFunc(out.TopTests, func(a, b cleanupTopTest) int {
		switch {
		case a.RunSeconds != b.RunSeconds:
			return int(b.RunSeconds - a.RunSeconds)
		case a.Name != b.Name:
			return strings.Compare(a.Name, b.Name)
		}
		return strings.Compare(a.TestID, b.TestID)
	})
	if len(out.TopTests) > topTestsLimit {
		out.TopTests = out.TopTests[:topTestsLimit]
	}

	if ss, ok := s.store.(store.SuiteStore); ok {
		suites, err := ss.ListSuites(ctx)
		if err != nil {
			s.writeErr(w, r, err)
			return
		}
		out.Suites = len(suites)
		sruns, err := ss.ListSuiteRuns(ctx, store.SuiteRunFilter{Limit: bigLimit})
		if err != nil {
			s.writeErr(w, r, err)
			return
		}
		out.SuiteRuns = len(sruns)
		for _, sr := range sruns {
			if !sr.Status.Finished() {
				out.ActiveSuiteRuns++
			}
		}
	}
	if sc, ok := s.store.(store.ScheduleStore); ok {
		list, err := sc.ListSchedules(ctx, "")
		if err != nil {
			s.writeErr(w, r, err)
			return
		}
		out.Schedules = len(list)
	}
	if ts, ok := s.store.(store.TokenStore); ok {
		list, err := ts.ListTokens(ctx)
		if err != nil {
			s.writeErr(w, r, err)
			return
		}
		out.Tokens = len(list)
		now := time.Now()
		for _, t := range list {
			if tokenExpired(t, now) {
				out.ExpiredTokens++
			}
		}
	}
	writeJSON(w, http.StatusOK, out)
}

// ---- POST /api/admin/cleanup ---------------------------------------------------

// runFilter is a validated runs.filter.
type runFilter struct {
	testID   string
	statuses map[model.RunStatus]bool
	from, to time.Time // zero = open; to is exclusive
	host     string
	problem  bool
}

var cleanupStatuses = []model.RunStatus{model.RunPassed, model.RunFailed, model.RunStopped, model.RunError}

// parseCleanupTime reads a date (YYYY-MM-DD, UTC) or an RFC 3339 time. A
// date used as an upper bound means the end of that day.
func parseCleanupTime(v string, upper bool) (time.Time, bool) {
	if t, err := time.Parse(time.DateOnly, v); err == nil {
		if upper {
			t = t.AddDate(0, 0, 1)
		}
		return t, true
	}
	if t, err := time.Parse(time.RFC3339, v); err == nil {
		if upper {
			t = t.Add(time.Nanosecond) // inclusive bound
		}
		return t.UTC(), true
	}
	return time.Time{}, false
}

// parseRunFilter validates f; nil when it sets no field (it then selects
// nothing).
func parseRunFilter(f *cleanupRunFilter) (*runFilter, error) {
	if f == nil {
		return nil, nil
	}
	out := &runFilter{testID: strings.TrimSpace(f.TestID), host: normHost(f.Host), problem: f.Problem}
	if strings.Contains(out.host, "://") {
		if u, err := url.Parse(out.host); err == nil {
			out.host = normHost(u.Hostname())
		}
	}
	if len(f.Statuses) > 0 {
		out.statuses = map[model.RunStatus]bool{}
		for _, st := range f.Statuses {
			if !slices.Contains(cleanupStatuses, model.RunStatus(st)) {
				return nil, badRequest("runs.filter.statuses: unknown status %q", st)
			}
			out.statuses[model.RunStatus(st)] = true
		}
	}
	if v := strings.TrimSpace(f.From); v != "" {
		t, ok := parseCleanupTime(v, false)
		if !ok {
			return nil, badRequest("runs.filter.from: use YYYY-MM-DD or an RFC 3339 time")
		}
		out.from = t
	}
	if v := strings.TrimSpace(f.To); v != "" {
		t, ok := parseCleanupTime(v, true)
		if !ok {
			return nil, badRequest("runs.filter.to: use YYYY-MM-DD or an RFC 3339 time")
		}
		out.to = t
	}
	if !out.from.IsZero() && !out.to.IsZero() && !out.from.Before(out.to) {
		return nil, badRequest("runs.filter: from must not be after to")
	}
	if out.testID == "" && out.statuses == nil && out.from.IsZero() && out.to.IsZero() && out.host == "" && !out.problem {
		return nil, nil
	}
	return out, nil
}

func (f *runFilter) match(r model.Run) bool {
	switch {
	case f.testID != "" && r.TestID != f.testID:
		return false
	case f.statuses != nil && !f.statuses[r.Status]:
		return false
	case !f.from.IsZero() && r.StartedAt.Before(f.from):
		return false
	case !f.to.IsZero() && !r.StartedAt.Before(f.to):
		return false
	case f.problem && !runIsProblem(r):
		return false
	case f.host != "" && scenarioHost(r.YAML) != f.host:
		return false
	}
	return true
}

// selection is what a cleanup request selects, after validation. A reset
// is the selection of everything the reset covers.
type selection struct {
	runIDs           map[string]bool
	filter           *runFilter
	allRuns          bool
	includePinned    bool
	includeBaselines bool

	testIDs  map[string]bool
	allTests bool

	suiteIDs  map[string]bool
	allSuites bool

	suiteRunIDs      map[string]bool
	suiteRunSuite    string
	suiteRunFinished bool // every finished suite run (of suiteRunSuite when set)
	allSuiteRuns     bool

	scheduleIDs  map[string]bool
	allSchedules bool

	unusedFiles bool
	files       []cleanupFileRef

	expiredTokens bool
	tokenIDs      map[string]bool
}

func (sel *selection) empty() bool {
	return len(sel.runIDs) == 0 && sel.filter == nil && !sel.allRuns &&
		len(sel.testIDs) == 0 && !sel.allTests &&
		len(sel.suiteIDs) == 0 && !sel.allSuites &&
		len(sel.suiteRunIDs) == 0 && !sel.suiteRunFinished && !sel.allSuiteRuns &&
		len(sel.scheduleIDs) == 0 && !sel.allSchedules &&
		!sel.unusedFiles && len(sel.files) == 0 &&
		!sel.expiredTokens && len(sel.tokenIDs) == 0
}

// parseSelection validates req and returns what it selects.
func parseSelection(req cleanupRequest) (*selection, error) {
	sel := &selection{}
	if req.Reset {
		sel.allRuns, sel.includePinned, sel.includeBaselines = true, true, true
		sel.allTests, sel.allSuites, sel.allSuiteRuns, sel.allSchedules = true, true, true, true
		sel.unusedFiles = false // files go with their tests
		return sel, nil
	}
	if r := req.Runs; r != nil {
		sel.runIDs = setOf(r.IDs)
		sel.includePinned, sel.includeBaselines = r.IncludePinned, r.IncludeBaselines
		f, err := parseRunFilter(r.Filter)
		if err != nil {
			return nil, err
		}
		sel.filter = f
	}
	if req.Tests != nil {
		sel.testIDs = setOf(req.Tests.IDs)
	}
	if req.Suites != nil {
		sel.suiteIDs = setOf(req.Suites.IDs)
	}
	if sr := req.SuiteRuns; sr != nil {
		sel.suiteRunIDs = setOf(sr.IDs)
		sel.suiteRunSuite = strings.TrimSpace(sr.SuiteID)
		sel.suiteRunFinished = sr.AllFinished
	}
	if req.Schedules != nil {
		sel.scheduleIDs = setOf(req.Schedules.IDs)
	}
	if f := req.Files; f != nil {
		sel.unusedFiles = f.Unused
		for _, it := range f.Items {
			if it.TestID == "" || it.Name == "" {
				return nil, badRequest("files.items: test_id and name are required")
			}
		}
		sel.files = f.Items
	}
	if t := req.Tokens; t != nil {
		sel.expiredTokens = t.Expired
		sel.tokenIDs = setOf(t.IDs)
	}
	return sel, nil
}

// cleanupPlan is what a cleanup deletes and skips. The lists hold
// everything that goes (including cascades); the sel* lists and the
// cascade maps drive the deletion itself.
type cleanupPlan struct {
	runs      []model.Run // newest first
	tests     []model.Test
	suites    []model.Suite
	suiteRuns []model.SuiteRun
	schedules []model.Schedule
	files     []cleanupFileItem
	tokens    []model.APIToken
	skipped   cleanupSkipped

	// Deleted one by one (not through a test or suite cascade).
	selRuns      []model.Run
	selSuiteRuns []model.SuiteRun
	selSchedules []model.Schedule
	selFiles     []cleanupFileItem

	// Cascades by test / suite ID.
	testRuns    map[string][]model.Run
	testScheds  map[string][]model.Schedule
	suiteRunsOf map[string][]model.SuiteRun
	suiteScheds map[string][]model.Schedule
}

func (p *cleanupPlan) totals() cleanupCounts {
	return cleanupCounts{Runs: len(p.runs), Tests: len(p.tests), Suites: len(p.suites),
		SuiteRuns: len(p.suiteRuns), Schedules: len(p.schedules), Files: len(p.files), Tokens: len(p.tokens)}
}

// cleanupStores returns the optional store interfaces and errNoCleanupStore
// (503) when sel needs one the store lacks.
func (s *server) cleanupStores(sel *selection) (store.SuiteStore, store.ScheduleStore, store.TokenStore, error) {
	ss, _ := s.store.(store.SuiteStore)
	sc, _ := s.store.(store.ScheduleStore)
	ts, _ := s.store.(store.TokenStore)
	needSuites := len(sel.suiteIDs) > 0 || sel.allSuites || len(sel.suiteRunIDs) > 0 || sel.suiteRunFinished || sel.allSuiteRuns
	needScheds := len(sel.scheduleIDs) > 0 || sel.allSchedules
	needTokens := sel.expiredTokens || len(sel.tokenIDs) > 0
	if (needSuites && ss == nil) || (needScheds && sc == nil) || (needTokens && ts == nil) {
		return nil, nil, nil, errNoCleanupStore
	}
	return ss, sc, ts, nil
}

// buildPlan works out what sel deletes and skips. It changes nothing.
func (s *server) buildPlan(ctx context.Context, sel *selection) (*cleanupPlan, error) {
	ss, sc, ts, err := s.cleanupStores(sel)
	if err != nil {
		return nil, err
	}
	p := &cleanupPlan{
		testRuns: map[string][]model.Run{}, testScheds: map[string][]model.Schedule{},
		suiteRunsOf: map[string][]model.SuiteRun{}, suiteScheds: map[string][]model.Schedule{},
	}
	live := s.liveRuns()

	tests, err := s.store.ListTests(ctx)
	if err != nil {
		return nil, err
	}
	allRuns, err := s.store.RunsSince(ctx, epoch)
	if err != nil {
		return nil, err
	}
	var allSchedules []model.Schedule
	if sc != nil {
		if allSchedules, err = sc.ListSchedules(ctx, ""); err != nil {
			return nil, err
		}
	}

	// Tests: a test with an active run stays.
	testActive := map[string]bool{}
	baselines := map[string]bool{}
	for _, t := range tests {
		if t.BaselineRunID != "" {
			baselines[t.BaselineRunID] = true
		}
	}
	for _, r := range allRuns {
		if runIsActive(r, live) {
			testActive[r.TestID] = true
		}
	}
	delTest := map[string]bool{}
	skippedTest := map[string]bool{}
	for _, t := range tests {
		if !sel.allTests && !sel.testIDs[t.ID] {
			continue
		}
		if testActive[t.ID] {
			p.skipped.Active++
			skippedTest[t.ID] = true
			continue
		}
		delTest[t.ID] = true
		p.tests = append(p.tests, t)
		for _, f := range t.Files {
			p.files = append(p.files, cleanupFileItem{TestID: t.ID, TestName: t.Name, Name: f.Name})
		}
	}

	// Suites and their suite runs.
	var allSuiteRuns []model.SuiteRun
	var suites []model.Suite
	if ss != nil {
		if suites, err = ss.ListSuites(ctx); err != nil {
			return nil, err
		}
		if allSuiteRuns, err = ss.ListSuiteRuns(ctx, store.SuiteRunFilter{Limit: bigLimit}); err != nil {
			return nil, err
		}
	}
	suiteActive := map[string]bool{}
	for _, sr := range allSuiteRuns {
		if !sr.Status.Finished() {
			suiteActive[sr.SuiteID] = true
		}
	}
	delSuite := map[string]bool{}
	skippedSuite := map[string]bool{}
	for _, su := range suites {
		if !sel.allSuites && !sel.suiteIDs[su.ID] {
			continue
		}
		if suiteActive[su.ID] {
			p.skipped.Active++
			skippedSuite[su.ID] = true
			continue
		}
		delSuite[su.ID] = true
		p.suites = append(p.suites, su)
	}
	for _, sr := range allSuiteRuns {
		switch {
		case delSuite[sr.SuiteID]:
			p.suiteRunsOf[sr.SuiteID] = append(p.suiteRunsOf[sr.SuiteID], sr)
			p.suiteRuns = append(p.suiteRuns, sr)
		case sel.allSuiteRuns || sel.suiteRunIDs[sr.ID] ||
			(sel.suiteRunFinished && sr.Status.Finished() && (sel.suiteRunSuite == "" || sel.suiteRunSuite == sr.SuiteID)):
			if !sr.Status.Finished() {
				if !skippedSuite[sr.SuiteID] {
					p.skipped.Active++
				}
				continue
			}
			p.selSuiteRuns = append(p.selSuiteRuns, sr)
			p.suiteRuns = append(p.suiteRuns, sr)
		}
	}

	// Schedules: those of deleted tests and suites go with them.
	for _, sch := range allSchedules {
		switch {
		case sch.TestID != "" && delTest[sch.TestID]:
			p.testScheds[sch.TestID] = append(p.testScheds[sch.TestID], sch)
			p.schedules = append(p.schedules, sch)
		case sch.SuiteID != "" && delSuite[sch.SuiteID]:
			p.suiteScheds[sch.SuiteID] = append(p.suiteScheds[sch.SuiteID], sch)
			p.schedules = append(p.schedules, sch)
		case sel.allSchedules || sel.scheduleIDs[sch.ID]:
			p.selSchedules = append(p.selSchedules, sch)
			p.schedules = append(p.schedules, sch)
		}
	}

	// Runs, newest first (RunsSince order).
	for _, r := range allRuns {
		if delTest[r.TestID] {
			p.testRuns[r.TestID] = append(p.testRuns[r.TestID], r)
			p.runs = append(p.runs, r)
			continue
		}
		if !(sel.allRuns || sel.runIDs[r.ID] || (sel.filter != nil && sel.filter.match(r))) {
			continue
		}
		switch {
		case runIsActive(r, live):
			if !skippedTest[r.TestID] {
				p.skipped.Active++
			}
		case r.Pinned && !sel.includePinned:
			p.skipped.Pinned++
		case baselines[r.ID] && !sel.includeBaselines:
			p.skipped.Baselines++
		default:
			p.selRuns = append(p.selRuns, r)
			p.runs = append(p.runs, r)
		}
	}

	// Files of tests that stay: explicit ones and unused ones.
	if sel.unusedFiles || len(sel.files) > 0 {
		byID := make(map[string]model.Test, len(tests))
		for _, t := range tests {
			byID[t.ID] = t
		}
		seen := map[cleanupFileRef]bool{}
		add := func(t model.Test, name string) {
			ref := cleanupFileRef{TestID: t.ID, Name: name}
			if seen[ref] || delTest[t.ID] {
				return
			}
			seen[ref] = true
			it := cleanupFileItem{TestID: t.ID, TestName: t.Name, Name: name}
			p.selFiles = append(p.selFiles, it)
			p.files = append(p.files, it)
		}
		for _, ref := range sel.files {
			t, ok := byID[ref.TestID]
			if !ok {
				continue
			}
			for _, f := range t.Files {
				if f.Name == ref.Name {
					add(t, f.Name)
				}
			}
		}
		if sel.unusedFiles {
			for _, t := range tests {
				for _, f := range unusedFiles(t) {
					add(t, f.Name)
				}
			}
		}
	}

	// Tokens.
	if ts != nil && (sel.expiredTokens || len(sel.tokenIDs) > 0) {
		list, err := ts.ListTokens(ctx)
		if err != nil {
			return nil, err
		}
		now := time.Now()
		for _, t := range list {
			if sel.tokenIDs[t.ID] || (sel.expiredTokens && tokenExpired(t, now)) {
				p.tokens = append(p.tokens, t)
			}
		}
	}
	return p, nil
}

// response builds the body listing what the plan covers.
func (p *cleanupPlan) response(dry bool, deleted cleanupCounts) cleanupResponse {
	out := cleanupResponse{DryRun: dry, Deleted: deleted, Skipped: p.skipped,
		Runs: []cleanupRunItem{}, Tests: []cleanupNamed{}, Suites: []cleanupNamed{},
		Schedules: []cleanupNamed{}, Files: nonNil(p.files), Tokens: []cleanupNamed{}}
	for i, r := range p.runs {
		if i >= cleanupListLimit {
			break
		}
		out.Runs = append(out.Runs, cleanupRunItem{ID: r.ID, TestName: r.TestName, StartedAt: r.StartedAt, Status: r.Status})
	}
	for _, t := range p.tests {
		out.Tests = append(out.Tests, cleanupNamed{ID: t.ID, Name: t.Name})
	}
	for _, su := range p.suites {
		out.Suites = append(out.Suites, cleanupNamed{ID: su.ID, Name: su.Name})
	}
	for _, sc := range p.schedules {
		out.Schedules = append(out.Schedules, cleanupNamed{ID: sc.ID, Name: sc.Name})
	}
	for _, t := range p.tokens {
		out.Tokens = append(out.Tokens, cleanupNamed{ID: t.ID, Name: t.Name})
	}
	return out
}

func (s *server) handleCleanup(w http.ResponseWriter, r *http.Request) {
	var req cleanupRequest
	if err := decodeJSON(w, r, &req); err != nil {
		s.writeErr(w, r, err)
		return
	}
	if req.Reset && !s.allowReset {
		s.writeErr(w, r, errResetDisabled)
		return
	}
	sel, err := parseSelection(req)
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	if sel.empty() {
		s.writeErr(w, r, badRequest("nothing selected"))
		return
	}
	if !req.DryRun {
		s.cleanupMu.Lock()
		defer s.cleanupMu.Unlock()
	}
	plan, err := s.buildPlan(r.Context(), sel)
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	if req.DryRun {
		writeJSON(w, http.StatusOK, plan.response(true, plan.totals()))
		return
	}

	deleted, applyErr := s.applyPlan(r.Context(), plan)
	target := "cleanup"
	if req.Reset {
		target = "reset"
	}
	s.audit(r, model.AuditDataCleanup, target, fmt.Sprintf(
		"deleted: runs %d, tests %d, suites %d, suite runs %d, schedules %d, files %d, tokens %d",
		deleted.Runs, deleted.Tests, deleted.Suites, deleted.SuiteRuns, deleted.Schedules, deleted.Files, deleted.Tokens))
	if applyErr != nil {
		s.writeErr(w, r, applyErr)
		return
	}
	resp := plan.response(false, deleted)
	if m, ok := s.store.(store.Maintenance); ok && (deleted.Runs > 0 || deleted.Tests > 0) {
		// The data is gone either way; a failed reclaim only costs disk space.
		ran, err := m.Reclaim(context.WithoutCancel(r.Context()))
		if err != nil {
			s.log.Warn("cleanup: reclaim space", "error", err)
		}
		resp.Reclaimed = ran && err == nil
	}
	writeJSON(w, http.StatusOK, resp)
}

// applyPlan deletes what the plan lists and returns what it actually
// deleted (an item that vanished meanwhile is not counted). On a store
// error it stops and returns the counts so far with the error.
func (s *server) applyPlan(ctx context.Context, p *cleanupPlan) (cleanupCounts, error) {
	var n cleanupCounts
	// A request that was cancelled halfway must not leave a half-done cleanup.
	ctx = context.WithoutCancel(ctx)
	ok := func(err error) (bool, error) {
		if err == nil {
			return true, nil
		}
		if errors.Is(err, store.ErrNotFound) {
			return false, nil
		}
		return false, err
	}

	if ss, _ := s.store.(store.SuiteStore); ss != nil {
		for _, sr := range p.selSuiteRuns {
			done, err := ok(ss.DeleteSuiteRun(ctx, sr.ID))
			if err != nil {
				return n, err
			}
			if done {
				n.SuiteRuns++
			}
		}
	}
	for _, sc := range p.selSchedules {
		done, err := ok(s.deleteSchedule(ctx, sc.ID))
		if err != nil {
			return n, err
		}
		if done {
			n.Schedules++
		}
	}
	for _, run := range p.selRuns {
		done, err := ok(s.store.DeleteRun(ctx, run.ID))
		if err != nil {
			return n, err
		}
		if done {
			n.Runs++
			s.reporter.Forget(run.ID)
		}
	}
	for _, f := range p.selFiles {
		done, err := ok(s.store.DeleteFile(ctx, f.TestID, f.Name))
		if err != nil {
			return n, err
		}
		if done {
			n.Files++
		}
	}
	for _, su := range p.suites {
		active, err := s.deleteSuite(ctx, su.ID)
		if active {
			continue
		}
		done, err := ok(err)
		if err != nil {
			return n, err
		}
		if done {
			n.Suites++
			n.SuiteRuns += len(p.suiteRunsOf[su.ID])
			n.Schedules += len(p.suiteScheds[su.ID])
		}
	}
	live := s.liveRuns()
	for _, t := range p.tests {
		// A run may have started since the plan was made.
		if s.testHasActiveRun(ctx, t.ID, live) {
			continue
		}
		done, err := ok(s.store.DeleteTest(ctx, t.ID))
		if err != nil {
			return n, err
		}
		if done {
			n.Tests++
			n.Files += len(t.Files)
			n.Schedules += len(p.testScheds[t.ID])
			n.Runs += len(p.testRuns[t.ID])
			for _, run := range p.testRuns[t.ID] {
				s.reporter.Forget(run.ID)
			}
		}
	}
	if ts, _ := s.store.(store.TokenStore); ts != nil {
		for _, t := range p.tokens {
			done, err := ok(ts.DeleteToken(ctx, t.ID))
			if err != nil {
				return n, err
			}
			if done {
				n.Tokens++
				if s.tokens != nil {
					s.tokens.forget(t.ID)
				}
			}
		}
	}
	return n, nil
}

// deleteSchedule deletes a schedule through the scheduler (which wakes up)
// when there is one.
func (s *server) deleteSchedule(ctx context.Context, id string) error {
	if s.scheduler != nil {
		return s.scheduler.Delete(ctx, id)
	}
	sc, ok := s.store.(store.ScheduleStore)
	if !ok {
		return errNoCleanupStore
	}
	return sc.DeleteSchedule(ctx, id)
}

// deleteSuite deletes a suite through the suite service (which refuses one
// with an active run: active is true and nothing is deleted) when there is
// one.
func (s *server) deleteSuite(ctx context.Context, id string) (active bool, err error) {
	if s.suites != nil {
		err := s.suites.Delete(ctx, id)
		return errors.Is(err, suite.ErrActive), err
	}
	ss, ok := s.store.(store.SuiteStore)
	if !ok {
		return false, errNoCleanupStore
	}
	return false, ss.DeleteSuite(ctx, id)
}

// testHasActiveRun re-checks, just before a test is deleted, whether it has
// a run in progress.
func (s *server) testHasActiveRun(ctx context.Context, testID string, live map[string]bool) bool {
	runs, err := s.store.ListRuns(ctx, store.RunFilter{TestID: testID, Limit: maxRunLimit})
	if err != nil {
		return true // cannot tell: keep the test
	}
	return slices.ContainsFunc(runs, func(r model.Run) bool { return runIsActive(r, live) })
}

// ---- GET and POST /api/admin/export ---------------------------------------------

// safeName turns a test name into a file-name-safe slug (ASCII letters,
// digits, ".", "_" and "-").
func safeName(name string) string {
	var b strings.Builder
	dash := false
	for _, c := range name {
		ok := c < 0x80 && (c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '.' || c == '_')
		switch {
		case ok:
			b.WriteRune(c)
			dash = false
		case !dash && b.Len() > 0:
			b.WriteByte('-')
			dash = true
		}
		if b.Len() >= 60 {
			break
		}
	}
	slug := strings.Trim(b.String(), "-.")
	if slug == "" {
		slug = "test"
	}
	return slug
}

type exportTest struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	File string `json:"file"`
}

type exportManifest struct {
	ExportedAt time.Time      `json:"exported_at"`
	Version    string         `json:"version"`
	Tests      []exportTest   `json:"tests"`
	Suites     []cleanupNamed `json:"suites"`
	// AuthProfiles counts the profiles in auth_profiles.json, Environments
	// reports environments.json and Secrets secrets.json (docs/import-plan.md).
	AuthProfiles int  `json:"auth_profiles"`
	Environments bool `json:"environments"`
	Secrets      bool `json:"secrets"`
}

// exportEnvironment is an environment as exported: the stored parts only
// (the derived hosts and profiles are rebuilt from the values on import).
type exportEnvironment struct {
	Name        string            `json:"name"`
	Label       string            `json:"label,omitempty"`
	Description string            `json:"description,omitempty"`
	Enabled     bool              `json:"enabled"`
	Base        bool              `json:"base,omitempty"`
	Values      map[string]string `json:"values"`
}

// exportEnvironments is environments.json. It reads back as a
// model.EnvironmentConfig.
type exportEnvironments struct {
	Version      int                 `json:"version"`
	Default      string              `json:"default"`
	Variables    []model.EnvVar      `json:"variables"`
	Environments []exportEnvironment `json:"environments"`
}

// profileSecrets are the secret parts of one auth profile: the plain text
// of secrets.json is a map of these by profile name.
type profileSecrets struct {
	Accounts   []model.AuthAccount `json:"accounts"`
	SecretVars map[string]string   `json:"secret_vars"`
	// Environments are the secrets of the profile's variants, by
	// environment name.
	Environments map[string]profileEnvSecrets `json:"environments,omitempty"`
}

// profileEnvSecrets are the secret parts of one variant of a profile.
type profileEnvSecrets struct {
	Accounts   []model.AuthAccount `json:"accounts"`
	SecretVars map[string]string   `json:"secret_vars"`
}

// minPassphraseLen is the shortest passphrase an export accepts.
const minPassphraseLen = secret.MinPassphraseLen

// exportBundle is everything an export ZIP holds, collected before the first
// byte is written so that a failure still gets a proper error response.
type exportBundle struct {
	manifest  exportManifest
	tests     []model.Test
	slugs     map[string]string // test ID -> file name slug
	suites    []model.Suite
	schedules []model.Schedule
	profiles  []model.AuthProfile // without secrets
	envs      exportEnvironments
	secrets   *secret.PassphraseBlob // nil: no secrets.json
}

// stripProfile returns p without any secret: empty passwords and empty
// secret variable values (the names stay), in every environment variant
// too. p itself (its maps are shared with the store) is not changed.
func stripProfile(p model.AuthProfile) model.AuthProfile {
	p.Accounts, p.SecretVars = stripCredentials(p.Accounts, p.SecretVars)
	if len(p.Environments) > 0 {
		envs := make(map[string]model.AuthProfileEnv, len(p.Environments))
		for name, v := range p.Environments {
			v.Accounts, v.SecretVars = stripCredentials(v.Accounts, v.SecretVars)
			envs[name] = v
		}
		p.Environments = envs
	}
	return p
}

func stripCredentials(accounts []model.AuthAccount, vars map[string]string) ([]model.AuthAccount, map[string]string) {
	accounts = slices.Clone(accounts)
	for i := range accounts {
		accounts[i].Password = ""
	}
	if accounts == nil {
		accounts = []model.AuthAccount{}
	}
	names := make(map[string]string, len(vars))
	for k := range vars {
		names[k] = ""
	}
	return accounts, names
}

// collectExport gathers the export of the tests with the given IDs (all
// tests when ids is empty). A non-empty passphrase adds the auth profile
// secrets, encrypted with it.
func (s *server) collectExport(ctx context.Context, ids []string, passphrase string) (*exportBundle, error) {
	var tests []model.Test
	if len(ids) > 0 {
		seen := map[string]bool{}
		for _, id := range ids {
			id = strings.TrimSpace(id)
			if id == "" || seen[id] {
				continue
			}
			seen[id] = true
			t, err := s.store.GetTest(ctx, id)
			if err != nil {
				return nil, err
			}
			tests = append(tests, t)
		}
	} else {
		var err error
		if tests, err = s.store.ListTests(ctx); err != nil {
			return nil, err
		}
		slices.SortFunc(tests, func(a, b model.Test) int { return strings.Compare(a.Name, b.Name) })
	}

	names := map[string]string{} // test ID -> name
	for _, t := range tests {
		names[t.ID] = t.Name
	}
	suites := []model.Suite{}
	if ss, ok := s.store.(store.SuiteStore); ok {
		all, err := ss.ListSuites(ctx)
		if err != nil {
			return nil, err
		}
		for _, su := range all {
			use := false
			for i := range su.Items {
				if n, ok := names[su.Items[i].TestID]; ok {
					su.Items[i].TestName = n
					use = true
				}
			}
			if use {
				suites = append(suites, su)
			}
		}
	}
	schedules := []model.Schedule{}
	if sc, ok := s.store.(store.ScheduleStore); ok {
		all, err := sc.ListSchedules(ctx, "")
		if err != nil {
			return nil, err
		}
		for _, sch := range all {
			if sch.TestID != "" {
				if _, ok := names[sch.TestID]; ok {
					schedules = append(schedules, sch)
				}
			}
		}
	}

	b := &exportBundle{tests: tests, suites: suites, schedules: schedules, slugs: make(map[string]string, len(tests)),
		profiles: []model.AuthProfile{}}
	// Unique file names per test.
	used := map[string]bool{}
	b.manifest = exportManifest{ExportedAt: time.Now().UTC(), Version: s.version,
		Tests: []exportTest{}, Suites: []cleanupNamed{}, Environments: true}
	for _, t := range tests {
		slug := safeName(t.Name)
		for i := 2; used[slug]; i++ {
			slug = fmt.Sprintf("%s-%d", safeName(t.Name), i)
		}
		used[slug] = true
		b.slugs[t.ID] = slug
		b.manifest.Tests = append(b.manifest.Tests, exportTest{ID: t.ID, Name: t.Name, File: "tests/" + slug + ".yaml"})
	}
	for _, su := range suites {
		b.manifest.Suites = append(b.manifest.Suites, cleanupNamed{ID: su.ID, Name: su.Name})
	}

	// Auth profiles (all of them; tests refer to them by name) and, with a
	// passphrase, their secrets.
	secrets := map[string]profileSecrets{}
	if ps, ok := s.store.(store.AuthProfileStore); ok {
		list, err := ps.ListAuthProfiles(ctx)
		if err != nil {
			return nil, err
		}
		for _, p := range list {
			b.profiles = append(b.profiles, stripProfile(p))
			sec := profileSecrets{Accounts: nonNil(slices.Clone(p.Accounts)), SecretVars: nonNilMap(p.SecretVars)}
			if len(p.Environments) > 0 {
				sec.Environments = make(map[string]profileEnvSecrets, len(p.Environments))
				for name, v := range p.Environments {
					sec.Environments[name] = profileEnvSecrets{Accounts: nonNil(slices.Clone(v.Accounts)), SecretVars: nonNilMap(v.SecretVars)}
				}
			}
			secrets[p.Name] = sec
		}
	}
	b.manifest.AuthProfiles = len(b.profiles)
	if passphrase != "" {
		plain, err := json.Marshal(secrets)
		if err != nil {
			return nil, err
		}
		blob, err := secret.SealWithPassphrase(passphrase, plain)
		if err != nil {
			return nil, err
		}
		b.secrets = &blob
		b.manifest.Secrets = true
	}

	// Environments: the saved configuration, else the built-in defaults.
	cfg := environ.Defaults()
	if ss, err := s.settingsStore(); err == nil {
		if cfg, err = environ.Load(ctx, ss); err != nil {
			return nil, err
		}
	}
	b.envs = exportEnvironments{Version: cfg.Version, Default: cfg.Default, Variables: nonNil(cfg.Variables),
		Environments: make([]exportEnvironment, 0, len(cfg.Environments))}
	for _, e := range cfg.Environments {
		b.envs.Environments = append(b.envs.Environments, exportEnvironment{Name: e.Name, Label: e.Label,
			Description: e.Description, Enabled: e.Enabled, Base: e.Base, Values: nonNilMap(e.Values)})
	}
	return b, nil
}

func nonNilMap(m map[string]string) map[string]string {
	if m == nil {
		return map[string]string{}
	}
	return m
}

// writeExport streams b as a ZIP. The status line is out before the first
// entry, so a later failure can only be logged: the unfinished ZIP tells the
// client.
func (s *server) writeExport(w http.ResponseWriter, r *http.Request, b *exportBundle) {
	ctx := r.Context()
	attachment(w, "application/zip", "goload-export-"+b.manifest.ExportedAt.Format(time.DateOnly)+".zip")
	zw := zip.NewWriter(w)
	fail := func(what string, err error) {
		s.log.Error("export failed", "what", what, "error", err)
	}
	put := func(name string, content []byte) error {
		f, err := zw.Create(name)
		if err != nil {
			return err
		}
		_, err = f.Write(content)
		return err
	}
	putJSON := func(name string, v any) error {
		j, err := json.MarshalIndent(v, "", "  ")
		if err != nil {
			return err
		}
		return put(name, append(j, '\n'))
	}
	if err := putJSON("manifest.json", b.manifest); err != nil {
		fail("manifest", err)
		return
	}
	for _, t := range b.tests {
		slug := b.slugs[t.ID]
		if err := put("tests/"+slug+".yaml", []byte(t.YAML)); err != nil {
			fail("test", err)
			return
		}
		for _, f := range t.Files {
			if checkFileName(f.Name) != nil {
				continue
			}
			content, err := s.store.GetFile(ctx, t.ID, f.Name)
			if err != nil {
				fail("file", err)
				return
			}
			if err := put(path.Join("tests", slug, f.Name), content); err != nil {
				fail("file", err)
				return
			}
		}
	}
	if err := putJSON("suites.json", b.suites); err != nil {
		fail("suites", err)
		return
	}
	if err := putJSON("schedules.json", b.schedules); err != nil {
		fail("schedules", err)
		return
	}
	if err := putJSON("environments.json", b.envs); err != nil {
		fail("environments", err)
		return
	}
	if err := putJSON("auth_profiles.json", b.profiles); err != nil {
		fail("auth profiles", err)
		return
	}
	if b.secrets != nil {
		if err := putJSON("secrets.json", b.secrets); err != nil {
			fail("secrets", err)
			return
		}
	}
	if err := zw.Close(); err != nil {
		fail("close", err)
		return
	}
	detail := fmt.Sprintf("%d tests exported", len(b.tests))
	if b.secrets != nil {
		detail += ", with auth profile secrets"
	}
	s.audit(r, model.AuditDataExport, "export", detail)
}

// handleExport streams a ZIP of tests: scenario YAML, data files, the suites
// that use them, their schedules, the environments and the auth profiles
// (without secrets).
func (s *server) handleExport(w http.ResponseWriter, r *http.Request) {
	var ids []string
	if q := strings.TrimSpace(r.URL.Query().Get("tests")); q != "" {
		ids = strings.Split(q, ",")
	}
	b, err := s.collectExport(r.Context(), ids, "")
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	s.writeExport(w, r, b)
}

// exportRequest is the body of POST /api/admin/export.
type exportRequest struct {
	// Tests are the test IDs to export; empty = every test.
	Tests []string `json:"tests"`
	// Passphrase, when set, adds the auth profile secrets (secrets.json),
	// encrypted with it. At least minPassphraseLen characters.
	Passphrase string `json:"passphrase"`
}

// handleExportPost is handleExport with a JSON body, so that a passphrase
// never appears in a URL: with a passphrase the ZIP also holds secrets.json.
func (s *server) handleExportPost(w http.ResponseWriter, r *http.Request) {
	var req exportRequest
	if err := decodeJSON(w, r, &req); err != nil {
		s.writeErr(w, r, err)
		return
	}
	if req.Passphrase != "" && utf8.RuneCountInString(req.Passphrase) < minPassphraseLen {
		s.writeErr(w, r, badRequest("passphrase must have at least %d characters", minPassphraseLen))
		return
	}
	b, err := s.collectExport(r.Context(), req.Tests, req.Passphrase)
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	s.writeExport(w, r, b)
}
