package api

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/hakanngul/GoLoadTestingApp/internal/authprofile"
	"github.com/hakanngul/GoLoadTestingApp/internal/model"
	"github.com/hakanngul/GoLoadTestingApp/internal/store"
)

func newProfileEnv(t *testing.T) (*env, *store.Memory, *httptest.Server, *atomic.Int64) {
	t.Helper()
	var logins atomic.Int64
	login := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		logins.Add(1)
		if r.Header.Get("X-Gw") != "gw-secret-1" {
			http.Error(w, "no gateway key", http.StatusForbidden)
			return
		}
		fmt.Fprint(w, `{"data":{"token":"tok"}}`)
	}))
	t.Cleanup(login.Close)
	st := store.NewMemory()
	rn := newFakeRunner(st)
	s := newServer(Config{Store: st, Runner: rn, Version: "test", AuthProfiles: authprofile.New(authprofile.Options{Store: st})})
	return &env{h: s.handler(), srv: s, runner: rn}, st, login, &logins
}

func profileBody(loginURL, password, gw string) map[string]any {
	return map[string]any{
		"name": " shop ", "description": "stage member",
		"login": map[string]any{"url": loginURL, "headers": map[string]string{"X-Gw": "{{gw}}"},
			"body": `{"u":"{{username}}","p":"{{password}}"}`, "extract": []map[string]string{{"var": "token", "from": "json", "expr": "data.token"}}},
		"accounts":    []map[string]string{{"username": "u1", "password": password}},
		"secret_vars": map[string]string{"gw": gw},
		"failure":     map[string]any{"permanent_status": []int{429}, "permanent_body": []string{"captchaRequired"}},
		"ttl_seconds": 1800,
	}
}

func TestAuthProfilesCRUDMasksSecrets(t *testing.T) {
	e, st, login, logins := newProfileEnv(t)

	rec := e.json(t, "POST", "/api/auth-profiles", profileBody(login.URL, "pw-secret-1", "gw-secret-1"))
	wantStatus(t, rec, http.StatusCreated)
	if strings.Contains(rec.Body.String(), "secret-1") {
		t.Fatalf("create response leaks a secret: %s", rec.Body.String())
	}
	v := decode[model.AuthProfileView](t, rec)
	if v.Name != "shop" || v.Login.Method != "POST" || v.Accounts[0].Password != model.MaskedSecret || v.SecretVars["gw"] != model.MaskedSecret {
		t.Fatalf("created = %+v", v)
	}
	stored, _ := st.GetAuthProfile(context.Background(), v.ID)
	if stored.Accounts[0].Password != "pw-secret-1" || stored.SecretVars["gw"] != "gw-secret-1" {
		t.Fatalf("stored secrets = %+v", stored)
	}

	rec = e.json(t, "POST", "/api/auth-profiles", profileBody(login.URL, "x", "y"))
	wantStatus(t, rec, http.StatusConflict)

	// An update sending the masks back keeps the stored secrets.
	body := profileBody(login.URL, model.MaskedSecret, model.MaskedSecret)
	body["description"] = "changed"
	rec = e.json(t, "PUT", "/api/auth-profiles/"+v.ID, body)
	wantStatus(t, rec, http.StatusOK)
	stored, _ = st.GetAuthProfile(context.Background(), v.ID)
	if stored.Description != "changed" || stored.Accounts[0].Password != "pw-secret-1" || stored.SecretVars["gw"] != "gw-secret-1" {
		t.Fatalf("masked update lost secrets: %+v", stored)
	}

	// A mask for a renamed account has nothing to keep: 400, not an empty password.
	renamed := profileBody(login.URL, model.MaskedSecret, model.MaskedSecret)
	renamed["accounts"] = []map[string]string{{"username": "u9", "password": model.MaskedSecret}}
	rec = e.json(t, "PUT", "/api/auth-profiles/"+v.ID, renamed)
	wantStatus(t, rec, http.StatusBadRequest)
	if !strings.Contains(rec.Body.String(), "no stored password") {
		t.Errorf("renamed account: %s", rec.Body.String())
	}

	// Try login: uses the stored secrets, reports the account and caches.
	rec = e.json(t, "POST", "/api/auth-profiles/"+v.ID+"/test", nil)
	wantStatus(t, rec, http.StatusOK)
	tr := decode[model.AuthProfileTryResult](t, rec)
	if !tr.OK || tr.Account != "u1" || !tr.Status.Cached || logins.Load() != 1 {
		t.Fatalf("try = %+v (logins %d)", tr, logins.Load())
	}
	rec = e.json(t, "GET", "/api/auth-profiles", nil)
	wantStatus(t, rec, http.StatusOK)
	if list := decode[[]model.AuthProfileView](t, rec); len(list) != 1 || !list[0].Status.Cached || strings.Contains(rec.Body.String(), "secret-1") {
		t.Fatalf("list = %s", rec.Body.String())
	}
	rec = e.json(t, "POST", "/api/auth-profiles/"+v.ID+"/forget", nil)
	wantStatus(t, rec, http.StatusOK)
	if got := decode[model.AuthProfileView](t, rec); got.Status.Cached {
		t.Errorf("forget kept the login: %+v", got.Status)
	}

	// A failing login is reported, not a 5xx.
	body = profileBody(login.URL, model.MaskedSecret, "wrong-gw")
	rec = e.json(t, "PUT", "/api/auth-profiles/"+v.ID, body)
	wantStatus(t, rec, http.StatusOK)
	rec = e.json(t, "POST", "/api/auth-profiles/"+v.ID+"/test", nil)
	wantStatus(t, rec, http.StatusOK)
	if tr := decode[model.AuthProfileTryResult](t, rec); tr.OK || !strings.Contains(tr.Error, "403") || strings.Contains(tr.Error, "pw-secret-1") {
		t.Fatalf("failed try = %+v", tr)
	}

	var actions []string
	entries, _ := st.ListAudit(context.Background(), 100, 0)
	for _, a := range entries {
		actions = append(actions, a.Action)
		if strings.Contains(a.Detail, "secret-1") {
			t.Errorf("audit leaks a secret: %+v", a)
		}
	}
	if s := strings.Join(actions, ","); !strings.Contains(s, model.AuditAuthProfileCreated) || !strings.Contains(s, model.AuditAuthProfileTested) {
		t.Errorf("audit actions = %s", s)
	}

	rec = e.json(t, "DELETE", "/api/auth-profiles/"+v.ID, nil)
	wantStatus(t, rec, http.StatusNoContent)
	rec = e.json(t, "GET", "/api/auth-profiles/"+v.ID, nil)
	wantStatus(t, rec, http.StatusNotFound)
}

func TestAuthProfilesValidation(t *testing.T) {
	e, _, _, _ := newProfileEnv(t)
	body := profileBody("/relative", "pw", "gw")
	body["accounts"] = []map[string]string{}
	rec := e.json(t, "POST", "/api/auth-profiles", body)
	wantStatus(t, rec, http.StatusBadRequest)
	for _, want := range []string{"login.url", "accounts"} {
		if !strings.Contains(rec.Body.String(), want) {
			t.Errorf("missing %q in %s", want, rec.Body.String())
		}
	}
	rec = e.json(t, "POST", "/api/auth-profiles", profileBody("https://x/login", model.MaskedSecret, "gw"))
	wantStatus(t, rec, http.StatusBadRequest)
}

func TestValidateKnowsProfileVars(t *testing.T) {
	e, _, login, _ := newProfileEnv(t)
	wantStatus(t, e.json(t, "POST", "/api/auth-profiles", profileBody(login.URL, "pw", "gw")), http.StatusCreated)
	y := `name: p
target: {base_url: "https://example.com"}
load: {stages: [{duration: 1s, target: 1}]}
auth: {profile: %s}
steps:
  - {name: a, path: /a, headers: {token: "{{token}}", X-Gw: "{{gw}}", X: "{{nope}}"}}
`
	rec := e.json(t, "POST", "/api/validate", map[string]any{"yaml": fmt.Sprintf(y, "shop")})
	wantStatus(t, rec, http.StatusOK)
	res := decode[model.ValidateResult](t, rec)
	w := strings.Join(res.Warnings, "\n")
	if !res.Valid || strings.Contains(w, "{{token}}") || strings.Contains(w, "{{gw}}") || !strings.Contains(w, "{{nope}}") {
		t.Fatalf("validate = %+v", res)
	}
	rec = e.json(t, "POST", "/api/validate", map[string]any{"yaml": fmt.Sprintf(y, "ghost")})
	if res := decode[model.ValidateResult](t, rec); !strings.Contains(strings.Join(res.Warnings, "\n"), `no auth profile named "ghost"`) {
		t.Fatalf("unknown profile warning missing: %+v", res)
	}
}
