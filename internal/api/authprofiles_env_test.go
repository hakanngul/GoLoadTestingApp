package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/hakanngul/GoLoadTestingApp/internal/authprofile"
	"github.com/hakanngul/GoLoadTestingApp/internal/environ"
	"github.com/hakanngul/GoLoadTestingApp/internal/model"
	"github.com/hakanngul/GoLoadTestingApp/internal/store"
)

// envLoginServer answers POST /login {"u","p"} with a token naming the
// server's environment and the user; the password must be "pw-<user>".
type envLoginServer struct {
	*httptest.Server
	logins atomic.Int64
	last   atomic.Value // last user
}

func newEnvLoginServer(t *testing.T, env string) *envLoginServer {
	t.Helper()
	s := &envLoginServer{}
	s.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var in struct{ U, P string }
		_ = json.NewDecoder(r.Body).Decode(&in)
		s.logins.Add(1)
		s.last.Store(in.U)
		if in.P != "pw-"+in.U+"-"+env {
			http.Error(w, "wrong password", http.StatusForbidden)
			return
		}
		fmt.Fprintf(w, `{"data":{"token":"tok-%s-%s"}}`, env, in.U)
	}))
	t.Cleanup(s.Close)
	return s
}

// profileEnvs is an API server with a stored environments setting: stage
// (base), dev and a disabled prod, each with its own login server.
type profileEnvs struct {
	*env
	st               *store.Memory
	stage, dev, prod *envLoginServer
}

func newProfileEnvs(t *testing.T) *profileEnvs {
	t.Helper()
	pe := &profileEnvs{stage: newEnvLoginServer(t, "stage"), dev: newEnvLoginServer(t, "dev"), prod: newEnvLoginServer(t, "prod")}
	st := store.NewMemory()
	rn := newFakeRunner(st)
	s := newServer(Config{Store: st, Runner: rn, Version: "test", AuthProfiles: authprofile.New(authprofile.Options{Store: st})})
	pe.env, pe.st = &env{h: s.handler(), srv: s, runner: rn}, st
	cfg := model.EnvironmentConfig{Version: model.EnvironmentConfigVersion, Default: "stage",
		Variables: []model.EnvVar{{Key: "api", Type: model.EnvVarURL}},
		Environments: []model.Environment{
			{Name: "stage", Enabled: true, Base: true, Values: map[string]string{"api": pe.stage.URL}},
			{Name: "dev", Enabled: true, Values: map[string]string{"api": pe.dev.URL}},
			{Name: "prod", Enabled: false, Values: map[string]string{"api": pe.prod.URL}},
		}}
	if d, err := environ.Save(context.Background(), st, "test", cfg); err != nil || len(d) > 0 {
		t.Fatalf("save environments: %v %v", d, err)
	}
	return pe
}

// body is a profile written for stage with a dev and a prod variant. The
// same username "u1" has a different password in every environment.
func (pe *profileEnvs) body(stagePw, devPw, devGw string) map[string]any {
	return map[string]any{
		"name": "shop",
		"login": map[string]any{"url": "{{env.api}}/login", "headers": map[string]string{"Content-Type": "application/json", "X-Gw": "{{gw}}"},
			"body": `{"u":"{{username}}","p":"{{password}}"}`, "extract": []map[string]string{{"var": "token", "from": "json", "expr": "data.token"}}},
		"accounts":    []map[string]string{{"username": "u1", "password": stagePw}},
		"secret_vars": map[string]string{"gw": "stage-gw"},
		"environments": map[string]any{
			"dev": map[string]any{
				"accounts":    []map[string]string{{"username": "u1", "password": devPw}, {"username": "u2", "password": "pw-u2-dev"}},
				"secret_vars": map[string]string{"gw": devGw},
			},
			"prod": map[string]any{
				"url":         pe.prod.URL + "/login",
				"accounts":    []map[string]string{{"username": "p1", "password": "pw-p1-prod"}},
				"secret_vars": map[string]string{},
			},
		},
		"failure":     map[string]any{"permanent_status": []int{403}},
		"ttl_seconds": 600,
	}
}

func (pe *profileEnvs) create(t *testing.T) model.AuthProfileView {
	t.Helper()
	rec := pe.json(t, "POST", "/api/auth-profiles", pe.body("pw-u1-stage", "pw-u1-dev", "dev-gw"))
	wantStatus(t, rec, http.StatusCreated)
	return decode[model.AuthProfileView](t, rec)
}

func TestAuthProfileVariantsAreMaskedAndKeptPerEnvironment(t *testing.T) {
	pe := newProfileEnvs(t)
	v := pe.create(t)
	if strings.Contains(pe.json(t, "GET", "/api/auth-profiles/"+v.ID, nil).Body.String(), "pw-") {
		t.Fatal("GET leaks a password")
	}
	dev := v.Environments["dev"]
	if len(dev.Accounts) != 2 || dev.Accounts[0].Password != model.MaskedSecret || dev.SecretVars["gw"] != model.MaskedSecret ||
		v.Environments["prod"].URL != pe.prod.URL+"/login" || v.Environments["prod"].Accounts[0].Password != model.MaskedSecret {
		t.Fatalf("variants not masked: %+v", v.Environments)
	}
	if _, ok := v.EnvStatus["dev"]; !ok || len(v.EnvStatus) != 2 {
		t.Fatalf("env_status = %+v, want an entry per variant", v.EnvStatus)
	}
	rawList := pe.json(t, "GET", "/api/auth-profiles", nil).Body.String()
	if strings.Contains(rawList, "pw-") || strings.Contains(rawList, "dev-gw") || !strings.Contains(rawList, `"env_status"`) {
		t.Fatalf("list: %s", rawList)
	}

	// All masks sent back: every environment keeps its own value (u1 has a
	// different password in stage and dev).
	rec := pe.json(t, "PUT", "/api/auth-profiles/"+v.ID, pe.body(model.MaskedSecret, model.MaskedSecret, model.MaskedSecret))
	wantStatus(t, rec, http.StatusOK)
	stored, _ := pe.st.GetAuthProfile(context.Background(), v.ID)
	if stored.Accounts[0].Password != "pw-u1-stage" || stored.SecretVars["gw"] != "stage-gw" ||
		stored.Environments["dev"].Accounts[0].Password != "pw-u1-dev" || stored.Environments["dev"].Accounts[1].Password != "pw-u2-dev" ||
		stored.Environments["dev"].SecretVars["gw"] != "dev-gw" || stored.Environments["prod"].Accounts[0].Password != "pw-p1-prod" {
		t.Fatalf("masked update changed secrets: %+v", stored)
	}

	// Changing one environment's password leaves the others alone.
	rec = pe.json(t, "PUT", "/api/auth-profiles/"+v.ID, pe.body(model.MaskedSecret, "pw-u1-dev-new", model.MaskedSecret))
	wantStatus(t, rec, http.StatusOK)
	stored, _ = pe.st.GetAuthProfile(context.Background(), v.ID)
	if stored.Accounts[0].Password != "pw-u1-stage" || stored.Environments["dev"].Accounts[0].Password != "pw-u1-dev-new" {
		t.Fatalf("update = %+v", stored)
	}

	// A mask for a username or key that the same environment does not have
	// has nothing to keep: the stage password of u1 is not used for a
	// renamed dev account, and a new variant cannot send a mask.
	b := pe.body(model.MaskedSecret, model.MaskedSecret, model.MaskedSecret)
	b["environments"].(map[string]any)["dev"].(map[string]any)["accounts"] = []map[string]string{{"username": "renamed", "password": model.MaskedSecret}}
	rec = pe.json(t, "PUT", "/api/auth-profiles/"+v.ID, b)
	wantStatus(t, rec, http.StatusBadRequest)
	if !strings.Contains(rec.Body.String(), "environments.dev.accounts[0].password: no stored password") {
		t.Errorf("renamed dev account: %s", rec.Body.String())
	}
	b = pe.body(model.MaskedSecret, model.MaskedSecret, model.MaskedSecret)
	b["environments"].(map[string]any)["dev"].(map[string]any)["secret_vars"] = map[string]string{"other": model.MaskedSecret}
	rec = pe.json(t, "PUT", "/api/auth-profiles/"+v.ID, b)
	wantStatus(t, rec, http.StatusBadRequest)
	if !strings.Contains(rec.Body.String(), "environments.dev.secret_vars.other: no stored value") {
		t.Errorf("new dev secret: %s", rec.Body.String())
	}
	// A new profile (and so a new variant) cannot carry masks.
	pe2 := newProfileEnvs(t)
	rec = pe2.json(t, "POST", "/api/auth-profiles", pe2.body("pw-u1-stage", model.MaskedSecret, "g"))
	wantStatus(t, rec, http.StatusBadRequest)
	if !strings.Contains(rec.Body.String(), "environments.dev.accounts") {
		t.Errorf("mask in a new variant: %s", rec.Body.String())
	}
	// Dropping a variant removes it.
	b = pe.body(model.MaskedSecret, model.MaskedSecret, model.MaskedSecret)
	delete(b["environments"].(map[string]any), "prod")
	wantStatus(t, pe.json(t, "PUT", "/api/auth-profiles/"+v.ID, b), http.StatusOK)
	if stored, _ = pe.st.GetAuthProfile(context.Background(), v.ID); len(stored.Environments) != 1 {
		t.Fatalf("variants = %+v", stored.Environments)
	}

	// Audit: variant names, never secrets.
	entries, _ := pe.st.ListAudit(context.Background(), 100, 0)
	var sawEnvs bool
	for _, a := range entries {
		if strings.Contains(a.Detail, "pw-") || strings.Contains(a.Detail, "dev-gw") {
			t.Errorf("audit leaks a secret: %+v", a)
		}
		sawEnvs = sawEnvs || strings.Contains(a.Detail, "envs dev,prod")
	}
	if !sawEnvs {
		t.Errorf("no audit entry lists the variants: %+v", entries)
	}
}

func TestAuthProfileEnvironmentsAreValidated(t *testing.T) {
	pe := newProfileEnvs(t)
	cases := map[string]struct {
		mutate func(envs map[string]any)
		want   string
	}{
		"unknown environment": {func(m map[string]any) { m["qa"] = m["dev"] },
			`environments.qa: there is no environment \"qa\" (Settings › Environments)`},
		"base environment": {func(m map[string]any) { m["stage"] = m["dev"] }, `environments.stage:`},
		"bad name":         {func(m map[string]any) { m["Dev X"] = m["dev"] }, `invalid environment name`},
		"no accounts": {func(m map[string]any) { m["dev"] = map[string]any{"accounts": []map[string]string{}} },
			"environments.dev.accounts: at least one account is required"},
		"bad url": {func(m map[string]any) { m["dev"].(map[string]any)["url"] = "api/login" }, "environments.dev.url:"},
	}
	for name, c := range cases {
		b := pe.body("pw-u1-stage", "pw-u1-dev", "g")
		c.mutate(b["environments"].(map[string]any))
		rec := pe.json(t, "POST", "/api/auth-profiles", b)
		if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), c.want) {
			t.Errorf("%s: %d %s, want 400 with %q", name, rec.Code, rec.Body.String(), c.want)
		}
	}
	// A disabled environment (prod) is fine.
	wantStatus(t, pe.json(t, "POST", "/api/auth-profiles", pe.body("pw-u1-stage", "pw-u1-dev", "g")), http.StatusCreated)
}

func TestAuthProfileTryAndForgetPerEnvironment(t *testing.T) {
	pe := newProfileEnvs(t)
	v := pe.create(t)
	try := func(query string) model.AuthProfileTryResult {
		rec := pe.json(t, "POST", "/api/auth-profiles/"+v.ID+"/test"+query, nil)
		wantStatus(t, rec, http.StatusOK)
		return decode[model.AuthProfileTryResult](t, rec)
	}

	// Default (base): the stage account on the stage server.
	tr := try("")
	if !tr.OK || tr.Account != "u1" || tr.Environment != "" || !tr.Status.Cached || pe.stage.logins.Load() != 1 || pe.dev.logins.Load() != 0 {
		t.Fatalf("stage try = %+v (stage %d, dev %d)", tr, pe.stage.logins.Load(), pe.dev.logins.Load())
	}
	// dev: the dev accounts (u1 with the dev password) on the dev server.
	tr = try("?environment=dev")
	if !tr.OK || tr.Account != "u1" || tr.Environment != "dev" || !tr.Status.Cached || pe.dev.logins.Load() != 1 || pe.stage.logins.Load() != 1 {
		t.Fatalf("dev try = %+v (stage %d, dev %d)", tr, pe.stage.logins.Load(), pe.dev.logins.Load())
	}
	// The disabled prod environment can be tried; its URL is its own.
	if tr = try("?environment=prod"); !tr.OK || tr.Account != "p1" || pe.prod.logins.Load() != 1 {
		t.Fatalf("prod try = %+v (prod %d)", tr, pe.prod.logins.Load())
	}
	// The base environment can also be named.
	if tr = try("?environment=stage"); !tr.OK || tr.Environment != "stage" || pe.stage.logins.Load() != 2 {
		t.Fatalf("stage try by name = %+v", tr)
	}
	// Unknown environment: 400, no login.
	rec := pe.json(t, "POST", "/api/auth-profiles/"+v.ID+"/test?environment=nope", nil)
	wantStatus(t, rec, http.StatusBadRequest)
	if !strings.Contains(rec.Body.String(), "unknown environment") {
		t.Errorf("unknown environment: %s", rec.Body.String())
	}
	// A wrong dev password fails in dev only and is reported per environment.
	b := pe.body(model.MaskedSecret, "wrong", model.MaskedSecret)
	b["environments"].(map[string]any)["dev"].(map[string]any)["accounts"] = []map[string]string{{"username": "u1", "password": "wrong"}}
	wantStatus(t, pe.json(t, "PUT", "/api/auth-profiles/"+v.ID, b), http.StatusOK)
	if tr = try("?environment=dev"); tr.OK || !strings.Contains(tr.Error, "403") || strings.Contains(tr.Error, "wrong") {
		t.Fatalf("failing dev try = %+v", tr)
	}
	if tr = try(""); !tr.OK {
		t.Fatalf("stage try after a dev failure = %+v", tr)
	}
	view := decode[model.AuthProfileView](t, pe.json(t, "GET", "/api/auth-profiles/"+v.ID, nil))
	if !view.Status.Cached || view.Status.LastError != "" || view.EnvStatus["dev"].LastError == "" || view.EnvStatus["dev"].Cached {
		t.Fatalf("status %+v / env_status %+v", view.Status, view.EnvStatus)
	}

	// Forget one environment keeps the others; without a name all go.
	wantStatus(t, pe.json(t, "PUT", "/api/auth-profiles/"+v.ID, pe.body(model.MaskedSecret, "pw-u1-dev", model.MaskedSecret)), http.StatusOK)
	try("")
	try("?environment=dev")
	rec = pe.json(t, "POST", "/api/auth-profiles/"+v.ID+"/forget?environment=dev", nil)
	wantStatus(t, rec, http.StatusOK)
	view = decode[model.AuthProfileView](t, rec)
	if !view.Status.Cached || view.EnvStatus["dev"].Cached {
		t.Fatalf("forget dev: status %+v / env_status %+v", view.Status, view.EnvStatus)
	}
	wantStatus(t, pe.json(t, "POST", "/api/auth-profiles/"+v.ID+"/forget?environment=nope", nil), http.StatusBadRequest)
	try("?environment=dev")
	view = decode[model.AuthProfileView](t, pe.json(t, "POST", "/api/auth-profiles/"+v.ID+"/forget?environment=stage", nil))
	if view.Status.Cached || !view.EnvStatus["dev"].Cached {
		t.Fatalf("forget stage: status %+v / env_status %+v", view.Status, view.EnvStatus)
	}
	try("")
	view = decode[model.AuthProfileView](t, pe.json(t, "POST", "/api/auth-profiles/"+v.ID+"/forget", nil))
	if view.Status.Cached || view.EnvStatus["dev"].Cached {
		t.Fatalf("forget all: status %+v / env_status %+v", view.Status, view.EnvStatus)
	}

	// An environment without a variant has no account to try with.
	b = pe.body(model.MaskedSecret, model.MaskedSecret, model.MaskedSecret)
	delete(b["environments"].(map[string]any), "dev")
	wantStatus(t, pe.json(t, "PUT", "/api/auth-profiles/"+v.ID, b), http.StatusOK)
	devLogins := pe.dev.logins.Load()
	if tr = try("?environment=dev"); tr.OK || !strings.Contains(tr.Error, `has no accounts for environment "dev"`) || pe.dev.logins.Load() != devLogins {
		t.Fatalf("dev without a variant = %+v", tr)
	}
}

// Profiles without environments behave as before: the plain body works,
// the response has an (empty) env_status and no environments.
func TestAuthProfileWithoutEnvironmentsIsUnchanged(t *testing.T) {
	pe := newProfileEnvs(t)
	b := pe.body("pw-u1-stage", "", "")
	delete(b, "environments")
	rec := pe.json(t, "POST", "/api/auth-profiles", b)
	wantStatus(t, rec, http.StatusCreated)
	if strings.Contains(rec.Body.String(), `"environments"`) || !strings.Contains(rec.Body.String(), `"env_status":{}`) {
		t.Fatalf("body = %s", rec.Body.String())
	}
	v := decode[model.AuthProfileView](t, rec)
	// A try for the dev environment is refused (no variant) while stage works.
	rec = pe.json(t, "POST", "/api/auth-profiles/"+v.ID+"/test?environment=dev", nil)
	if tr := decode[model.AuthProfileTryResult](t, rec); tr.OK || !strings.Contains(tr.Error, "has no accounts for environment") {
		t.Fatalf("dev try = %+v", tr)
	}
	if tr := decode[model.AuthProfileTryResult](t, pe.json(t, "POST", "/api/auth-profiles/"+v.ID+"/test", nil)); !tr.OK {
		t.Fatalf("stage try = %+v", tr)
	}
}

// ---- export / import ---------------------------------------------------------

func (e *impEnv) variantProfile(t *testing.T, name string) model.AuthProfile {
	t.Helper()
	p := e.profile(t, name, "pw-stage-1", "pw-stage-2", "gw-stage")
	p.Environments = map[string]model.AuthProfileEnv{
		"dev": {URL: "https://login.dev.example.test/auth", Accounts: []model.AuthAccount{{Username: "u1", Password: "pw-dev-1"}, {Username: "d2", Password: "pw-dev-2"}},
			SecretVars: map[string]string{"gw": "gw-dev"}},
		"prod": {Accounts: []model.AuthAccount{{Username: "u1", Password: "pw-prod-1"}}, SecretVars: map[string]string{}},
	}
	p, err := e.st.UpdateAuthProfile(context.Background(), p)
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func TestExportImportRoundTripKeepsVariantSecrets(t *testing.T) {
	src := newImpEnv(t)
	src.variantProfile(t, "shop")
	zb := src.exportZip(t, map[string]any{"passphrase": importPass})

	// The profile list of the ZIP has the variants but no secret.
	entries := zipEntries(t, zb)
	raw := string(entries["auth_profiles.json"])
	for _, secret := range []string{"pw-", "gw-"} {
		if strings.Contains(raw, secret) {
			t.Fatalf("auth_profiles.json holds a secret (%s): %s", secret, raw)
		}
	}
	var listed []model.AuthProfile
	if err := json.Unmarshal(entries["auth_profiles.json"], &listed); err != nil || len(listed) != 1 || len(listed[0].Environments) != 2 ||
		listed[0].Environments["dev"].URL != "https://login.dev.example.test/auth" || listed[0].Environments["dev"].Accounts[1].Username != "d2" {
		t.Fatalf("auth_profiles.json = %s (%v)", raw, err)
	}
	// Exporting must not strip the stored profile.
	if p, _ := src.st.GetAuthProfileByName(context.Background(), "shop"); p.Environments["dev"].Accounts[0].Password != "pw-dev-1" {
		t.Fatalf("export changed the stored profile: %+v", p.Environments)
	}

	dst := newImpEnv(t)
	rep := dst.report(t, zb, map[string]string{"mode": "apply", "passphrase": importPass})
	if len(rep.AuthProfiles) != 1 || rep.AuthProfiles[0] != (ImportProfileItem{Name: "shop", Action: "create", Secrets: "included"}) {
		t.Fatalf("report = %+v", rep.AuthProfiles)
	}
	got, err := dst.st.GetAuthProfileByName(context.Background(), "shop")
	if err != nil {
		t.Fatal(err)
	}
	dev, prod := got.Environments["dev"], got.Environments["prod"]
	if got.Accounts[0].Password != "pw-stage-1" || got.SecretVars["gw"] != "gw-stage" ||
		dev.Accounts[0].Password != "pw-dev-1" || dev.Accounts[1].Password != "pw-dev-2" || dev.SecretVars["gw"] != "gw-dev" ||
		prod.Accounts[0].Password != "pw-prod-1" || dev.URL != "https://login.dev.example.test/auth" {
		t.Fatalf("imported profile = %+v", got)
	}

	// Without the passphrase the variants arrive without secrets.
	bare := newImpEnv(t)
	bare.report(t, zb, map[string]string{"mode": "apply"})
	got, _ = bare.st.GetAuthProfileByName(context.Background(), "shop")
	if len(got.Environments) != 2 || got.Environments["dev"].Accounts[0].Password != "" || got.Environments["dev"].SecretVars["gw"] != "" ||
		got.Environments["dev"].Accounts[0].Username != "u1" {
		t.Fatalf("no-passphrase import = %+v", got)
	}
}

// Overwriting keeps the stored secret of every (environment, user) and
// (environment, key) that the ZIP has no secret for; a username in two
// environments is kept separately.
func TestImportOverwriteKeepsStoredVariantSecrets(t *testing.T) {
	src := newImpEnv(t)
	src.variantProfile(t, "shop")
	zb := src.exportZip(t, map[string]any{}) // no secrets

	dst := newImpEnv(t)
	cur := dst.profile(t, "shop", "keep-stage-1", "keep-stage-2", "keep-gw-stage")
	cur.Environments = map[string]model.AuthProfileEnv{
		"dev": {Accounts: []model.AuthAccount{{Username: "u1", Password: "keep-dev-1"}}, SecretVars: map[string]string{"gw": "keep-gw-dev"}},
		// The old prod variant has u1 with another password than dev's u1.
		"prod": {Accounts: []model.AuthAccount{{Username: "u1", Password: "keep-prod-1"}}, SecretVars: map[string]string{}},
	}
	if _, err := dst.st.UpdateAuthProfile(context.Background(), cur); err != nil {
		t.Fatal(err)
	}
	rep := dst.report(t, zb, map[string]string{"mode": "apply", "on_conflict": "overwrite"})
	if len(rep.AuthProfiles) != 1 || rep.AuthProfiles[0].Action != "overwrite" {
		t.Fatalf("report = %+v", rep.AuthProfiles)
	}
	got, _ := dst.st.GetAuthProfileByName(context.Background(), "shop")
	dev, prod := got.Environments["dev"], got.Environments["prod"]
	if got.Accounts[0].Password != "keep-stage-1" || got.SecretVars["gw"] != "keep-gw-stage" ||
		dev.Accounts[0].Password != "keep-dev-1" || dev.SecretVars["gw"] != "keep-gw-dev" || prod.Accounts[0].Password != "keep-prod-1" {
		t.Fatalf("overwrite lost stored secrets: %+v", got)
	}
	// d2 is new in dev: there was nothing stored for (dev, d2).
	if dev.Accounts[1].Username != "d2" || dev.Accounts[1].Password != "" {
		t.Fatalf("dev d2 = %+v", dev.Accounts)
	}
}
