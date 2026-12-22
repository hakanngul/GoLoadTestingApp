package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/allowlist"
	"github.com/hakanngul/GoLoadTestingApp/internal/appconfig"
	"github.com/hakanngul/GoLoadTestingApp/internal/model"
	"github.com/hakanngul/GoLoadTestingApp/internal/secret"
)

func palettePtr(p string) *string { return &p }

func TestSettingsSuperadminOnly(t *testing.T) {
	e := newUserEnv(t)
	admin := e.login(t, DefaultSuperadminEmail, DefaultSuperadminPassword)
	member := e.register(t, "Mem Ber", "mem@example.com")

	// Defaults.
	got := decode[model.Settings](t, e.as(t, admin.Token, "GET", "/api/settings", nil))
	if got.Palette != model.DefaultPalette || len(got.Palettes) != len(model.Palettes) || got.UpdatedAt != nil {
		t.Fatalf("defaults = %+v", got)
	}

	// Members, anonymous callers and read-only tokens cannot read or change settings.
	for _, c := range []struct{ method, path string }{
		{"GET", "/api/settings"}, {"PUT", "/api/settings"},
		{"GET", "/api/notifications"}, {"POST", "/api/notifications"},
	} {
		wantStatus(t, e.as(t, member.Token, c.method, c.path, model.UpdateSettingsRequest{Palette: palettePtr("blue")}), http.StatusForbidden)
		wantStatus(t, e.as(t, "", c.method, c.path, nil), http.StatusUnauthorized)
	}

	// Superadmin changes the palette; the change is stamped and visible.
	rec := e.as(t, admin.Token, "PUT", "/api/settings", model.UpdateSettingsRequest{Palette: palettePtr("blue")})
	wantStatus(t, rec, http.StatusOK)
	got = decode[model.Settings](t, rec)
	if got.Palette != "blue" || got.UpdatedAt == nil || got.UpdatedBy != DefaultSuperadminEmail {
		t.Fatalf("after PUT = %+v", got)
	}

	// Every signed-in caller reads the appearance, members included.
	for _, tok := range []string{admin.Token, member.Token} {
		ap := decode[model.Appearance](t, e.as(t, tok, "GET", "/api/appearance", nil))
		if ap.Palette != "blue" {
			t.Fatalf("appearance = %+v", ap)
		}
	}
	wantStatus(t, e.as(t, "", "GET", "/api/appearance", nil), http.StatusUnauthorized)
}

func TestSettingsValidation(t *testing.T) {
	e := newUserEnv(t)
	admin := e.login(t, DefaultSuperadminEmail, DefaultSuperadminPassword)

	wantStatus(t, e.as(t, admin.Token, "PUT", "/api/settings", model.UpdateSettingsRequest{Palette: palettePtr("hotpink")}), http.StatusBadRequest)
	wantStatus(t, e.as(t, admin.Token, "PUT", "/api/settings", model.UpdateSettingsRequest{}), http.StatusBadRequest)
	wantStatus(t, e.as(t, admin.Token, "PUT", "/api/settings", map[string]any{"nope": 1}), http.StatusBadRequest)

	// Nothing was stored by the failed requests.
	got := decode[model.Settings](t, e.as(t, admin.Token, "GET", "/api/settings", nil))
	if got.Palette != model.DefaultPalette || got.UpdatedAt != nil {
		t.Fatalf("settings changed by invalid requests: %+v", got)
	}
}

func strPtr(s string) *string { return &s }

// runtimeEnv is a user env whose server has live settings (like serve).
func runtimeEnv(t *testing.T) (*tokEnv, *appconfig.Live) {
	t.Helper()
	a, err := allowlist.Parse("start.example.com")
	if err != nil {
		t.Fatal(err)
	}
	live := appconfig.New(a, 0, "https://start.test")
	return newUserEnv(t, func(c *Config) { c.Runtime = live }), live
}

func TestGeneralSettingsApplyLive(t *testing.T) {
	e, live := runtimeEnv(t)
	admin := e.login(t, DefaultSuperadminEmail, DefaultSuperadminPassword)

	got := decode[model.Settings](t, e.as(t, admin.Token, "GET", "/api/settings", nil))
	if !got.RuntimeAvailable || got.Retention != "" || got.PublicURL != "https://start.test" ||
		len(got.Allowlist) != 1 || got.Allowlist[0] != "start.example.com" {
		t.Fatalf("startup values = %+v", got)
	}
	for _, k := range []string{"palette", "retention", "public_url", "allowlist"} {
		if got.Sources[k] != model.SourceStartup {
			t.Fatalf("source of %s = %q, want startup", k, got.Sources[k])
		}
	}

	rec := e.as(t, admin.Token, "PUT", "/api/settings", model.UpdateSettingsRequest{
		Retention: strPtr("90d"), PublicURL: strPtr("https://goload.example.com/"),
		Allowlist: &[]string{"api.example.com", " *.staging.example.com "},
	})
	wantStatus(t, rec, http.StatusOK)
	got = decode[model.Settings](t, rec)
	if got.Retention != "90d" || got.PublicURL != "https://goload.example.com" || len(got.Allowlist) != 2 ||
		got.Sources["retention"] != model.SourceUI || got.Sources["allowlist"] != model.SourceUI || got.Sources["palette"] != model.SourceStartup {
		t.Fatalf("after PUT = %+v", got)
	}

	// The running server follows at once: the hook the runner uses, the retention loop and the notifier.
	if live.Retention() != 90*24*time.Hour || live.PublicURL() != "https://goload.example.com" {
		t.Fatalf("live = %v %q", live.Retention(), live.PublicURL())
	}
	if live.Check("https://api.example.com/x") != nil || live.Check("https://x.staging.example.com") != nil || live.Check("https://start.example.com") == nil {
		t.Fatalf("live allowlist = %v", appconfig.Entries(live.Allowlist()))
	}
	select {
	case <-live.RetentionChanged():
	default:
		t.Fatal("the retention loop was not woken")
	}
	if h := decode[map[string]any](t, e.as(t, "", "GET", "/api/health", nil)); h["retention_seconds"] != float64(90*24*3600) {
		t.Fatalf("health retention_seconds = %v", h["retention_seconds"])
	}

	// Keep forever again.
	wantStatus(t, e.as(t, admin.Token, "PUT", "/api/settings", model.UpdateSettingsRequest{Retention: strPtr("0")}), http.StatusOK)
	if live.Retention() != 0 {
		t.Fatalf("retention = %v, want 0", live.Retention())
	}
}

func TestGeneralSettingsValidation(t *testing.T) {
	e, live := runtimeEnv(t)
	admin := e.login(t, DefaultSuperadminEmail, DefaultSuperadminPassword)
	put := func(req model.UpdateSettingsRequest) *httptest.ResponseRecorder {
		return e.as(t, admin.Token, "PUT", "/api/settings", req)
	}

	for name, req := range map[string]model.UpdateSettingsRequest{
		"retention too short":     {Retention: strPtr("30m")},
		"retention garbage":       {Retention: strPtr("soon")},
		"public url no scheme":    {PublicURL: strPtr("goload.example.com")},
		"public url with query":   {PublicURL: strPtr("https://x.test/?a=1")},
		"empty allowlist":         {Allowlist: &[]string{}},
		"blank allowlist":         {Allowlist: &[]string{"  "}},
		"allowlist with port":     {Allowlist: &[]string{"x.test:8080"}},
		"star without confirm":    {Allowlist: &[]string{"*"}},
		"one bad among good ones": {Palette: strPtr("hotpink"), Retention: strPtr("90d")},
	} {
		wantStatus(t, put(req), http.StatusBadRequest)
		if live.Retention() != 0 || live.PublicURL() != "https://start.test" || live.Check("https://start.example.com") != nil || live.Check("https://x.test") == nil {
			t.Fatalf("%s: live settings changed by an invalid request", name)
		}
	}
	got := decode[model.Settings](t, e.as(t, admin.Token, "GET", "/api/settings", nil))
	if got.UpdatedAt != nil || got.Sources["retention"] != model.SourceStartup {
		t.Fatalf("invalid requests stored something: %+v", got)
	}

	// "*" works with the explicit confirmation.
	wantStatus(t, put(model.UpdateSettingsRequest{Allowlist: &[]string{"*"}, ConfirmAllowAll: true}), http.StatusOK)
	if live.Check("https://anything.test") != nil {
		t.Fatal("* should allow every host")
	}
}

func TestGeneralSettingsNeedRuntime(t *testing.T) {
	e := newUserEnv(t) // no Runtime: a server that cannot apply them live
	admin := e.login(t, DefaultSuperadminEmail, DefaultSuperadminPassword)
	wantStatus(t, e.as(t, admin.Token, "PUT", "/api/settings", model.UpdateSettingsRequest{Retention: strPtr("90d")}), http.StatusServiceUnavailable)
	got := decode[model.Settings](t, e.as(t, admin.Token, "GET", "/api/settings", nil))
	if got.RuntimeAvailable {
		t.Fatal("runtime_available must be false")
	}
	// The palette does not need it.
	wantStatus(t, e.as(t, admin.Token, "PUT", "/api/settings", model.UpdateSettingsRequest{Palette: strPtr("teal")}), http.StatusOK)
}

func TestRetentionPreview(t *testing.T) {
	e, _ := runtimeEnv(t)
	admin := e.login(t, DefaultSuperadminEmail, DefaultSuperadminPassword)
	member := e.register(t, "Mem Ber", "mem@example.com")

	got := decode[model.RetentionPreview](t, e.as(t, admin.Token, "GET", "/api/settings/retention-preview?value=30d", nil))
	if got.Retention != "30d" || got.Count != 0 || got.Oldest == nil {
		t.Fatalf("preview = %+v", got)
	}
	if got := decode[model.RetentionPreview](t, e.as(t, admin.Token, "GET", "/api/settings/retention-preview?value=0", nil)); got.Retention != "" || got.Count != 0 {
		t.Fatalf("preview of 'forever' = %+v", got)
	}
	wantStatus(t, e.as(t, admin.Token, "GET", "/api/settings/retention-preview?value=5m", nil), http.StatusBadRequest)
	wantStatus(t, e.as(t, member.Token, "GET", "/api/settings/retention-preview?value=30d", nil), http.StatusForbidden)
}

func TestAuditLog(t *testing.T) {
	e, _ := runtimeEnv(t)
	admin := e.login(t, DefaultSuperadminEmail, DefaultSuperadminPassword)
	member := e.register(t, "Mem Ber", "mem@example.com")

	const hook = "https://hooks.slack.com/services/T0/B0/very-secret-token"
	wantStatus(t, e.as(t, admin.Token, "PUT", "/api/settings", model.UpdateSettingsRequest{Palette: strPtr("blue"), Retention: strPtr("30d")}), http.StatusOK)
	wantStatus(t, e.as(t, admin.Token, "PUT", "/api/settings", model.UpdateSettingsRequest{Palette: strPtr("blue")}), http.StatusOK) // no change: not recorded
	rec := e.as(t, admin.Token, "POST", "/api/notifications", model.NotificationRequest{Name: "ops", Kind: model.NotifySlack, URL: hook, Events: []string{model.EventRunFinished}})
	wantStatus(t, rec, http.StatusCreated)
	ch := decode[model.NotificationView](t, rec)
	wantStatus(t, e.as(t, admin.Token, "PUT", "/api/notifications/"+ch.ID, model.NotificationRequest{Name: "ops", Kind: model.NotifySlack, URL: hook + "2", Events: []string{model.EventRunFinished}}), http.StatusOK)
	wantStatus(t, e.as(t, admin.Token, "DELETE", "/api/notifications/"+ch.ID, nil), http.StatusNoContent)
	wantStatus(t, e.as(t, admin.Token, "PUT", "/api/users/"+member.User.ID+"/password", model.SetPasswordRequest{Password: "N3wPassw0rd!"}), http.StatusNoContent)
	wantStatus(t, e.as(t, admin.Token, "DELETE", "/api/users/"+member.User.ID, nil), http.StatusNoContent)
	tok := decode[model.CreateTokenResponse](t, e.as(t, admin.Token, "POST", "/api/tokens", model.CreateTokenRequest{Name: "ci", Scope: model.ScopeRun}))
	wantStatus(t, e.as(t, admin.Token, "DELETE", "/api/tokens/"+tok.Token.ID, nil), http.StatusNoContent)

	list := decode[[]model.AuditEntry](t, e.as(t, admin.Token, "GET", "/api/audit", nil))
	var actions []string
	for i := len(list) - 1; i >= 0; i-- { // oldest first
		actions = append(actions, list[i].Action)
		wantActor := DefaultSuperadminEmail
		if list[i].Action == model.AuditUserRegistered {
			wantActor = "mem@example.com" // self sign-up: the new user is the actor
		}
		if list[i].Actor != wantActor {
			t.Fatalf("actor = %q: %+v", list[i].Actor, list[i])
		}
		for _, secretPart := range []string{"very-secret-token", "N3wPassw0rd!", tok.Secret} {
			if strings.Contains(list[i].Detail+list[i].Target, secretPart) {
				t.Fatalf("a secret leaked into the audit log: %+v", list[i])
			}
		}
	}
	want := []string{
		model.AuditLoginSucceeded,                            // the admin's sign-in above
		model.AuditUserRegistered,                            // the member's sign-up
		model.AuditSettingChanged, model.AuditSettingChanged, // palette, retention
		model.AuditNotificationCreated, model.AuditNotificationUpdated, model.AuditNotificationDeleted,
		model.AuditUserPasswordReset, model.AuditUserDeleted, model.AuditTokenCreated, model.AuditTokenRevoked,
	}
	if strings.Join(actions, ",") != strings.Join(want, ",") {
		t.Fatalf("actions\n got %v\nwant %v", actions, want)
	}
	if d := list[len(list)-3].Detail; d != "yellow -> blue" && d != "keep forever -> 30d" {
		t.Fatalf("setting detail = %q", d)
	}

	// Paging, validation and access.
	if page := decode[[]model.AuditEntry](t, e.as(t, admin.Token, "GET", "/api/audit?limit=2&offset=1", nil)); len(page) != 2 || page[0].ID != list[1].ID {
		t.Fatalf("page = %+v", page)
	}
	wantStatus(t, e.as(t, admin.Token, "GET", "/api/audit?limit=abc", nil), http.StatusBadRequest)
	wantStatus(t, e.as(t, "", "GET", "/api/audit", nil), http.StatusUnauthorized)
}

// Members read the audit log without sign-ins, user accounts and API
// tokens; paging counts the visible entries. Read / run tokens get none.
func TestAuditLogMembers(t *testing.T) {
	e, _ := runtimeEnv(t)
	admin := e.login(t, DefaultSuperadminEmail, DefaultSuperadminPassword)
	member := e.register(t, "Mem Ber", "mem@example.com")
	for _, p := range []string{"blue", "teal", "purple"} {
		wantStatus(t, e.as(t, admin.Token, "PUT", "/api/settings", model.UpdateSettingsRequest{Palette: strPtr(p)}), http.StatusOK)
	}
	tok := decode[model.CreateTokenResponse](t, e.as(t, admin.Token, "POST", "/api/tokens", model.CreateTokenRequest{Name: "ci", Scope: model.ScopeRun}))

	all := decode[[]model.AuditEntry](t, e.as(t, admin.Token, "GET", "/api/audit", nil))
	got := decode[[]model.AuditEntry](t, e.as(t, member.Token, "GET", "/api/audit", nil))
	var visible []model.AuditEntry
	for _, en := range all {
		if !memberAuditHidden(en.Action) {
			visible = append(visible, en)
		}
	}
	if len(visible) != 3 || len(got) != 3 {
		t.Fatalf("member sees %d entries, want the 3 setting changes (admin sees %d)", len(got), len(all))
	}
	for i, en := range got {
		if en.Action != model.AuditSettingChanged || en.ID != visible[i].ID {
			t.Fatalf("member entry %d = %+v", i, en)
		}
	}
	if page := decode[[]model.AuditEntry](t, e.as(t, member.Token, "GET", "/api/audit?limit=1&offset=1", nil)); len(page) != 1 || page[0].ID != visible[1].ID {
		t.Fatalf("member page = %+v", page)
	}
	wantStatus(t, e.as(t, tok.Secret, "GET", "/api/audit", nil), http.StatusForbidden)
}

// Sign-ins are audited: success, failure (the same entry whether the
// email exists or the password is wrong) and refusal while locked, with
// the client address and never the password.
func TestAuditLogins(t *testing.T) {
	e, _ := runtimeEnv(t)
	const badPassword = "Wr0ngPassw0rd-secret!"
	login := func(email, password string) int {
		return e.as(t, "", "POST", "/api/auth/login", model.LoginRequest{Email: email, Password: password}).Code
	}
	if code := login("  Nobody@Example.com ", badPassword); code != http.StatusUnauthorized {
		t.Fatalf("unknown email: %d", code)
	}
	if code := login(DefaultSuperadminEmail, badPassword); code != http.StatusUnauthorized {
		t.Fatalf("wrong password: %d", code)
	}
	for range maxFailures { // the fifth failure locks the email
		login("locked@example.com", badPassword)
	}
	if code := login("locked@example.com", badPassword); code != http.StatusTooManyRequests {
		t.Fatalf("locked: %d", code)
	}
	long := strings.Repeat("a", 400) + "@example.com"
	login(long, badPassword)
	admin := e.login(t, DefaultSuperadminEmail, DefaultSuperadminPassword)

	list := decode[[]model.AuditEntry](t, e.as(t, admin.Token, "GET", "/api/audit", nil))
	var got []string
	for i := len(list) - 1; i >= 0; i-- { // oldest first
		a := list[i]
		got = append(got, a.Action+" "+a.Actor)
		if a.Target != a.Actor {
			t.Fatalf("target %q != actor %q", a.Target, a.Actor)
		}
		if a.Detail != "from 192.0.2.1" {
			t.Fatalf("detail = %q: %+v", a.Detail, a)
		}
		for _, secretPart := range []string{badPassword, DefaultSuperadminPassword, admin.Token} {
			if strings.Contains(a.Actor+a.Target+a.Detail, secretPart) {
				t.Fatalf("a secret leaked into the audit log: %+v", a)
			}
		}
	}
	failed := model.AuditLoginFailed + " "
	want := []string{
		failed + "nobody@example.com", // normalised
		failed + DefaultSuperadminEmail,
	}
	for range maxFailures {
		want = append(want, failed+"locked@example.com")
	}
	want = append(want,
		model.AuditLoginLocked+" locked@example.com",
		failed+long[:maxAuditEmail],
		model.AuditLoginSucceeded+" "+DefaultSuperadminEmail,
	)
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("entries\n got %v\nwant %v", got, want)
	}
}

// A channel whose URL is encrypted but cannot be decrypted answers 503
// with the variable's name, not a bare 500.
func TestUndecryptableSecretsAnswer503(t *testing.T) {
	e := newUserEnv(t)
	rec := httptest.NewRecorder()
	e.srv.writeErr(rec, httptest.NewRequest("GET", "/api/notifications", nil), secret.ErrNoKey)
	if rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), secret.KeyEnv) {
		t.Fatalf("got %d %s", rec.Code, rec.Body.String())
	}
}
