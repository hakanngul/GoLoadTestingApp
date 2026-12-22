package api

import (
	"net/http"
	"strings"
	"testing"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
)

func TestEnvironmentsDefaultsSaveAndValidate(t *testing.T) {
	e := newUserEnv(t)
	admin := e.login(t, DefaultSuperadminEmail, DefaultSuperadminPassword)
	member := e.register(t, "Mem Ber", "mem@example.com")

	rec := e.as(t, member.Token, "GET", "/api/environments", nil) // members read them (run dialog)
	wantStatus(t, rec, http.StatusOK)
	cfg := decode[model.EnvironmentConfig](t, rec)
	if cfg.Stored || cfg.Default != "stage" || len(cfg.Environments) != 3 {
		t.Fatalf("defaults = %+v", cfg)
	}

	// Add a finance environment with its own api address and save.
	cfg.Environments = append(cfg.Environments, model.Environment{Name: "finance", Enabled: true,
		Values: map[string]string{"api": "https://API.finance.example/"}})
	wantStatus(t, e.as(t, member.Token, "PUT", "/api/environments", cfg), http.StatusForbidden)
	wantStatus(t, e.as(t, "", "GET", "/api/environments", nil), http.StatusUnauthorized)
	rec = e.as(t, admin.Token, "PUT", "/api/environments", cfg)
	wantStatus(t, rec, http.StatusOK)
	saved := decode[model.EnvironmentConfig](t, rec)
	fin, ok := saved.Find("finance")
	if !saved.Stored || !ok || fin.Values["api"] != "https://api.finance.example" || len(fin.Hosts) != 1 ||
		fin.Hosts[0] != (model.HostMapping{From: "https://api.stage.example.com", To: "https://api.finance.example"}) {
		t.Fatalf("saved = %+v", saved)
	}
	got := decode[model.EnvironmentConfig](t, e.as(t, member.Token, "GET", "/api/environments", nil))
	if _, ok := got.Find("finance"); !ok || !got.Stored {
		t.Fatalf("reloaded = %+v", got)
	}

	// Invalid: two bases and an unknown default.
	cfg.Environments[1].Base = true
	cfg.Default = "nope"
	rec = e.as(t, admin.Token, "PUT", "/api/environments", cfg)
	wantStatus(t, rec, http.StatusBadRequest)
	if b := rec.Body.String(); !strings.Contains(b, "exactly one environment must be the base") || !strings.Contains(b, `default: \"nope\"`) {
		t.Fatalf("body = %s", b)
	}
}
