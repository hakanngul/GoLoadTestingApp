package api

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
	"github.com/hakanngul/GoLoadTestingApp/internal/store"
)

// cleanupYAML is a valid scenario against host with an optional data file.
func cleanupYAML(host, dataFile string) string {
	y := fmt.Sprintf(`
name: t
target:
  base_url: https://%s
load:
  model: closed
  stages:
    - {duration: 10s, target: 5}
    - {duration: 20s, target: 5}
steps:
  - path: /health
`, host)
	if dataFile != "" {
		y += fmt.Sprintf("data:\n  file: %s\n", dataFile)
	}
	return y
}

var cleanupDay = time.Date(2026, 11, 1, 10, 0, 0, 0, time.UTC)

// cleanupEnv is a tokEnv with auth on (master token) and helpers to seed
// and call the cleanup API.
type cleanupEnv struct {
	*tokEnv
}

func newCleanupEnv(t *testing.T, mutate ...func(*Config)) *cleanupEnv {
	t.Helper()
	return &cleanupEnv{newTokEnv(t, mutate...)}
}

func (e *cleanupEnv) test(t *testing.T, name, host, dataFile string) model.Test {
	t.Helper()
	tt, err := e.st.CreateTest(context.Background(), model.Test{Name: name, YAML: cleanupYAML(host, dataFile)})
	if err != nil {
		t.Fatal(err)
	}
	return tt
}

type runSpec struct {
	status   model.RunStatus
	at       time.Time
	requests int64
	errRate  float64
	seconds  int
	pinned   bool
}

// run creates a run of tt that started at spec.at and ran spec.seconds.
func (e *cleanupEnv) run(t *testing.T, tt model.Test, spec runSpec) model.Run {
	t.Helper()
	if spec.status == "" {
		spec.status = model.RunPassed
	}
	if spec.at.IsZero() {
		spec.at = cleanupDay
	}
	r := model.Run{TestID: tt.ID, TestName: tt.Name, Status: spec.status, YAML: tt.YAML, Workers: 1, StartedAt: spec.at}
	if spec.status.Finished() {
		fin := spec.at.Add(time.Duration(spec.seconds) * time.Second)
		r.FinishedAt = &fin
		r.Summary = &model.Summary{Requests: spec.requests, ErrorRate: spec.errRate}
	}
	created, err := e.st.CreateRun(context.Background(), r)
	if err != nil {
		t.Fatal(err)
	}
	if spec.pinned {
		on := true
		if created, err = e.st.UpdateRunMeta(context.Background(), created.ID, nil, nil, &on); err != nil {
			t.Fatal(err)
		}
	}
	return created
}

func (e *cleanupEnv) good(t *testing.T, tt model.Test, day int) model.Run {
	t.Helper()
	return e.run(t, tt, runSpec{at: cleanupDay.AddDate(0, 0, day), requests: 100, seconds: 60})
}

func (e *cleanupEnv) suite(t *testing.T, name string, tests ...model.Test) model.Suite {
	t.Helper()
	var items []model.SuiteItem
	for _, tt := range tests {
		items = append(items, model.SuiteItem{TestID: tt.ID})
	}
	su, err := e.st.CreateSuite(context.Background(), model.Suite{Name: name, Mode: model.SuiteSequential, Items: items})
	if err != nil {
		t.Fatal(err)
	}
	return su
}

func (e *cleanupEnv) suiteRun(t *testing.T, su model.Suite, status model.RunStatus) model.SuiteRun {
	t.Helper()
	r := model.SuiteRun{SuiteID: su.ID, SuiteName: su.Name, Status: status, Mode: su.Mode, StartedAt: cleanupDay}
	if status.Finished() {
		fin := cleanupDay.Add(time.Minute)
		r.FinishedAt = &fin
	}
	sr, err := e.st.CreateSuiteRun(context.Background(), r)
	if err != nil {
		t.Fatal(err)
	}
	return sr
}

func (e *cleanupEnv) schedule(t *testing.T, name string, tt *model.Test, su *model.Suite) model.Schedule {
	t.Helper()
	spec := model.ScheduleSpec{Name: name, Kind: model.ScheduleRecurring, Cron: "@daily", Timezone: "UTC"}
	if tt != nil {
		spec.TestID = tt.ID
	}
	if su != nil {
		spec.SuiteID = su.ID
	}
	sc, err := e.st.CreateSchedule(context.Background(), model.Schedule{ScheduleSpec: spec, Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	return sc
}

func (e *cleanupEnv) file(t *testing.T, tt model.Test, name, content string) {
	t.Helper()
	if err := e.st.PutFile(context.Background(), tt.ID, name, []byte(content)); err != nil {
		t.Fatal(err)
	}
}

func (e *cleanupEnv) token(t *testing.T, name string, expires *time.Time) model.APIToken {
	t.Helper()
	tok, err := e.st.CreateToken(context.Background(),
		model.APIToken{Name: name, Scope: model.ScopeRead, Prefix: "glt_" + name[:1], ExpiresAt: expires}, "hash-"+name)
	if err != nil {
		t.Fatal(err)
	}
	return tok
}

// post calls POST /api/admin/cleanup as the master token.
func (e *cleanupEnv) post(t *testing.T, body any) *httptest.ResponseRecorder {
	t.Helper()
	return e.as(t, master, "POST", "/api/admin/cleanup", body)
}

func (e *cleanupEnv) cleanup(t *testing.T, body any) cleanupResponse {
	t.Helper()
	rec := e.post(t, body)
	wantStatus(t, rec, http.StatusOK)
	return decode[cleanupResponse](t, rec)
}

func (e *cleanupEnv) summary(t *testing.T) cleanupSummary {
	t.Helper()
	rec := e.as(t, master, "GET", "/api/admin/cleanup/summary", nil)
	wantStatus(t, rec, http.StatusOK)
	return decode[cleanupSummary](t, rec)
}

func (e *cleanupEnv) cleanupAudit(t *testing.T) []model.AuditEntry {
	t.Helper()
	all, err := e.st.ListAudit(context.Background(), 500, 0)
	if err != nil {
		t.Fatal(err)
	}
	var out []model.AuditEntry
	for _, a := range all {
		if a.Action == model.AuditDataCleanup || a.Action == model.AuditDataExport {
			out = append(out, a)
		}
	}
	return out
}

func (e *cleanupEnv) runExists(id string) bool {
	_, err := e.st.GetRun(context.Background(), id)
	return err == nil
}

func (e *cleanupEnv) testExists(id string) bool {
	_, err := e.st.GetTest(context.Background(), id)
	return err == nil
}

func runIDs(r cleanupResponse) []string {
	var ids []string
	for _, it := range r.Runs {
		ids = append(ids, it.ID)
	}
	slices.Sort(ids)
	return ids
}

func ids(runs ...model.Run) []string {
	var out []string
	for _, r := range runs {
		out = append(out, r.ID)
	}
	slices.Sort(out)
	return out
}

func wantIDs(t *testing.T, what string, got, want []string) {
	t.Helper()
	if !slices.Equal(got, want) {
		t.Fatalf("%s = %v, want %v", what, got, want)
	}
}

func TestCleanupSummary(t *testing.T) {
	e := newCleanupEnv(t, func(c *Config) { c.AllowReset = true; c.Retention = 90 * 24 * time.Hour })
	a := e.test(t, "Stage - Carts", "stage.example.com", "users.csv")
	b := e.test(t, "Checkout", "www.shop.example", "")
	e.file(t, a, "users.csv", "id\n1\n")
	e.file(t, a, "old.csv", "0123456789") // 10 bytes, unused
	e.file(t, b, "extra.csv", "abc")      // 3 bytes, the scenario has no data section

	// Broken YAML: its file counts as used.
	broken, err := e.st.CreateTest(context.Background(), model.Test{Name: "Broken", YAML: "not: [valid"})
	if err != nil {
		t.Fatal(err)
	}
	e.file(t, broken, "keep.csv", "zz")

	a1 := e.run(t, a, runSpec{at: cleanupDay, requests: 100, seconds: 100, pinned: true})
	a2 := e.run(t, a, runSpec{at: cleanupDay.Add(time.Hour), requests: 100, seconds: 50})
	e.run(t, a, runSpec{at: cleanupDay.Add(2 * time.Hour), status: model.RunError, seconds: 5})               // problem
	e.run(t, a, runSpec{at: cleanupDay.Add(3 * time.Hour), status: model.RunFailed, requests: 0, seconds: 5}) // problem: no requests
	e.run(t, b, runSpec{at: cleanupDay, status: model.RunFailed, requests: 10, errRate: 1, seconds: 10})      // problem: all failed
	e.run(t, b, runSpec{at: cleanupDay.Add(time.Hour), status: model.RunRunning})                             // active
	if _, err := e.st.SetBaseline(context.Background(), a.ID, a2.ID); err != nil {
		t.Fatal(err)
	}
	_ = a1

	su := e.suite(t, "Smoke", a, b)
	e.suiteRun(t, su, model.RunPassed)
	e.suiteRun(t, su, model.RunRunning)
	e.schedule(t, "nightly", &a, nil)
	e.schedule(t, "suite nightly", nil, &su)

	e.token(t, "live", nil)
	past := time.Now().Add(-time.Hour)
	future := time.Now().Add(time.Hour)
	e.token(t, "old", &past)
	e.token(t, "later", &future)

	got := e.summary(t)
	if got.Store != "memory" || got.DBBytes != nil {
		t.Fatalf("store = %q, db_bytes = %v", got.Store, got.DBBytes)
	}
	want := cleanupSummary{
		Store: "memory",
		Runs:  6, ActiveRuns: 1, PinnedRuns: 1, BaselineRuns: 1, ProblemRuns: 3,
		Tests: 3, Suites: 1, SuiteRuns: 2, ActiveSuiteRuns: 1, Schedules: 2,
		Files: 4, FilesBytes: int64(len("id\n1\n") + 10 + 3 + 2), UnusedFiles: 2, UnusedFileBytes: 13,
		Tokens: 3, ExpiredTokens: 1,
		RetentionSeconds: 90 * 24 * 3600, ResetAllowed: true,
	}
	got.TopTests = nil
	if jsonOf(t, got) != jsonOf(t, want) {
		t.Fatalf("summary =\n%s\nwant\n%s", jsonOf(t, got), jsonOf(t, want))
	}

	top := e.summary(t).TopTests
	if len(top) != 2 || top[0].TestID != a.ID || top[0].Name != "Stage - Carts" || top[0].Runs != 4 ||
		top[0].RunSeconds != 160 || top[0].EstBytes != 160*4096 || top[1].TestID != b.ID || top[1].RunSeconds != 10 {
		t.Fatalf("top_tests = %+v", top)
	}
}

func mustUnmarshal(t *testing.T, b []byte, v any) {
	t.Helper()
	if err := json.Unmarshal(b, v); err != nil {
		t.Fatalf("unmarshal %q: %v", b, err)
	}
}

func jsonOf(t *testing.T, v any) string {
	t.Helper()
	return mustJSON(t, v)
}

func TestCleanupSummaryTopTestsLimit(t *testing.T) {
	e := newCleanupEnv(t)
	for i := range 12 {
		tt := e.test(t, fmt.Sprintf("t%02d", i), "a.example", "")
		e.run(t, tt, runSpec{at: cleanupDay, requests: 1, seconds: i + 1})
	}
	top := e.summary(t).TopTests
	if len(top) != 10 || top[0].Name != "t11" || top[9].Name != "t02" {
		t.Fatalf("top_tests = %+v", top)
	}
	if e.summary(t).ResetAllowed {
		t.Fatal("reset_allowed without the flag")
	}
}

func TestCleanupNothingSelected(t *testing.T) {
	e := newCleanupEnv(t)
	e.test(t, "t", "a.example", "")
	for _, body := range []any{
		`{}`,
		`{"dry_run": true}`,
		`{"runs": {"ids": []}}`,
		`{"runs": {"filter": {}}}`,
		`{"runs": {"include_pinned": true}}`,
		`{"files": {"unused": false, "items": []}}`,
		`{"tokens": {"expired": false}}`,
		`{"suite_runs": {"suite_id": "x"}}`,
	} {
		wantAPIError(t, e.post(t, body), http.StatusBadRequest, "nothing selected")
	}
	wantStatus(t, e.post(t, `{"bogus": 1}`), http.StatusBadRequest)
	wantStatus(t, e.post(t, ``), http.StatusBadRequest)
}

func TestCleanupBadFilter(t *testing.T) {
	e := newCleanupEnv(t)
	wantAPIError(t, e.post(t, `{"runs":{"filter":{"from":"yesterday"}}}`), http.StatusBadRequest,
		"runs.filter.from: use YYYY-MM-DD or an RFC 3339 time")
	wantAPIError(t, e.post(t, `{"runs":{"filter":{"to":"2026-13-45"}}}`), http.StatusBadRequest,
		"runs.filter.to: use YYYY-MM-DD or an RFC 3339 time")
	wantAPIError(t, e.post(t, `{"runs":{"filter":{"statuses":["passed","running"]}}}`), http.StatusBadRequest,
		"runs.filter.statuses")
	wantAPIError(t, e.post(t, `{"runs":{"filter":{"from":"2026-11-20","to":"2026-11-01"}}}`), http.StatusBadRequest,
		"runs.filter")
}

func TestCleanupDryRunChangesNothing(t *testing.T) {
	e := newCleanupEnv(t, func(c *Config) { c.AllowReset = true })
	a := e.test(t, "a", "a.example", "users.csv")
	e.file(t, a, "users.csv", "x")
	e.file(t, a, "unused.csv", "x")
	r1 := e.good(t, a, 0)
	e.good(t, a, 1)
	su := e.suite(t, "s", a)
	sr := e.suiteRun(t, su, model.RunPassed)
	sc := e.schedule(t, "n", &a, nil)
	past := time.Now().Add(-time.Hour)
	tok := e.token(t, "old", &past)

	before := e.summary(t)
	body := map[string]any{
		"dry_run":    true,
		"runs":       map[string]any{"ids": []string{r1.ID}},
		"tests":      map[string]any{"ids": []string{a.ID}},
		"suites":     map[string]any{"ids": []string{su.ID}},
		"suite_runs": map[string]any{"ids": []string{sr.ID}},
		"schedules":  map[string]any{"ids": []string{sc.ID}},
		"files":      map[string]any{"unused": true},
		"tokens":     map[string]any{"expired": true, "ids": []string{tok.ID}},
	}
	got := e.cleanup(t, body)
	if !got.DryRun || got.Reclaimed {
		t.Fatalf("dry run response = %+v", got)
	}
	want := cleanupCounts{Runs: 2, Tests: 1, Suites: 1, SuiteRuns: 1, Schedules: 1, Files: 2, Tokens: 1}
	if got.Deleted != want {
		t.Fatalf("deleted = %+v, want %+v", got.Deleted, want)
	}
	if len(got.Runs) != 2 || len(got.Tests) != 1 || got.Tests[0].Name != "a" || len(got.Suites) != 1 ||
		len(got.Schedules) != 1 || len(got.Files) != 2 || len(got.Tokens) != 1 || got.Tokens[0].Name != "old" {
		t.Fatalf("listed = %+v", got)
	}
	if after := e.summary(t); jsonOf(t, after) != jsonOf(t, before) {
		t.Fatalf("summary changed:\n%s\n%s", jsonOf(t, before), jsonOf(t, after))
	}
	if n := len(e.cleanupAudit(t)); n != 0 {
		t.Fatalf("dry run wrote %d audit entries", n)
	}
	// Reset dry run changes nothing either.
	got = e.cleanup(t, map[string]any{"dry_run": true, "reset": true})
	if got.Deleted.Runs != 2 || got.Deleted.Tests != 1 {
		t.Fatalf("reset dry run = %+v", got.Deleted)
	}
	if after := e.summary(t); jsonOf(t, after) != jsonOf(t, before) {
		t.Fatal("reset dry run changed data")
	}
}

func TestCleanupRunsByIDs(t *testing.T) {
	e := newCleanupEnv(t)
	a := e.test(t, "a", "a.example", "")
	r1, r2, r3 := e.good(t, a, 0), e.good(t, a, 1), e.good(t, a, 2)
	// Cache something for r1 to see it forgotten: a report build.
	if rec := e.as(t, master, "GET", "/api/runs/"+r1.ID+"/report", nil); rec.Code != http.StatusOK && rec.Code != http.StatusNotFound {
		t.Fatalf("report = %d", rec.Code)
	}

	got := e.cleanup(t, map[string]any{"runs": map[string]any{"ids": []string{r1.ID, r3.ID, missingRunID}}})
	if got.Deleted != (cleanupCounts{Runs: 2}) || got.DryRun {
		t.Fatalf("deleted = %+v", got.Deleted)
	}
	wantIDs(t, "listed", runIDs(got), ids(r1, r3))
	if got.Runs[0].ID != r3.ID || got.Runs[0].TestName != "a" || got.Runs[0].Status != model.RunPassed ||
		!got.Runs[0].StartedAt.Equal(r3.StartedAt) {
		t.Fatalf("newest first: %+v", got.Runs)
	}
	if e.runExists(r1.ID) || e.runExists(r3.ID) || !e.runExists(r2.ID) {
		t.Fatal("wrong runs deleted")
	}
	if !e.testExists(a.ID) {
		t.Fatal("test deleted")
	}
}

const missingRunID = "00000000-0000-4000-8000-000000000000"

func TestCleanupRunFilters(t *testing.T) {
	e := newCleanupEnv(t)
	a := e.test(t, "a", "stage.example.com", "")
	b := e.test(t, "b", "www.Other.Example", "") // www. and upper case in the scenario
	day := func(d, h int) time.Time { return cleanupDay.AddDate(0, 0, d).Add(time.Duration(h) * time.Hour) }
	a1 := e.run(t, a, runSpec{at: day(0, 0), requests: 10, seconds: 5})                                        // Nov 1
	a2 := e.run(t, a, runSpec{at: day(9, 0), status: model.RunFailed, requests: 10, seconds: 5})               // Nov 10
	a3 := e.run(t, a, runSpec{at: day(14, 0), status: model.RunError, seconds: 5})                             // Nov 15
	a4 := e.run(t, a, runSpec{at: day(19, 2), requests: 0, seconds: 5})                                        // Nov 20 12:00, no requests
	b1 := e.run(t, b, runSpec{at: day(4, 0), requests: 10, seconds: 5})                                        // Nov 5
	b2 := e.run(t, b, runSpec{at: day(24, 0), status: model.RunStopped, requests: 10, errRate: 1, seconds: 5}) // Nov 25
	all := []model.Run{a1, a2, a3, a4, b1, b2}
	_ = all

	cases := []struct {
		name   string
		filter map[string]any
		want   []model.Run
	}{
		{"test_id", map[string]any{"test_id": a.ID}, []model.Run{a1, a2, a3, a4}},
		{"status passed", map[string]any{"statuses": []string{"passed"}}, []model.Run{a1, a4, b1}},
		{"statuses", map[string]any{"statuses": []string{"failed", "stopped", "error"}}, []model.Run{a2, a3, b2}},
		{"from date", map[string]any{"from": "2026-11-10"}, []model.Run{a2, a3, a4, b2}},
		{"to date is end of day", map[string]any{"to": "2026-11-20"}, []model.Run{a1, a2, a3, a4, b1}},
		{"to date before the day", map[string]any{"to": "2026-11-19"}, []model.Run{a1, a2, a3, b1}},
		{"from and to", map[string]any{"from": "2026-11-05", "to": "2026-11-15"}, []model.Run{a2, a3, b1}},
		{"RFC 3339", map[string]any{"from": "2026-11-20T11:00:00Z", "to": "2026-11-20T12:00:00Z"}, []model.Run{a4}},
		{"host", map[string]any{"host": "stage.example.com"}, []model.Run{a1, a2, a3, a4}},
		{"host with www and case", map[string]any{"host": "WWW.Stage.example.com"}, []model.Run{a1, a2, a3, a4}},
		{"host of a www scenario", map[string]any{"host": "other.example"}, []model.Run{b1, b2}},
		{"host with www of a www scenario", map[string]any{"host": "www.other.example"}, []model.Run{b1, b2}},
		{"unknown host", map[string]any{"host": "nope.example"}, nil},
		{"problem", map[string]any{"problem": true}, []model.Run{a3, a4, b2}},
		{"problem of one test", map[string]any{"test_id": a.ID, "problem": true}, []model.Run{a3, a4}},
		{"all fields", map[string]any{"test_id": a.ID, "statuses": []string{"passed"}, "from": "2026-11-15", "host": "stage.example.com", "problem": true}, []model.Run{a4}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got := e.cleanup(t, map[string]any{"dry_run": true, "runs": map[string]any{"filter": c.filter}})
			wantIDs(t, "runs", runIDs(got), ids(c.want...))
			if got.Deleted.Runs != len(c.want) {
				t.Fatalf("deleted.runs = %d, want %d", got.Deleted.Runs, len(c.want))
			}
		})
	}

	// Ids and filter are a union.
	got := e.cleanup(t, map[string]any{"dry_run": true, "runs": map[string]any{
		"ids": []string{a1.ID, b1.ID}, "filter": map[string]any{"problem": true}}})
	wantIDs(t, "union", runIDs(got), ids(a1, b1, a3, a4, b2))

	// A real filtered delete.
	got = e.cleanup(t, map[string]any{"runs": map[string]any{"filter": map[string]any{"problem": true}}})
	if got.Deleted.Runs != 3 {
		t.Fatalf("deleted = %+v", got.Deleted)
	}
	for _, r := range []model.Run{a3, a4, b2} {
		if e.runExists(r.ID) {
			t.Fatalf("problem run %s survived", r.ID)
		}
	}
	for _, r := range []model.Run{a1, a2, b1} {
		if !e.runExists(r.ID) {
			t.Fatalf("run %s deleted", r.ID)
		}
	}
}

func TestCleanupRunListLimit(t *testing.T) {
	e := newCleanupEnv(t)
	a := e.test(t, "a", "a.example", "")
	for i := range 205 {
		e.run(t, a, runSpec{at: cleanupDay.Add(time.Duration(i) * time.Minute), requests: 1, seconds: 1})
	}
	got := e.cleanup(t, map[string]any{"dry_run": true, "runs": map[string]any{"filter": map[string]any{"test_id": a.ID}}})
	if got.Deleted.Runs != 205 || len(got.Runs) != 200 {
		t.Fatalf("deleted = %d, listed = %d", got.Deleted.Runs, len(got.Runs))
	}
	if got.Runs[0].StartedAt.Before(got.Runs[199].StartedAt) {
		t.Fatal("not newest first")
	}
}

func TestCleanupPinnedAndBaselines(t *testing.T) {
	e := newCleanupEnv(t)
	a := e.test(t, "a", "a.example", "")
	plain := e.good(t, a, 0)
	pinned := e.run(t, a, runSpec{at: cleanupDay.AddDate(0, 0, 1), requests: 1, seconds: 1, pinned: true})
	base := e.good(t, a, 2)
	if _, err := e.st.SetBaseline(context.Background(), a.ID, base.ID); err != nil {
		t.Fatal(err)
	}
	filter := map[string]any{"test_id": a.ID}
	run := func(dry bool, pin, bl bool) cleanupResponse {
		return e.cleanup(t, map[string]any{"dry_run": dry, "runs": map[string]any{
			"filter": filter, "include_pinned": pin, "include_baselines": bl}})
	}

	got := run(true, false, false)
	wantIDs(t, "default", runIDs(got), ids(plain))
	if got.Skipped != (cleanupSkipped{Pinned: 1, Baselines: 1}) {
		t.Fatalf("skipped = %+v", got.Skipped)
	}
	got = run(true, true, false)
	wantIDs(t, "include pinned", runIDs(got), ids(plain, pinned))
	if got.Skipped != (cleanupSkipped{Baselines: 1}) {
		t.Fatalf("skipped = %+v", got.Skipped)
	}
	got = run(true, false, true)
	wantIDs(t, "include baselines", runIDs(got), ids(plain, base))
	if got.Skipped != (cleanupSkipped{Pinned: 1}) {
		t.Fatalf("skipped = %+v", got.Skipped)
	}

	// Real, default: pinned and baseline stay.
	run(false, false, false)
	if e.runExists(plain.ID) || !e.runExists(pinned.ID) || !e.runExists(base.ID) {
		t.Fatal("default cleanup deleted a protected run")
	}
	// Explicit ids are protected too.
	got = e.cleanup(t, map[string]any{"runs": map[string]any{"ids": []string{pinned.ID, base.ID}}})
	if got.Deleted.Runs != 0 || got.Skipped.Pinned != 1 || got.Skipped.Baselines != 1 {
		t.Fatalf("ids = %+v / %+v", got.Deleted, got.Skipped)
	}
	// With both flags they go, and the test's baseline is cleared.
	got = run(false, true, true)
	if got.Deleted.Runs != 2 || e.runExists(pinned.ID) || e.runExists(base.ID) {
		t.Fatalf("include flags: %+v", got.Deleted)
	}
	if tt, _ := e.st.GetTest(context.Background(), a.ID); tt.BaselineRunID != "" {
		t.Fatalf("baseline = %q", tt.BaselineRunID)
	}
}

func TestCleanupSkipsActive(t *testing.T) {
	e := newCleanupEnv(t)
	a := e.test(t, "a", "a.example", "")
	b := e.test(t, "b", "b.example", "")
	done := e.good(t, a, 0)
	running := e.run(t, a, runSpec{status: model.RunRunning, at: cleanupDay.AddDate(0, 0, 1)})
	queued := e.run(t, b, runSpec{status: model.RunQueued, at: cleanupDay})
	live := e.good(t, b, 1) // finished in the store, still held by the runner
	e.runner.activate(live.ID)

	got := e.cleanup(t, map[string]any{"runs": map[string]any{"ids": []string{done.ID, running.ID, queued.ID, live.ID}}})
	if got.Deleted.Runs != 1 || got.Skipped.Active != 3 {
		t.Fatalf("deleted = %+v, skipped = %+v", got.Deleted, got.Skipped)
	}
	if e.runExists(done.ID) || !e.runExists(running.ID) || !e.runExists(queued.ID) || !e.runExists(live.ID) {
		t.Fatal("wrong runs deleted")
	}

	// A filter that matches active runs reports them as skipped.
	got = e.cleanup(t, map[string]any{"dry_run": true, "runs": map[string]any{"filter": map[string]any{"test_id": a.ID}}})
	if got.Deleted.Runs != 0 || got.Skipped.Active != 1 {
		t.Fatalf("filter: %+v / %+v", got.Deleted, got.Skipped)
	}

	// Tests with an active run stay, with all their runs.
	got = e.cleanup(t, map[string]any{"tests": map[string]any{"ids": []string{a.ID, b.ID}}})
	if got.Deleted.Tests != 0 || got.Skipped.Active != 2 || !e.testExists(a.ID) || !e.testExists(b.ID) {
		t.Fatalf("tests: %+v / %+v", got.Deleted, got.Skipped)
	}
	// Reset keeps them as well.
	e2 := newCleanupEnv(t, func(c *Config) { c.AllowReset = true })
	c := e2.test(t, "c", "c.example", "")
	d := e2.test(t, "d", "d.example", "")
	e2.good(t, c, 0)
	e2.run(t, d, runSpec{status: model.RunRunning})
	got = e2.cleanup(t, map[string]any{"reset": true})
	if got.Deleted.Tests != 1 || got.Skipped.Active != 1 || e2.testExists(c.ID) || !e2.testExists(d.ID) {
		t.Fatalf("reset: %+v / %+v", got.Deleted, got.Skipped)
	}
}

func TestCleanupTestsCascade(t *testing.T) {
	e := newCleanupEnv(t)
	a := e.test(t, "a", "a.example", "users.csv")
	b := e.test(t, "b", "b.example", "")
	e.file(t, a, "users.csv", "1")
	e.file(t, a, "other.csv", "2")
	ra1, ra2 := e.good(t, a, 0), e.run(t, a, runSpec{at: cleanupDay.AddDate(0, 0, 1), requests: 1, seconds: 1, pinned: true})
	if _, err := e.st.SetBaseline(context.Background(), a.ID, ra1.ID); err != nil {
		t.Fatal(err)
	}
	rb := e.good(t, b, 0)
	sa := e.schedule(t, "sa", &a, nil)
	sb := e.schedule(t, "sb", &b, nil)
	su := e.suite(t, "uses a", a)

	// The run and the schedule are also selected: counted once.
	got := e.cleanup(t, map[string]any{
		"tests":     map[string]any{"ids": []string{a.ID}},
		"runs":      map[string]any{"ids": []string{ra1.ID}},
		"schedules": map[string]any{"ids": []string{sa.ID}},
		"files":     map[string]any{"unused": true},
	})
	if got.Deleted != (cleanupCounts{Runs: 2, Tests: 1, Schedules: 1, Files: 2}) {
		t.Fatalf("deleted = %+v", got.Deleted)
	}
	// Pinned and baseline runs of a deleted test go with it.
	if got.Skipped != (cleanupSkipped{}) {
		t.Fatalf("skipped = %+v", got.Skipped)
	}
	if len(got.Tests) != 1 || got.Tests[0].ID != a.ID || len(got.Files) != 2 || got.Files[0].TestName != "a" {
		t.Fatalf("listed = %+v", got)
	}
	if e.testExists(a.ID) || e.runExists(ra1.ID) || e.runExists(ra2.ID) {
		t.Fatal("test or its runs survived")
	}
	if _, err := e.st.GetSchedule(context.Background(), sa.ID); err == nil {
		t.Fatal("schedule of the test survived")
	}
	if !e.testExists(b.ID) || !e.runExists(rb.ID) {
		t.Fatal("other test affected")
	}
	if _, err := e.st.GetSchedule(context.Background(), sb.ID); err != nil {
		t.Fatalf("other schedule: %v", err)
	}
	// The suite stays, its item still points at the deleted test.
	if _, err := e.st.GetSuite(context.Background(), su.ID); err != nil {
		t.Fatalf("suite: %v", err)
	}
}

func TestCleanupSuites(t *testing.T) {
	e := newCleanupEnv(t)
	a := e.test(t, "a", "a.example", "")
	su1 := e.suite(t, "one", a)
	su2 := e.suite(t, "two", a)
	busy := e.suite(t, "busy", a)
	e.suiteRun(t, su1, model.RunPassed)
	e.suiteRun(t, su1, model.RunFailed)
	keep := e.suiteRun(t, su2, model.RunPassed)
	e.suiteRun(t, busy, model.RunRunning)
	sch := e.schedule(t, "suite sched", nil, &su1)
	run := e.good(t, a, 0)

	got := e.cleanup(t, map[string]any{"suites": map[string]any{"ids": []string{su1.ID, busy.ID}}})
	if got.Deleted != (cleanupCounts{Suites: 1, SuiteRuns: 2, Schedules: 1}) || got.Skipped.Active != 1 {
		t.Fatalf("deleted = %+v, skipped = %+v", got.Deleted, got.Skipped)
	}
	if len(got.Suites) != 1 || got.Suites[0].Name != "one" || len(got.Schedules) != 1 {
		t.Fatalf("listed = %+v", got)
	}
	ctx := context.Background()
	if _, err := e.st.GetSuite(ctx, su1.ID); err == nil {
		t.Fatal("suite survived")
	}
	if _, err := e.st.GetSchedule(ctx, sch.ID); err == nil {
		t.Fatal("suite schedule survived")
	}
	if _, err := e.st.GetSuite(ctx, busy.ID); err != nil {
		t.Fatal("busy suite deleted")
	}
	if _, err := e.st.GetSuiteRun(ctx, keep.ID); err != nil {
		t.Fatal("run of another suite deleted")
	}
	if !e.testExists(a.ID) || !e.runExists(run.ID) {
		t.Fatal("tests or runs affected by suite deletion")
	}
}

func TestCleanupSuiteRuns(t *testing.T) {
	e := newCleanupEnv(t)
	a := e.test(t, "a", "a.example", "")
	su1, su2 := e.suite(t, "one", a), e.suite(t, "two", a)
	r1 := e.suiteRun(t, su1, model.RunPassed)
	r2 := e.suiteRun(t, su1, model.RunFailed)
	r3 := e.suiteRun(t, su1, model.RunRunning)
	r4 := e.suiteRun(t, su2, model.RunPassed)
	r5 := e.suiteRun(t, su2, model.RunStopped)
	ctx := context.Background()
	exists := func(id string) bool { _, err := e.st.GetSuiteRun(ctx, id); return err == nil }

	// By id; an active one is skipped.
	got := e.cleanup(t, map[string]any{"suite_runs": map[string]any{"ids": []string{r1.ID, r3.ID}}})
	if got.Deleted != (cleanupCounts{SuiteRuns: 1}) || got.Skipped.Active != 1 || exists(r1.ID) || !exists(r3.ID) {
		t.Fatalf("ids: %+v / %+v", got.Deleted, got.Skipped)
	}
	// All finished of one suite.
	got = e.cleanup(t, map[string]any{"suite_runs": map[string]any{"all_finished": true, "suite_id": su2.ID}})
	if got.Deleted.SuiteRuns != 2 || exists(r4.ID) || exists(r5.ID) || !exists(r2.ID) {
		t.Fatalf("suite_id: %+v", got.Deleted)
	}
	// All finished: the running one stays and is not reported (not selected).
	got = e.cleanup(t, map[string]any{"suite_runs": map[string]any{"all_finished": true}})
	if got.Deleted.SuiteRuns != 1 || exists(r2.ID) || !exists(r3.ID) || got.Skipped.Active != 0 {
		t.Fatalf("all_finished: %+v / %+v", got.Deleted, got.Skipped)
	}
	if _, err := e.st.GetSuite(ctx, su1.ID); err != nil {
		t.Fatal("suite deleted")
	}
}

func TestCleanupSchedules(t *testing.T) {
	e := newCleanupEnv(t)
	a := e.test(t, "a", "a.example", "")
	su := e.suite(t, "s", a)
	s1, s2, s3 := e.schedule(t, "one", &a, nil), e.schedule(t, "two", &a, nil), e.schedule(t, "three", nil, &su)
	got := e.cleanup(t, map[string]any{"schedules": map[string]any{"ids": []string{s1.ID, s3.ID, missingRunID}}})
	if got.Deleted != (cleanupCounts{Schedules: 2}) || len(got.Schedules) != 2 {
		t.Fatalf("deleted = %+v", got.Deleted)
	}
	ctx := context.Background()
	if _, err := e.st.GetSchedule(ctx, s1.ID); err == nil {
		t.Fatal("s1 survived")
	}
	if _, err := e.st.GetSchedule(ctx, s2.ID); err != nil {
		t.Fatal("s2 deleted")
	}
	if !e.testExists(a.ID) {
		t.Fatal("test deleted")
	}
}

func TestCleanupFiles(t *testing.T) {
	e := newCleanupEnv(t)
	a := e.test(t, "a", "a.example", "data/users.csv") // the path's base name is the file
	b := e.test(t, "b", "b.example", "")
	broken, err := e.st.CreateTest(context.Background(), model.Test{Name: "broken", YAML: "not: [valid"})
	if err != nil {
		t.Fatal(err)
	}
	e.file(t, a, "users.csv", "1")
	e.file(t, a, "unused.csv", "22")
	e.file(t, b, "x.csv", "3")
	e.file(t, b, "y.csv", "4")
	e.file(t, broken, "z.csv", "5")
	ctx := context.Background()
	has := func(tt model.Test, name string) bool { _, err := e.st.GetFile(ctx, tt.ID, name); return err == nil }

	got := e.cleanup(t, map[string]any{"dry_run": true, "files": map[string]any{"unused": true}})
	if got.Deleted.Files != 3 || len(got.Files) != 3 {
		t.Fatalf("dry run = %+v", got.Files)
	}
	got = e.cleanup(t, map[string]any{"files": map[string]any{"unused": true}})
	if got.Deleted != (cleanupCounts{Files: 3}) {
		t.Fatalf("deleted = %+v", got.Deleted)
	}
	if !has(a, "users.csv") || has(a, "unused.csv") || has(b, "x.csv") || has(b, "y.csv") || !has(broken, "z.csv") {
		t.Fatal("wrong files deleted")
	}

	// Explicit files, including one that does not exist and a used one.
	e.file(t, b, "again.csv", "6")
	got = e.cleanup(t, map[string]any{"files": map[string]any{"items": []map[string]any{
		{"test_id": b.ID, "name": "again.csv"},
		{"test_id": b.ID, "name": "ghost.csv"},
		{"test_id": missingRunID, "name": "x.csv"},
		{"test_id": a.ID, "name": "users.csv"},
	}}})
	if got.Deleted.Files != 2 || has(b, "again.csv") || has(a, "users.csv") {
		t.Fatalf("explicit: %+v", got.Deleted)
	}
	if len(got.Files) != 2 || got.Files[0].TestName == "" {
		t.Fatalf("listed = %+v", got.Files)
	}
	wantAPIError(t, e.post(t, `{"files":{"items":[{"test_id":"x"}]}}`), http.StatusBadRequest, "files.items")
}

func TestCleanupTokens(t *testing.T) {
	e := newCleanupEnv(t)
	past := time.Now().Add(-time.Hour)
	future := time.Now().Add(time.Hour)
	live := e.token(t, "live", nil)
	old := e.token(t, "old", &past)
	later := e.token(t, "later", &future)
	ctx := context.Background()

	got := e.cleanup(t, map[string]any{"tokens": map[string]any{"expired": true}})
	if got.Deleted != (cleanupCounts{Tokens: 1}) || len(got.Tokens) != 1 || got.Tokens[0].Name != "old" {
		t.Fatalf("expired: %+v", got)
	}
	toks, _ := e.st.ListTokens(ctx)
	if len(toks) != 2 {
		t.Fatalf("tokens = %d", len(toks))
	}
	_ = old

	// By id (also a live one), unknown ids are ignored.
	got = e.cleanup(t, map[string]any{"tokens": map[string]any{"ids": []string{live.ID, missingRunID}}})
	if got.Deleted.Tokens != 1 {
		t.Fatalf("ids: %+v", got.Deleted)
	}
	if toks, _ = e.st.ListTokens(ctx); len(toks) != 1 || toks[0].ID != later.ID {
		t.Fatalf("tokens = %+v", toks)
	}
}

// A revoked token stops working at once: the token cache forgets it.
func TestCleanupTokenCacheForgets(t *testing.T) {
	e := newCleanupEnv(t)
	res := e.mint(t, "ci", model.ScopeRead, 0)
	wantStatus(t, e.as(t, res.Secret, "GET", "/api/tests", nil), http.StatusOK) // now cached
	e.cleanup(t, map[string]any{"tokens": map[string]any{"ids": []string{res.Token.ID}}})
	wantStatus(t, e.as(t, res.Secret, "GET", "/api/tests", nil), http.StatusUnauthorized)
}

func TestCleanupReset(t *testing.T) {
	// Disabled by default.
	off := newCleanupEnv(t)
	off.test(t, "a", "a.example", "")
	wantAPIError(t, off.post(t, `{"reset": true}`), http.StatusForbidden,
		"full reset is disabled on this server; start it with GOLOAD_ALLOW_RESET=1")
	wantAPIError(t, off.post(t, `{"reset": true, "dry_run": true}`), http.StatusForbidden, "GOLOAD_ALLOW_RESET=1")
	if off.summary(t).Tests != 1 {
		t.Fatal("data changed")
	}

	e := newCleanupEnv(t, func(c *Config) { c.AllowReset = true })
	if _, err := EnsureDefaultSuperadmin(context.Background(), e.st, "", DefaultSuperadminPassword); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	a := e.test(t, "a", "a.example", "users.csv")
	b := e.test(t, "b", "b.example", "")
	e.file(t, a, "users.csv", "1")
	e.file(t, b, "x.csv", "2")
	pinned := e.run(t, a, runSpec{requests: 1, seconds: 1, pinned: true})
	base := e.good(t, a, 1)
	if _, err := e.st.SetBaseline(ctx, a.ID, base.ID); err != nil {
		t.Fatal(err)
	}
	e.good(t, b, 0)
	su := e.suite(t, "s", a, b)
	e.suiteRun(t, su, model.RunPassed)
	e.schedule(t, "n", &a, nil)
	e.schedule(t, "s", nil, &su)
	tok := e.mint(t, "keep-me", model.ScopeRead, 0)
	if err := e.st.SetSettings(ctx, "test", map[string]string{model.SettingPalette: "ocean"}); err != nil {
		t.Fatal(err)
	}
	if _, err := e.st.CreateNotificationChannel(ctx, model.NotificationChannel{Name: "slack", Kind: model.NotifyWebhook,
		URL: "https://hooks.example/x", Events: []string{"run.finished"}, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	if err := e.st.AppendAudit(ctx, model.AuditEntry{Actor: "me", Action: "setting.changed", Target: "x"}); err != nil {
		t.Fatal(err)
	}
	users, _ := e.st.ListUsers(ctx)
	_ = pinned

	got := e.cleanup(t, map[string]any{"reset": true})
	want := cleanupCounts{Runs: 3, Tests: 2, Suites: 1, SuiteRuns: 1, Schedules: 2, Files: 2}
	if got.Deleted != want {
		t.Fatalf("deleted = %+v, want %+v", got.Deleted, want)
	}
	sum := e.summary(t)
	if sum.Runs+sum.Tests+sum.Suites+sum.SuiteRuns+sum.Schedules+sum.Files != 0 {
		t.Fatalf("data left: %+v", sum)
	}
	// Everything outside the reset stays.
	if after, _ := e.st.ListUsers(ctx); len(after) != len(users) || len(users) == 0 {
		t.Fatalf("users: %d -> %d", len(users), len(after))
	}
	if toks, _ := e.st.ListTokens(ctx); len(toks) != 1 || toks[0].Name != "keep-me" {
		t.Fatalf("tokens = %+v", toks)
	}
	wantStatus(t, e.as(t, tok.Secret, "GET", "/api/tests", nil), http.StatusOK)
	if st, _ := e.st.ListSettings(ctx); len(st) != 1 {
		t.Fatalf("settings = %+v", st)
	}
	if ch, _ := e.st.ListNotificationChannels(ctx); len(ch) != 1 {
		t.Fatalf("channels = %+v", ch)
	}
	all, _ := e.st.ListAudit(ctx, 500, 0)
	var kept, reset bool
	for _, a := range all {
		kept = kept || a.Action == "setting.changed"
		reset = reset || (a.Action == model.AuditDataCleanup && a.Target == "reset")
	}
	if !kept || !reset {
		t.Fatalf("audit = %+v", all)
	}
}

func TestCleanupAudit(t *testing.T) {
	e := newCleanupEnv(t)
	a := e.test(t, "a", "a.example", "")
	r := e.good(t, a, 0)
	e.good(t, a, 1)
	wantStatus(t, e.post(t, map[string]any{"dry_run": true, "runs": map[string]any{"ids": []string{r.ID}}}), http.StatusOK)
	if len(e.cleanupAudit(t)) != 0 {
		t.Fatal("dry run audited")
	}
	secret := e.token(t, "super-secret-name", nil)
	e.cleanup(t, map[string]any{
		"runs":   map[string]any{"ids": []string{r.ID}},
		"tokens": map[string]any{"ids": []string{secret.ID}},
	})
	entries := e.cleanupAudit(t)
	if len(entries) != 1 {
		t.Fatalf("audit = %+v", entries)
	}
	got := entries[0]
	if got.Action != "data.cleanup" || got.Target != "cleanup" || got.Actor != "admin" ||
		got.Detail != "deleted: runs 1, tests 0, suites 0, suite runs 0, schedules 0, files 0, tokens 1" {
		t.Fatalf("entry = %+v", got)
	}
	if strings.Contains(got.Detail, "super-secret-name") {
		t.Fatal("token name in the audit detail")
	}
}

func TestCleanupScopes(t *testing.T) {
	e := &cleanupEnv{newUserEnv(t, func(c *Config) { c.AllowReset = true })}
	admin := e.login(t, DefaultSuperadminEmail, DefaultSuperadminPassword)
	member := e.register(t, "Mia Member", "mia@example.com")
	writeTok := e.mint(t, "writer", model.ScopeWrite, 0)
	adminTok := e.mint(t, "adm", model.ScopeAdmin, 0)
	a := e.test(t, "a", "a.example", "")

	body := map[string]any{"dry_run": true, "tests": map[string]any{"ids": []string{a.ID}}}
	for _, c := range []struct {
		who, secret string
		want        int
	}{
		{"member", member.Token, http.StatusForbidden},
		{"write token", writeTok.Secret, http.StatusForbidden},
		{"anonymous", "", http.StatusUnauthorized},
		{"superadmin", admin.Token, http.StatusOK},
		{"admin token", adminTok.Secret, http.StatusOK},
		{"master", master, http.StatusOK},
	} {
		if rec := e.as(t, c.secret, "POST", "/api/admin/cleanup", body); rec.Code != c.want {
			t.Errorf("%s POST cleanup = %d, want %d: %s", c.who, rec.Code, c.want, rec.Body.String())
		}
		if rec := e.as(t, c.secret, "GET", "/api/admin/cleanup/summary", nil); rec.Code != c.want {
			t.Errorf("%s GET summary = %d, want %d", c.who, rec.Code, c.want)
		}
		if rec := e.as(t, c.secret, "GET", "/api/admin/export", nil); rec.Code != c.want {
			t.Errorf("%s GET export = %d, want %d", c.who, rec.Code, c.want)
		}
		if rec := e.as(t, c.secret, "POST", "/api/admin/export", `{}`); rec.Code != c.want {
			t.Errorf("%s POST export = %d, want %d", c.who, rec.Code, c.want)
		}
		if rec := e.as(t, c.secret, "POST", "/api/admin/import", ""); c.want == http.StatusOK && rec.Code != http.StatusBadRequest ||
			c.want != http.StatusOK && rec.Code != c.want {
			t.Errorf("%s POST import = %d (want %d, or 400 for an empty body when allowed)", c.who, rec.Code, c.want)
		}
	}
	if !e.testExists(a.ID) {
		t.Fatal("test deleted by a dry run")
	}
	// A member cannot reset either.
	wantStatus(t, e.as(t, member.Token, "POST", "/api/admin/cleanup", `{"reset":true}`), http.StatusForbidden)
	if !isAdminRoute("/api/admin/cleanup") || !isAdminRoute("/api/admin/export") || isAdminRoute("/api/administrators") {
		t.Fatal("isAdminRoute")
	}
}

func (e *cleanupEnv) export(t *testing.T, query string) (*httptest.ResponseRecorder, map[string][]byte) {
	t.Helper()
	rec := e.as(t, master, "GET", "/api/admin/export"+query, nil)
	files := map[string][]byte{}
	if rec.Code != http.StatusOK {
		return rec, files
	}
	zr, err := zip.NewReader(bytes.NewReader(rec.Body.Bytes()), int64(rec.Body.Len()))
	if err != nil {
		t.Fatalf("zip: %v", err)
	}
	for _, f := range zr.File {
		rc, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		b, _ := io.ReadAll(rc)
		rc.Close()
		files[f.Name] = b
	}
	return rec, files
}

func TestExport(t *testing.T) {
	e := newCleanupEnv(t)
	a := e.test(t, "Stage - Carts", "stage.example", "users.csv")
	b := e.test(t, "Checkout", "shop.example", "")
	c := e.test(t, "Stage / Carts", "other.example", "") // same slug as a
	e.file(t, a, "users.csv", "id,name\n1,x\n")
	e.file(t, a, "other.csv", "9")
	su := e.suite(t, "Smoke", a, b)
	e.suite(t, "Only c", c)
	e.schedule(t, "nightly", &a, nil)
	e.schedule(t, "other nightly", &c, nil)
	e.schedule(t, "suite nightly", nil, &su)
	e.good(t, a, 0)

	rec, files := e.export(t, "?tests="+a.ID+","+b.ID)
	if ct := rec.Header().Get("Content-Type"); ct != "application/zip" {
		t.Fatalf("Content-Type = %q", ct)
	}
	wantName := "goload-export-" + time.Now().UTC().Format("2006-01-02") + ".zip"
	if cd := rec.Header().Get("Content-Disposition"); cd != `attachment; filename="`+wantName+`"` {
		t.Fatalf("Content-Disposition = %q", cd)
	}
	var names []string
	for n := range files {
		names = append(names, n)
	}
	slices.Sort(names)
	wantIDs(t, "entries", names, []string{
		"auth_profiles.json", "environments.json", "manifest.json", "schedules.json", "suites.json",
		"tests/Checkout.yaml", "tests/Stage-Carts.yaml", "tests/Stage-Carts/other.csv", "tests/Stage-Carts/users.csv",
	})
	if string(files["tests/Stage-Carts.yaml"]) != a.YAML || string(files["tests/Checkout.yaml"]) != b.YAML {
		t.Fatal("yaml differs")
	}
	if string(files["tests/Stage-Carts/users.csv"]) != "id,name\n1,x\n" || string(files["tests/Stage-Carts/other.csv"]) != "9" {
		t.Fatal("data file differs")
	}
	var man struct {
		ExportedAt time.Time `json:"exported_at"`
		Version    string    `json:"version"`
		Tests      []struct {
			ID, Name, File string
		} `json:"tests"`
		Suites []struct{ ID, Name string } `json:"suites"`
	}
	mustUnmarshal(t, files["manifest.json"], &man)
	if man.Version != "test" || man.ExportedAt.IsZero() || len(man.Tests) != 2 || len(man.Suites) != 1 || man.Suites[0].Name != "Smoke" {
		t.Fatalf("manifest = %+v", man)
	}
	if man.Tests[0].ID != a.ID && man.Tests[1].ID != a.ID {
		t.Fatalf("manifest tests = %+v", man.Tests)
	}
	for _, mt := range man.Tests {
		if _, ok := files[mt.File]; !ok {
			t.Fatalf("manifest file %q missing", mt.File)
		}
	}
	var suites []model.Suite
	mustUnmarshal(t, files["suites.json"], &suites)
	if len(suites) != 1 || suites[0].Name != "Smoke" || len(suites[0].Items) != 2 ||
		suites[0].Items[0].TestID != a.ID || suites[0].Items[0].TestName != "Stage - Carts" || suites[0].Items[1].TestName != "Checkout" {
		t.Fatalf("suites.json = %+v", suites)
	}
	var schedules []model.Schedule
	mustUnmarshal(t, files["schedules.json"], &schedules)
	if len(schedules) != 1 || schedules[0].Name != "nightly" || schedules[0].TestID != a.ID {
		t.Fatalf("schedules.json = %+v", schedules)
	}

	// Every test: duplicate names get a number.
	_, files = e.export(t, "")
	if _, ok := files["tests/Stage-Carts-2.yaml"]; !ok || len(files) != 5+3+2 {
		t.Fatalf("all entries = %d", len(files))
	}
	mustUnmarshal(t, files["suites.json"], &suites)
	if len(suites) != 2 {
		t.Fatalf("all suites = %d", len(suites))
	}
	mustUnmarshal(t, files["schedules.json"], &schedules)
	if len(schedules) != 2 {
		t.Fatalf("all schedules = %d", len(schedules))
	}

	// Unknown test.
	wantStatus(t, e.as(t, master, "GET", "/api/admin/export?tests="+missingRunID, nil), http.StatusNotFound)

	entries := e.cleanupAudit(t)
	if len(entries) != 2 || entries[1].Action != "data.export" || entries[1].Detail != "2 tests exported" ||
		entries[0].Detail != "3 tests exported" {
		t.Fatalf("audit = %+v", entries)
	}
}

func TestExportEmpty(t *testing.T) {
	e := newCleanupEnv(t)
	_, files := e.export(t, "")
	if len(files) != 5 || strings.TrimSpace(string(files["suites.json"])) != "[]" ||
		strings.TrimSpace(string(files["schedules.json"])) != "[]" ||
		strings.TrimSpace(string(files["auth_profiles.json"])) != "[]" {
		t.Fatalf("entries = %d", len(files))
	}
	// No saved configuration: the built-in defaults are exported.
	var cfg model.EnvironmentConfig
	mustUnmarshal(t, files["environments.json"], &cfg)
	if cfg.Version != model.EnvironmentConfigVersion || len(cfg.Environments) == 0 || cfg.Default == "" {
		t.Fatalf("environments.json = %+v", cfg)
	}
	var man map[string]any
	mustUnmarshal(t, files["manifest.json"], &man)
	if man["auth_profiles"] != float64(0) || man["environments"] != true || man["secrets"] != false {
		t.Fatalf("manifest = %v", man)
	}
}

// With SQLite the summary knows the database size and a cleanup that deleted
// runs reclaims space.
func TestCleanupSQLiteReclaim(t *testing.T) {
	ctx := context.Background()
	st, err := store.NewSQLite(ctx, filepath.Join(t.TempDir(), "goload.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(st.Close)
	rn := newFakeRunner(st)
	s := newServer(Config{Store: st, Runner: rn, Version: "test", AuthToken: master})
	e := &tokEnv{env: &env{h: s.handler(), srv: s, runner: rn}, st: nil}
	tt, err := st.CreateTest(ctx, model.Test{Name: "a", YAML: cleanupYAML("a.example", "")})
	if err != nil {
		t.Fatal(err)
	}
	run, err := st.CreateRun(ctx, model.Run{TestID: tt.ID, TestName: "a", Status: model.RunPassed, StartedAt: cleanupDay})
	if err != nil {
		t.Fatal(err)
	}

	rec := e.as(t, master, "GET", "/api/admin/cleanup/summary", nil)
	wantStatus(t, rec, http.StatusOK)
	sum := decode[cleanupSummary](t, rec)
	if sum.Store != "sqlite" || sum.DBBytes == nil || *sum.DBBytes <= 0 || sum.Runs != 1 {
		t.Fatalf("summary = %+v", sum)
	}
	rec = e.as(t, master, "POST", "/api/admin/cleanup", map[string]any{"dry_run": true, "runs": map[string]any{"ids": []string{run.ID}}})
	if got := decode[cleanupResponse](t, rec); got.Reclaimed || got.Deleted.Runs != 1 {
		t.Fatalf("dry run = %+v", got)
	}
	rec = e.as(t, master, "POST", "/api/admin/cleanup", map[string]any{"runs": map[string]any{"ids": []string{run.ID}}})
	wantStatus(t, rec, http.StatusOK)
	if got := decode[cleanupResponse](t, rec); !got.Reclaimed || got.Deleted.Runs != 1 {
		t.Fatalf("real = %+v", got)
	}
	// Nothing deleted: no reclaim.
	rec = e.as(t, master, "POST", "/api/admin/cleanup", map[string]any{"tokens": map[string]any{"expired": true}})
	if got := decode[cleanupResponse](t, rec); got.Reclaimed {
		t.Fatalf("reclaimed without runs: %+v", got)
	}
}

// A store without the suite or schedule interfaces answers 503 for those
// sections only.
func TestCleanupNoSuiteStore(t *testing.T) {
	e := newEnv(t)
	rec := e.json(t, "POST", "/api/admin/cleanup", map[string]any{"suites": map[string]any{"ids": []string{"x"}}})
	wantAPIError(t, rec, http.StatusServiceUnavailable, "does not support data cleanup")
	rec = e.json(t, "POST", "/api/admin/cleanup", map[string]any{"reset": true})
	wantStatus(t, rec, http.StatusForbidden) // no -allow-reset
	// Runs and tests work on any store.
	tt := e.createTest(t, "x")
	rec = e.json(t, "POST", "/api/admin/cleanup", map[string]any{"dry_run": true, "tests": map[string]any{"ids": []string{tt.ID}}})
	wantStatus(t, rec, http.StatusOK)
	if got := decode[cleanupResponse](t, rec); got.Deleted.Tests != 1 {
		t.Fatalf("deleted = %+v", got.Deleted)
	}
}
