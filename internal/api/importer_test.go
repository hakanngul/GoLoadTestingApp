package api

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/hakanngul/GoLoadTestingApp/internal/authprofile"
	"github.com/hakanngul/GoLoadTestingApp/internal/model"
	"github.com/hakanngul/GoLoadTestingApp/internal/store"
)

const importPass = "correct horse"

// impEnv is a cleanupEnv whose server also has auth profiles.
type impEnv struct{ *cleanupEnv }

func newImpEnv(t *testing.T) *impEnv {
	t.Helper()
	return &impEnv{newCleanupEnv(t, func(c *Config) {
		c.AuthProfiles = authprofile.New(authprofile.Options{Store: c.Store.(store.AuthProfileStore)})
	})}
}

func (e *impEnv) profile(t *testing.T, name, pw1, pw2, gw string) model.AuthProfile {
	t.Helper()
	p, err := e.st.CreateAuthProfile(context.Background(), model.AuthProfile{
		Name:  name,
		Login: model.AuthProfileLogin{Method: "POST", URL: "https://login.example.test/auth", Extract: []model.AuthExtract{{Var: "token", From: "json", Expr: "data.token"}}},
		Accounts: []model.AuthAccount{
			{Username: "u1", Password: pw1},
			{Username: "u2", Password: pw2},
		},
		SecretVars: map[string]string{"gw": gw},
		TTLSeconds: 600,
	})
	if err != nil {
		t.Fatal(err)
	}
	return p
}

// zipOf builds a ZIP from name -> content.
func zipOf(t *testing.T, entries map[string]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, content := range entries {
		f, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		f.Write([]byte(content))
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// exportZip downloads POST /api/admin/export and returns the ZIP.
func (e *impEnv) exportZip(t *testing.T, body any) []byte {
	t.Helper()
	rec := e.as(t, master, "POST", "/api/admin/export", body)
	wantStatus(t, rec, http.StatusOK)
	return rec.Body.Bytes()
}

// importZip posts a multipart import as the master token.
func (e *impEnv) importZip(t *testing.T, zipBytes []byte, fields map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	if zipBytes != nil {
		fw, err := mw.CreateFormFile("file", "export.zip")
		if err != nil {
			t.Fatal(err)
		}
		fw.Write(zipBytes)
	}
	for k, v := range fields {
		mw.WriteField(k, v)
	}
	mw.Close()
	return e.do(t, "POST", "/api/admin/import", &body, "Content-Type", mw.FormDataContentType(), "Authorization", "Bearer "+master)
}

func (e *impEnv) report(t *testing.T, zipBytes []byte, fields map[string]string) ImportReport {
	t.Helper()
	rec := e.importZip(t, zipBytes, fields)
	wantStatus(t, rec, http.StatusOK)
	return decode[ImportReport](t, rec)
}

// testByName returns the test called name on e's store.
func (e *impEnv) testByName(t *testing.T, name string) (model.Test, bool) {
	t.Helper()
	list, err := e.st.ListTests(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	for _, tt := range list {
		if tt.Name == name {
			return tt, true
		}
	}
	return model.Test{}, false
}

// counts is the whole data of e that an import writes.
func (e *impEnv) counts(t *testing.T) string {
	t.Helper()
	ctx := context.Background()
	tests, _ := e.st.ListTests(ctx)
	suites, _ := e.st.ListSuites(ctx)
	schedules, _ := e.st.ListSchedules(ctx, "")
	profiles, _ := e.st.ListAuthProfiles(ctx)
	settings, _ := e.st.ListSettings(ctx)
	return fmt.Sprintf("tests=%d suites=%d schedules=%d profiles=%d settings=%d", len(tests), len(suites), len(schedules), len(profiles), len(settings))
}

func zipEntries(t *testing.T, b []byte) map[string][]byte {
	t.Helper()
	zr, err := zip.NewReader(bytes.NewReader(b), int64(len(b)))
	if err != nil {
		t.Fatal(err)
	}
	out := map[string][]byte{}
	for _, f := range zr.File {
		rc, _ := f.Open()
		var buf bytes.Buffer
		buf.ReadFrom(rc)
		rc.Close()
		out[f.Name] = buf.Bytes()
	}
	return out
}

// seedSource fills e with two tests (one with a data file and an auth
// profile), a suite, a schedule, an auth profile and an environment.
func (e *impEnv) seedSource(t *testing.T) (a, b model.Test, su model.Suite) {
	t.Helper()
	ctx := context.Background()
	e.profile(t, "shop", "pw-one", "pw-two", "gw-secret")
	var err error
	a, err = e.st.CreateTest(ctx, model.Test{Name: "Checkout", YAML: cleanupYAML("shop.example", "users.csv") + "auth:\n  profile: shop\n"})
	if err != nil {
		t.Fatal(err)
	}
	e.file(t, a, "users.csv", "id,name\n1,x\n")
	b = e.test(t, "Search", "search.example", "")
	su = e.suite(t, "Smoke", a, b)
	sch := e.schedule(t, "nightly", &a, nil)
	if sch.Enabled == false {
		t.Fatal("seed schedule must start enabled")
	}
	cfg := decode[model.EnvironmentConfig](t, e.as(t, master, "GET", "/api/environments", nil))
	cfg.Environments = append(cfg.Environments, model.Environment{Name: "finance", Enabled: true,
		Values: map[string]string{"api": "https://api.finance.example"}})
	wantStatus(t, e.as(t, master, "PUT", "/api/environments", cfg), http.StatusOK)
	return a, b, su
}

func TestExportWithSecrets(t *testing.T) {
	e := newImpEnv(t)
	e.seedSource(t)

	// GET: profiles are listed, passwords are not.
	_, files := e.export(t, "")
	if _, ok := files["secrets.json"]; ok {
		t.Fatal("GET export must not carry secrets.json")
	}
	var plain []model.AuthProfile
	mustUnmarshal(t, files["auth_profiles.json"], &plain)
	if len(plain) != 1 || plain[0].Name != "shop" || len(plain[0].Accounts) != 2 ||
		plain[0].Accounts[0].Username != "u1" || plain[0].Accounts[0].Password != "" ||
		plain[0].Accounts[1].Password != "" || plain[0].SecretVars["gw"] != "" {
		t.Fatalf("auth_profiles.json = %s", files["auth_profiles.json"])
	}
	var cfg model.EnvironmentConfig
	mustUnmarshal(t, files["environments.json"], &cfg)
	if _, ok := cfg.Find("finance"); !ok {
		t.Fatalf("environments.json = %s", files["environments.json"])
	}
	if strings.Contains(string(files["environments.json"]), `"hosts"`) || strings.Contains(string(files["environments.json"]), `"stored"`) {
		t.Fatalf("environments.json has derived fields: %s", files["environments.json"])
	}
	var man map[string]any
	mustUnmarshal(t, files["manifest.json"], &man)
	if man["auth_profiles"] != float64(1) || man["environments"] != true || man["secrets"] != false {
		t.Fatalf("manifest = %v", man)
	}

	// POST with a passphrase: secrets.json holds the encrypted passwords.
	zb := e.exportZip(t, map[string]any{"tests": []string{}, "passphrase": importPass})
	files = zipEntries(t, zb)
	raw, ok := files["secrets.json"]
	if !ok {
		t.Fatal("secrets.json is missing")
	}
	var blob map[string]any
	mustUnmarshal(t, raw, &blob)
	if blob["kdf"] != "pbkdf2-sha256" || blob["iter"] != float64(600000) || blob["salt"] == nil || blob["nonce"] == nil || blob["data"] == nil {
		t.Fatalf("secrets.json = %s", raw)
	}
	for name, b := range files {
		for _, s := range []string{"pw-one", "pw-two", "gw-secret"} {
			if bytes.Contains(b, []byte(s)) {
				t.Fatalf("%s leaks %q", name, s)
			}
		}
	}
	mustUnmarshal(t, files["manifest.json"], &man)
	if man["secrets"] != true {
		t.Fatalf("manifest = %v", man)
	}

	// POST without a passphrase is the plain export.
	files = zipEntries(t, e.exportZip(t, map[string]any{}))
	if _, ok := files["secrets.json"]; ok || len(files["auth_profiles.json"]) == 0 {
		t.Fatal("no passphrase: no secrets.json")
	}
	// Only the chosen tests.
	a, _ := e.testByName(t, "Checkout")
	files = zipEntries(t, e.exportZip(t, map[string]any{"tests": []string{a.ID}}))
	if _, ok := files["tests/Search.yaml"]; ok || len(files["tests/Checkout.yaml"]) == 0 {
		t.Fatalf("tests filter ignored: %v", len(files))
	}

	// Errors.
	wantAPIError(t, e.as(t, master, "POST", "/api/admin/export", map[string]any{"passphrase": "short"}), 400, "passphrase must have at least 8 characters")
	wantStatus(t, e.as(t, master, "POST", "/api/admin/export", map[string]any{"tests": []string{missingRunID}}), http.StatusNotFound)
	wantStatus(t, e.as(t, master, "POST", "/api/admin/export", `{"bogus":1}`), http.StatusBadRequest)

	// Audit never holds the passphrase or the passwords.
	all, _ := e.st.ListAudit(context.Background(), 100, 0)
	var withSecrets int
	for _, en := range all {
		if strings.Contains(en.Detail+en.Target, importPass) || strings.Contains(en.Detail, "pw-one") {
			t.Fatalf("audit leaks: %+v", en)
		}
		if en.Action == model.AuditDataExport && strings.Contains(en.Detail, "with auth profile secrets") {
			withSecrets++
		}
	}
	if withSecrets != 1 {
		t.Fatalf("audit entries with secrets = %d", withSecrets)
	}
}

func TestImportRoundTrip(t *testing.T) {
	src := newImpEnv(t)
	a, b, su := src.seedSource(t)
	zb := src.exportZip(t, map[string]any{"passphrase": importPass})

	dst := newImpEnv(t)
	// Something already there that must stay.
	keep := dst.test(t, "Existing", "keep.example", "")
	before := dst.counts(t)

	// Preview: the full plan, nothing written.
	rep := dst.report(t, zb, map[string]string{"passphrase": importPass})
	if rep.Applied || rep.SourceVersion != "test" || rep.ExportedAt == "" {
		t.Fatalf("report header = %+v", rep)
	}
	if rep.Summary != (ImportSummary{Create: 5}) {
		t.Fatalf("preview summary = %+v", rep.Summary)
	}
	if len(rep.Tests) != 2 || rep.Tests[0].Action != "create" || rep.Tests[1].Action != "create" {
		t.Fatalf("tests = %+v", rep.Tests)
	}
	var checkout ImportTestItem
	for _, it := range rep.Tests {
		if it.Name == "Checkout" {
			checkout = it
		}
	}
	if checkout.Files != 1 || len(checkout.Warnings) != 0 || checkout.Error != "" {
		// The profile comes with the export, so the warning about it is absent.
		t.Fatalf("Checkout item = %+v", checkout)
	}
	if len(rep.AuthProfiles) != 1 || rep.AuthProfiles[0] != (ImportProfileItem{Name: "shop", Action: "create", Secrets: "included"}) {
		t.Fatalf("auth_profiles = %+v", rep.AuthProfiles)
	}
	if len(rep.Suites) != 1 || rep.Suites[0].Action != "create" || len(rep.Suites[0].MissingTests) != 0 {
		t.Fatalf("suites = %+v", rep.Suites)
	}
	if len(rep.Schedules) != 1 || rep.Schedules[0] != (ImportScheduleItem{Name: "nightly", Test: "Checkout", Action: "create"}) {
		t.Fatalf("schedules = %+v", rep.Schedules)
	}
	if rep.Environments.Action != "set" {
		t.Fatalf("environments = %+v", rep.Environments)
	}
	if got := dst.counts(t); got != before {
		t.Fatalf("preview wrote data: %s -> %s", before, got)
	}
	if es, _ := dst.st.ListAudit(context.Background(), 50, 0); len(es) != 0 {
		t.Fatalf("preview was audited: %+v", es)
	}
	// An explicit mode=preview behaves the same.
	if r2 := dst.report(t, zb, map[string]string{"passphrase": importPass, "mode": "preview"}); r2.Applied {
		t.Fatal("mode=preview applied")
	}

	// Apply.
	rep = dst.report(t, zb, map[string]string{"passphrase": importPass, "mode": "apply"})
	if !rep.Applied || rep.Summary != (ImportSummary{Create: 5}) || rep.Environments.Action != "set" {
		t.Fatalf("apply report = %+v", rep)
	}
	na, ok := dst.testByName(t, "Checkout")
	nb, ok2 := dst.testByName(t, "Search")
	if !ok || !ok2 || na.YAML != a.YAML || nb.YAML != b.YAML {
		t.Fatalf("tests were not imported: %+v %+v", na, nb)
	}
	if na.ID == a.ID || nb.ID == b.ID {
		t.Fatal("imported tests must get new ids")
	}
	content, err := dst.st.GetFile(context.Background(), na.ID, "users.csv")
	if err != nil || string(content) != "id,name\n1,x\n" {
		t.Fatalf("users.csv = %q, %v", content, err)
	}
	if _, ok := dst.testByName(t, "Existing"); !ok || !dst.testExists(keep.ID) {
		t.Fatal("existing test lost")
	}

	suites, _ := dst.st.ListSuites(context.Background())
	if len(suites) != 1 || suites[0].Name != su.Name || len(suites[0].Items) != 2 ||
		suites[0].Items[0].TestID != na.ID || suites[0].Items[1].TestID != nb.ID || suites[0].Mode != su.Mode {
		t.Fatalf("suites = %+v (want items %s, %s)", suites, na.ID, nb.ID)
	}
	schedules, _ := dst.st.ListSchedules(context.Background(), "")
	if len(schedules) != 1 || schedules[0].Name != "nightly" || schedules[0].TestID != na.ID ||
		schedules[0].Enabled || schedules[0].NextRunAt != nil || schedules[0].Cron != "@daily" {
		t.Fatalf("schedules = %+v", schedules)
	}
	prof, err := dst.st.GetAuthProfileByName(context.Background(), "shop")
	if err != nil {
		t.Fatal(err)
	}
	if len(prof.Accounts) != 2 || prof.Accounts[0] != (model.AuthAccount{Username: "u1", Password: "pw-one"}) ||
		prof.Accounts[1] != (model.AuthAccount{Username: "u2", Password: "pw-two"}) ||
		prof.SecretVars["gw"] != "gw-secret" || prof.TTLSeconds != 600 || prof.Login.URL != "https://login.example.test/auth" {
		t.Fatalf("profile = %+v", prof)
	}
	cfg := decode[model.EnvironmentConfig](t, dst.as(t, master, "GET", "/api/environments", nil))
	if _, ok := cfg.Find("finance"); !ok || !cfg.Stored {
		t.Fatalf("environments = %+v", cfg)
	}
	var audited []model.AuditEntry
	all, _ := dst.st.ListAudit(context.Background(), 50, 0)
	for _, en := range all {
		if en.Action == model.AuditDataImport {
			audited = append(audited, en)
		}
	}
	if len(audited) != 1 || audited[0].Detail != "2 tests, 1 profiles imported" {
		t.Fatalf("audit = %+v", audited)
	}

	// The same import again changes nothing: every name exists.
	before = dst.counts(t)
	rep = dst.report(t, zb, map[string]string{"passphrase": importPass, "mode": "apply"})
	if rep.Summary != (ImportSummary{Skip: 5}) || rep.Environments.Action != "skip" || rep.Environments.Reason != "already configured" {
		t.Fatalf("second import = %+v", rep)
	}
	if got := dst.counts(t); got != before {
		t.Fatalf("second import wrote data: %s -> %s", before, got)
	}
}

func TestImportPassphrase(t *testing.T) {
	src := newImpEnv(t)
	src.seedSource(t)
	zb := src.exportZip(t, map[string]any{"passphrase": importPass})

	dst := newImpEnv(t)
	before := dst.counts(t)
	for _, mode := range []string{"preview", "apply"} {
		rec := dst.importZip(t, zb, map[string]string{"passphrase": "wrong horse!", "mode": mode})
		wantAPIError(t, rec, http.StatusBadRequest, "wrong passphrase")
	}
	if got := dst.counts(t); got != before {
		t.Fatalf("a wrong passphrase wrote data: %s", got)
	}
	// Not a hint about the right one.
	rec := dst.importZip(t, zb, map[string]string{"passphrase": "wrong horse!"})
	if strings.Contains(rec.Body.String(), importPass) {
		t.Fatal("response leaks the passphrase")
	}

	// No passphrase: profiles come without passwords, with a warning.
	rep := dst.report(t, zb, map[string]string{"mode": "apply"})
	if len(rep.Warnings) != 1 || !strings.Contains(rep.Warnings[0], "no passphrase") {
		t.Fatalf("warnings = %v", rep.Warnings)
	}
	if len(rep.AuthProfiles) != 1 || rep.AuthProfiles[0].Action != "create" || rep.AuthProfiles[0].Secrets != "missing" {
		t.Fatalf("auth_profiles = %+v", rep.AuthProfiles)
	}
	prof, err := dst.st.GetAuthProfileByName(context.Background(), "shop")
	if err != nil {
		t.Fatal(err)
	}
	if len(prof.Accounts) != 2 || prof.Accounts[0] != (model.AuthAccount{Username: "u1"}) || prof.Accounts[1].Username != "u2" ||
		prof.Accounts[1].Password != "" || prof.SecretVars["gw"] != "" {
		t.Fatalf("profile = %+v", prof)
	}

	// A passphrase for a ZIP without secrets is only a warning.
	plain := src.exportZip(t, map[string]any{})
	other := newImpEnv(t)
	rep = other.report(t, plain, map[string]string{"passphrase": importPass})
	if len(rep.Warnings) != 1 || !strings.Contains(rep.Warnings[0], "no secrets.json") {
		t.Fatalf("warnings = %v", rep.Warnings)
	}
}

func TestImportConflicts(t *testing.T) {
	src := newImpEnv(t)
	a, _, _ := src.seedSource(t)
	zb := src.exportZip(t, map[string]any{}) // no secrets

	dst := newImpEnv(t)
	old := dst.profile(t, "shop", "old-pw1", "old-pw2", "old-gw")
	oldTest, err := dst.st.CreateTest(context.Background(), model.Test{Name: "Checkout", YAML: cleanupYAML("old.example", "")})
	if err != nil {
		t.Fatal(err)
	}
	dst.file(t, oldTest, "stale.csv", "keep")
	dst.schedule(t, "nightly", &oldTest, nil)
	cfg := decode[model.EnvironmentConfig](t, dst.as(t, master, "GET", "/api/environments", nil))
	wantStatus(t, dst.as(t, master, "PUT", "/api/environments", cfg), http.StatusOK) // now stored

	// skip (the default): conflicts are reported, nothing of them changes.
	rep := dst.report(t, zb, map[string]string{"mode": "apply"})
	byName := func(items []ImportTestItem, n string) ImportTestItem {
		for _, it := range items {
			if it.Name == n {
				return it
			}
		}
		t.Fatalf("no item %q in %+v", n, items)
		return ImportTestItem{}
	}
	if byName(rep.Tests, "Checkout").Action != "skip" || byName(rep.Tests, "Search").Action != "create" ||
		rep.AuthProfiles[0].Action != "skip" || rep.Schedules[0].Action != "skip" || rep.Environments.Action != "skip" {
		t.Fatalf("skip report = %+v", rep)
	}
	got, _ := dst.st.GetTest(context.Background(), oldTest.ID)
	if got.YAML != oldTest.YAML {
		t.Fatal("skip changed the test")
	}
	// The suite refers to the existing Checkout and the new Search.
	suites, _ := dst.st.ListSuites(context.Background())
	if len(suites) != 1 || suites[0].Items[0].TestID != oldTest.ID {
		t.Fatalf("suite = %+v", suites)
	}

	// overwrite: YAML and files of the test, the profile definition; ids stay.
	rep = dst.report(t, zb, map[string]string{"mode": "apply", "on_conflict": "overwrite"})
	if byName(rep.Tests, "Checkout").Action != "overwrite" || byName(rep.Tests, "Search").Action != "overwrite" || // created by the first import
		rep.AuthProfiles[0].Action != "overwrite" || rep.Suites[0].Action != "overwrite" ||
		rep.Schedules[0].Action != "skip" || rep.Environments.Action != "set" {
		t.Fatalf("overwrite report = %+v", rep)
	}
	got, _ = dst.st.GetTest(context.Background(), oldTest.ID)
	if got.YAML != a.YAML {
		t.Fatalf("overwrite kept the old yaml: %s", got.YAML)
	}
	if c, err := dst.st.GetFile(context.Background(), oldTest.ID, "users.csv"); err != nil || string(c) != "id,name\n1,x\n" {
		t.Fatalf("users.csv = %q, %v", c, err)
	}
	prof, _ := dst.st.GetAuthProfileByName(context.Background(), "shop")
	if prof.ID != old.ID || prof.TTLSeconds != 600 {
		t.Fatalf("profile not overwritten in place: %+v", prof)
	}
	// The ZIP carries no passwords: the stored ones stay.
	if prof.Accounts[0].Password != "old-pw1" || prof.Accounts[1].Password != "old-pw2" || prof.SecretVars["gw"] != "old-gw" {
		t.Fatalf("passwords lost: %+v", prof)
	}
	if tests, _ := dst.st.ListTests(context.Background()); len(tests) != 2 {
		t.Fatalf("tests = %d", len(tests))
	}
	if sc, _ := dst.st.ListSchedules(context.Background(), ""); len(sc) != 1 {
		t.Fatalf("schedules = %d (a schedule is never overwritten or duplicated)", len(sc))
	}

	wantAPIError(t, dst.importZip(t, zb, map[string]string{"on_conflict": "merge"}), 400, "on_conflict must be skip or overwrite")
}

func TestImportInvalidItems(t *testing.T) {
	good := cleanupYAML("good.example", "")
	manifest := `{"exported_at":"2026-12-01T10:00:00Z","version":"abc123","tests":[
		{"id":"t1","name":"Good","file":"tests/Good.yaml"},
		{"id":"t2","name":"Broken","file":"tests/Broken.yaml"},
		{"id":"t3","name":"Gone","file":"tests/Gone.yaml"},
		{"id":"t4","name":"Needs profile","file":"tests/Needs-profile.yaml"}],"suites":[]}`
	zb := zipOf(t, map[string]string{
		"manifest.json":            manifest,
		"tests/Good.yaml":          good,
		"tests/Broken.yaml":        "name: \"\"\ntarget:\n  base_url: ftp://x\n",
		"tests/Needs-profile.yaml": good + "auth:\n  profile: nowhere\n",
		"suites.json": `[{"name":"Mixed","mode":"parallel","items":[
			{"test_id":"t1","test_name":"Good","workers":1},{"test_id":"t2","test_name":"Broken"}]},
			{"name":"All broken","items":[{"test_id":"t2","test_name":"Broken"}]}]`,
		"schedules.json": `[{"name":"s-good","test_id":"t1","test_name":"Good","kind":"recurring","cron":"@daily","timezone":"UTC"},
			{"name":"s-broken","test_id":"t2","test_name":"Broken","kind":"recurring","cron":"@daily","timezone":"UTC"},
			{"name":"s-cron","test_id":"t1","test_name":"Good","kind":"recurring","cron":"not a cron","timezone":"UTC"}]`,
		"auth_profiles.json": `[{"name":"bad profile","login":{"url":"nope"},"accounts":[]}]`,
	})

	e := newImpEnv(t)
	before := e.counts(t)
	rep := e.report(t, zb, nil) // preview
	if rep.SourceVersion != "abc123" || rep.ExportedAt != "2026-12-01T10:00:00Z" {
		t.Fatalf("header = %+v", rep)
	}
	if got := e.counts(t); got != before {
		t.Fatalf("preview wrote data: %s", got)
	}

	rep = e.report(t, zb, map[string]string{"mode": "apply"})
	items := map[string]ImportTestItem{}
	for _, it := range rep.Tests {
		items[it.Name] = it
	}
	if items["Good"].Action != "create" || items["Broken"].Action != "error" || items["Gone"].Action != "error" ||
		items["Needs profile"].Action != "create" {
		t.Fatalf("tests = %+v", rep.Tests)
	}
	if !strings.Contains(items["Broken"].Error, "invalid scenario") || !strings.Contains(items["Broken"].Error, "target.base_url") {
		t.Fatalf("Broken error = %q", items["Broken"].Error)
	}
	if !strings.Contains(items["Gone"].Error, "tests/Gone.yaml") {
		t.Fatalf("Gone error = %q", items["Gone"].Error)
	}
	if w := items["Needs profile"].Warnings; len(w) != 1 || !strings.Contains(w[0], `no auth profile named "nowhere"`) {
		t.Fatalf("warnings = %v", w)
	}
	if _, ok := e.testByName(t, "Good"); !ok {
		t.Fatal("the valid test was not imported")
	}
	if _, ok := e.testByName(t, "Broken"); ok {
		t.Fatal("the broken test was imported")
	}
	if len(rep.AuthProfiles) != 1 || rep.AuthProfiles[0].Action != "error" || rep.AuthProfiles[0].Error == "" {
		t.Fatalf("profiles = %+v", rep.AuthProfiles)
	}
	if len(rep.Suites) != 2 || rep.Suites[0].Action != "create" || len(rep.Suites[0].MissingTests) != 1 ||
		rep.Suites[0].MissingTests[0] != "Broken" || rep.Suites[1].Action != "error" || rep.Suites[1].Error == "" {
		t.Fatalf("suites = %+v", rep.Suites)
	}
	if su, _ := e.st.ListSuites(context.Background()); len(su) != 1 || len(su[0].Items) != 1 || su[0].Mode != model.SuiteParallel {
		t.Fatalf("stored suites = %+v", su)
	}
	if len(rep.Schedules) != 3 || rep.Schedules[0].Action != "create" || rep.Schedules[1].Action != "error" ||
		rep.Schedules[2].Action != "error" || !strings.Contains(rep.Schedules[2].Error, "invalid schedule") {
		t.Fatalf("schedules = %+v", rep.Schedules)
	}
	if rep.Environments.Action != "skip" || rep.Environments.Reason != "not in the export" {
		t.Fatalf("environments = %+v", rep.Environments)
	}
	want := ImportSummary{Create: 2 /*tests*/ + 1 /*suite*/ + 1 /*schedule*/, Error: 2 /*tests*/ + 1 /*profile*/ + 1 /*suite*/ + 2 /*schedules*/}
	if rep.Summary != want {
		t.Fatalf("summary = %+v, want %+v", rep.Summary, want)
	}
}

func TestImportBadInput(t *testing.T) {
	e := newImpEnv(t)
	valid := zipOf(t, map[string]string{"manifest.json": `{"version":"x","tests":[]}`})

	wantAPIError(t, e.importZip(t, nil, nil), 400, "file field")
	wantAPIError(t, e.importZip(t, []byte("this is not a zip"), nil), 400, "not a valid ZIP")
	wantAPIError(t, e.importZip(t, zipOf(t, map[string]string{"suites.json": "[]"}), nil), 400, "manifest.json is missing")
	wantAPIError(t, e.importZip(t, zipOf(t, map[string]string{"manifest.json": "{"}), nil), 400, "manifest.json is not valid JSON")
	wantAPIError(t, e.importZip(t, valid, map[string]string{"mode": "dry"}), 400, "mode must be preview or apply")
	wantAPIError(t, e.as(t, master, "POST", "/api/admin/import", `{"a":1}`), 400, "multipart")
	// An empty export is fine.
	if rep := e.report(t, valid, nil); rep.Summary != (ImportSummary{}) || rep.Tests == nil || rep.Warnings == nil {
		t.Fatalf("empty report = %+v", rep)
	}
	// secrets.json that is not what it should be.
	wantAPIError(t, e.importZip(t, zipOf(t, map[string]string{"manifest.json": `{"tests":[]}`, "secrets.json": "[]"}),
		map[string]string{"passphrase": importPass}), 400, "secrets.json")

	// Too large.
	big := bytes.Repeat([]byte("x"), maxImportBody+1)
	rec := e.importZip(t, big, nil)
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized upload = %d: %.200s", rec.Code, rec.Body.String())
	}
}

func TestImportReportJSONShape(t *testing.T) {
	b, err := json.Marshal(ImportReport{Tests: []ImportTestItem{{Name: "a", Action: "create", Warnings: []string{}}}})
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]any
	json.Unmarshal(b, &m)
	for _, k := range []string{"applied", "source_version", "exported_at", "summary", "tests", "auth_profiles", "suites", "schedules", "environments", "warnings"} {
		if _, ok := m[k]; !ok {
			t.Errorf("report has no %q", k)
		}
	}
	item := m["tests"].([]any)[0].(map[string]any)
	for _, k := range []string{"name", "action", "files", "warnings", "error"} {
		if _, ok := item[k]; !ok {
			t.Errorf("test item has no %q", k)
		}
	}
}
