package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
)

func init() { passwordIterations = 1000 } // keep the tests fast

// DefaultSuperadminPassword is the first superadmin's password in tests.
const DefaultSuperadminPassword = "Qaz1234!"

// newUserEnv is a tokEnv with the default superadmin created.
func newUserEnv(t *testing.T, mutate ...func(*Config)) *tokEnv {
	t.Helper()
	e := newTokEnv(t, mutate...)
	created, err := EnsureDefaultSuperadmin(context.Background(), e.st, "", DefaultSuperadminPassword)
	if err != nil || !created {
		t.Fatalf("EnsureDefaultSuperadmin = %v, %v", created, err)
	}
	return e
}

func (e *tokEnv) login(t *testing.T, email, password string) model.SessionResponse {
	t.Helper()
	rec := e.as(t, "", "POST", "/api/auth/login", model.LoginRequest{Email: email, Password: password})
	wantStatus(t, rec, http.StatusOK)
	return decode[model.SessionResponse](t, rec)
}

func (e *tokEnv) register(t *testing.T, name, email string) model.SessionResponse {
	t.Helper()
	rec := e.as(t, "", "POST", "/api/auth/register", model.RegisterRequest{FullName: name, Email: email,
		Password: "Passw0rd!", SecurityQuestion: "Name of my first pet?", SecurityAnswer: "  Tekir  Kedi "})
	wantStatus(t, rec, http.StatusCreated)
	return decode[model.SessionResponse](t, rec)
}

func (e *tokEnv) me(t *testing.T, secret string) model.Identity {
	t.Helper()
	rec := e.as(t, secret, "GET", "/api/me", nil)
	wantStatus(t, rec, http.StatusOK)
	return decode[model.Identity](t, rec)
}

func TestDefaultSuperadmin(t *testing.T) {
	e := newUserEnv(t)
	if again, err := EnsureDefaultSuperadmin(context.Background(), e.st, "", DefaultSuperadminPassword); err != nil || again {
		t.Fatalf("second EnsureDefaultSuperadmin = %v, %v", again, err)
	}
	s := e.login(t, " Admin@GoLoad.local ", DefaultSuperadminPassword)
	if !strings.HasPrefix(s.Token, "gls_") || s.User.Role != model.RoleSuperadmin || s.User.Email != DefaultSuperadminEmail {
		t.Fatalf("session = %+v", s)
	}
	me := e.me(t, s.Token)
	if me.Kind != "user" || me.Scope != model.ScopeAdmin || me.Name != DefaultSuperadminEmail || me.User == nil ||
		me.User.Role != model.RoleSuperadmin {
		t.Fatalf("me = %+v", me)
	}
	// Superadmin manages users and tokens.
	wantStatus(t, e.as(t, s.Token, "GET", "/api/users", nil), 200)
	wantStatus(t, e.as(t, s.Token, "POST", "/api/tokens", model.CreateTokenRequest{Name: "adm", Scope: model.ScopeAdmin}), 201)

	health := decode[map[string]any](t, e.as(t, "", "GET", "/api/health", nil))
	if health["accounts"] != true {
		t.Fatalf("health = %v", health)
	}
}

func TestRegisterAndMemberAccess(t *testing.T) {
	e := newUserEnv(t)

	// Validation: every field is required, the answer cannot be blank.
	rec := e.as(t, "", "POST", "/api/auth/register", model.RegisterRequest{FullName: " ", Email: "bad",
		Password: "short", SecurityQuestion: "?", SecurityAnswer: "   "})
	wantAPIError(t, rec, 400, "invalid registration")
	if d := decode[model.APIError](t, rec).Details; len(d) != 5 {
		t.Fatalf("details = %v", d)
	}

	m := e.register(t, "Mel  Member", "Mel@Example.com")
	if m.User.Role != model.RoleMember || m.User.Email != "mel@example.com" || m.User.FullName != "Mel Member" ||
		m.User.SecurityQuestion != "Name of my first pet?" {
		t.Fatalf("registered = %+v", m.User)
	}
	rec = e.as(t, "", "POST", "/api/auth/register", model.RegisterRequest{FullName: "X", Email: "mel@example.com",
		Password: "Passw0rd!", SecurityQuestion: "q??", SecurityAnswer: "a"})
	wantAPIError(t, rec, 409, "already exists")
	// Hashes never leak.
	if strings.Contains(rec.Body.String(), "pbkdf2") {
		t.Fatal("hash leaked")
	}

	me := e.me(t, m.Token)
	if me.Kind != "user" || me.Scope != model.ScopeWrite || me.User.Role != model.RoleMember {
		t.Fatalf("member me = %+v", me)
	}
	// Members can do the write-scoped work...
	rec = e.as(t, m.Token, "POST", "/api/tests", map[string]string{"name": "by-member", "yaml": closedSchedYAML})
	wantStatus(t, rec, 201)
	tst := decode[model.Test](t, rec)
	rec = e.as(t, m.Token, "POST", "/api/tests/"+tst.ID+"/runs", nil)
	wantStatus(t, rec, 201)
	if r := decode[model.Run](t, rec); r.StartedBy != "user:mel@example.com" {
		t.Fatalf("started_by = %q", r.StartedBy)
	}
	// ...but cannot see or touch other users.
	wantAPIError(t, e.as(t, m.Token, "GET", "/api/users", nil), 403, `your role "member" cannot do this`)
	wantStatus(t, e.as(t, m.Token, "GET", "/api/users/"+m.User.ID, nil), 403)
	wantStatus(t, e.as(t, m.Token, "DELETE", "/api/users/"+m.User.ID, nil), 403)
	wantStatus(t, e.as(t, m.Token, "PUT", "/api/users/"+m.User.ID+"/password", model.SetPasswordRequest{Password: "Whatever1!"}), 403)
}

func TestMemberTokens(t *testing.T) {
	e := newUserEnv(t)
	admin := e.login(t, DefaultSuperadminEmail, DefaultSuperadminPassword)
	m := e.register(t, "Mel", "mel@example.com")
	other := e.register(t, "Oz", "oz@example.com")

	mint := func(secret, name string, scope model.TokenScope) *httpResult {
		rec := e.as(t, secret, "POST", "/api/tokens", model.CreateTokenRequest{Name: name, Scope: scope})
		return &httpResult{rec.Code, rec.Body.String(), rec}
	}
	if r := mint(m.Token, "mel-ci", model.ScopeWrite); r.code != 201 {
		t.Fatalf("member mint = %d %s", r.code, r.body)
	}
	if r := mint(m.Token, "mel-admin", model.ScopeAdmin); r.code != 403 || !strings.Contains(r.body, "cannot create a token") {
		t.Fatalf("member admin mint = %d %s", r.code, r.body)
	}
	mint(other.Token, "oz-ci", model.ScopeRun)
	adminTok := decode[model.CreateTokenResponse](t, mint(admin.Token, "admin-ci", model.ScopeAdmin).rec)
	e.mint(t, "master-ci", model.ScopeRead, 0)

	names := func(secret string) []string {
		rec := e.as(t, secret, "GET", "/api/tokens", nil)
		wantStatus(t, rec, 200)
		var out []string
		for _, tk := range decode[[]model.APIToken](t, rec) {
			out = append(out, tk.Name)
		}
		return out
	}
	if got := names(m.Token); len(got) != 1 || got[0] != "mel-ci" {
		t.Fatalf("member sees %v", got)
	}
	if got := names(admin.Token); len(got) != 4 {
		t.Fatalf("superadmin sees %v", got)
	}
	if got := names(master); len(got) != 4 {
		t.Fatalf("master sees %v", got)
	}
	// A member cannot revoke someone else's token.
	wantAPIError(t, e.as(t, m.Token, "DELETE", "/api/tokens/"+adminTok.Token.ID, nil), 404, "not found")
	wantStatus(t, e.as(t, admin.Token, "GET", "/api/users", nil), 200)

	// The member's token works with its own scope and lists its owner.
	rec := e.as(t, admin.Token, "GET", "/api/tokens", nil)
	for _, tk := range decode[[]model.APIToken](t, rec) {
		if tk.Name == "mel-ci" && (tk.OwnerID != m.User.ID || tk.OwnerEmail != "mel@example.com") {
			t.Fatalf("owner fields = %+v", tk)
		}
	}

	// An owned token never grants more than its owner's role: demote the
	// superadmin (after promoting another) and its admin token drops to write.
	wantStatus(t, e.as(t, admin.Token, "PUT", "/api/users/"+other.User.ID,
		model.UpdateUserRequest{FullName: "Oz", Email: "oz@example.com", Role: model.RoleSuperadmin}), 200)
	wantStatus(t, e.as(t, adminTok.Secret, "GET", "/api/users", nil), 200)
	wantStatus(t, e.as(t, other.Token, "PUT", "/api/users/"+admin.User.ID,
		model.UpdateUserRequest{FullName: "Ex Admin", Email: DefaultSuperadminEmail, Role: model.RoleMember}), 200)
	wantAPIError(t, e.as(t, adminTok.Secret, "GET", "/api/users", nil), 403, `this token has scope "write"`)

	// Deleting a user revokes its tokens at once.
	melTok := decode[model.CreateTokenResponse](t, mint(m.Token, "mel-2", model.ScopeRead).rec)
	wantStatus(t, e.as(t, melTok.Secret, "GET", "/api/tests", nil), 200)
	wantStatus(t, e.as(t, other.Token, "DELETE", "/api/users/"+m.User.ID, nil), 204)
	wantStatus(t, e.as(t, melTok.Secret, "GET", "/api/tests", nil), 401)
	wantStatus(t, e.as(t, m.Token, "GET", "/api/tests", nil), 401)
}

type httpResult struct {
	code int
	body string
	rec  *httptest.ResponseRecorder
}

const missingUUID = "00000000-0000-4000-8000-000000000000"

func TestLoginFailuresLockOut(t *testing.T) {
	e := newUserEnv(t)
	for i := 0; i < maxFailures; i++ {
		wantAPIError(t, e.as(t, "", "POST", "/api/auth/login", model.LoginRequest{Email: DefaultSuperadminEmail, Password: "nope"}),
			401, "invalid email or password")
	}
	wantAPIError(t, e.as(t, "", "POST", "/api/auth/login", model.LoginRequest{Email: DefaultSuperadminEmail, Password: DefaultSuperadminPassword}),
		429, "too many failed attempts")
	// Unknown emails answer like wrong passwords.
	wantAPIError(t, e.as(t, "", "POST", "/api/auth/login", model.LoginRequest{Email: "ghost@example.com", Password: "x"}),
		401, "invalid email or password")
	// A wrong-shaped session secret is a plain 401.
	wantStatus(t, e.as(t, "gls_unknown", "GET", "/api/tests", nil), 401)
}

func TestForgotPasswordWithSecurityQuestion(t *testing.T) {
	e := newUserEnv(t)
	m := e.register(t, "Mel", "mel@example.com")

	rec := e.as(t, "", "POST", "/api/auth/forgot/question", model.ForgotQuestionRequest{Email: "MEL@example.com"})
	wantStatus(t, rec, 200)
	if q := decode[model.ForgotQuestionResponse](t, rec); q.Question != "Name of my first pet?" {
		t.Fatalf("question = %+v", q)
	}
	// The default superadmin has no question yet.
	wantAPIError(t, e.as(t, "", "POST", "/api/auth/forgot/question", model.ForgotQuestionRequest{Email: DefaultSuperadminEmail}),
		404, "ask a superadmin")

	wantAPIError(t, e.as(t, "", "POST", "/api/auth/forgot/reset", model.ForgotResetRequest{Email: "mel@example.com",
		Answer: "  ", NewPassword: "NewPassw0rd!"}), 400, "invalid request")
	wantAPIError(t, e.as(t, "", "POST", "/api/auth/forgot/reset", model.ForgotResetRequest{Email: "mel@example.com",
		Answer: "wrong", NewPassword: "NewPassw0rd!"}), 401, "wrong")
	// The answer is case- and spacing-insensitive.
	wantStatus(t, e.as(t, "", "POST", "/api/auth/forgot/reset", model.ForgotResetRequest{Email: "mel@example.com",
		Answer: "tekir   KEDI", NewPassword: "NewPassw0rd!"}), 204)
	// Old sessions end; the new password works, the old one does not.
	wantStatus(t, e.as(t, m.Token, "GET", "/api/tests", nil), 401)
	wantStatus(t, e.as(t, "", "POST", "/api/auth/login", model.LoginRequest{Email: "mel@example.com", Password: "Passw0rd!"}), 401)
	e.login(t, "mel@example.com", "NewPassw0rd!")
}

func TestSuperadminManagesUsers(t *testing.T) {
	e := newUserEnv(t)
	admin := e.login(t, DefaultSuperadminEmail, DefaultSuperadminPassword)
	m := e.register(t, "Mel", "mel@example.com")

	rec := e.as(t, admin.Token, "GET", "/api/users", nil)
	wantStatus(t, rec, 200)
	if list := decode[[]model.User](t, rec); len(list) != 2 || list[0].Email != DefaultSuperadminEmail || list[1].ID != m.User.ID {
		t.Fatalf("users = %+v", list)
	}
	rec = e.as(t, admin.Token, "PUT", "/api/users/"+m.User.ID, model.UpdateUserRequest{FullName: "Mel M", Email: "mel.m@example.com", Role: model.RoleMember})
	wantStatus(t, rec, 200)
	if u := decode[model.User](t, rec); u.FullName != "Mel M" || u.Email != "mel.m@example.com" {
		t.Fatalf("updated = %+v", u)
	}
	wantAPIError(t, e.as(t, admin.Token, "PUT", "/api/users/"+m.User.ID, model.UpdateUserRequest{FullName: "x", Email: DefaultSuperadminEmail, Role: model.RoleMember}),
		409, "already exists")
	wantAPIError(t, e.as(t, admin.Token, "PUT", "/api/users/"+m.User.ID, model.UpdateUserRequest{FullName: "x", Email: "a@b.io", Role: "root"}),
		400, "invalid user")
	wantAPIError(t, e.as(t, admin.Token, "PUT", "/api/users/"+admin.User.ID, model.UpdateUserRequest{FullName: "A", Email: DefaultSuperadminEmail, Role: model.RoleMember}),
		409, "last superadmin")
	wantAPIError(t, e.as(t, admin.Token, "DELETE", "/api/users/"+admin.User.ID, nil), 409, "last superadmin")
	wantStatus(t, e.as(t, admin.Token, "GET", "/api/users/"+missingUUID, nil), 404)

	// Password reset by the superadmin ends the member's sessions.
	wantStatus(t, e.as(t, admin.Token, "PUT", "/api/users/"+m.User.ID+"/password", model.SetPasswordRequest{Password: "Reset123!"}), 204)
	wantStatus(t, e.as(t, m.Token, "GET", "/api/tests", nil), 401)
	m2 := e.login(t, "mel.m@example.com", "Reset123!")

	// Security question reset; the answer cannot be blank.
	wantAPIError(t, e.as(t, admin.Token, "PUT", "/api/users/"+m.User.ID+"/security", model.SetSecurityRequest{Question: "City?", Answer: " "}),
		400, "invalid security question")
	wantStatus(t, e.as(t, admin.Token, "PUT", "/api/users/"+m.User.ID+"/security", model.SetSecurityRequest{Question: "City?", Answer: "Izmir"}), 204)
	rec = e.as(t, "", "POST", "/api/auth/forgot/question", model.ForgotQuestionRequest{Email: "mel.m@example.com"})
	if q := decode[model.ForgotQuestionResponse](t, rec); q.Question != "City?" {
		t.Fatalf("question = %+v", q)
	}

	// The master token is admin too.
	wantStatus(t, e.as(t, master, "GET", "/api/users", nil), 200)

	wantStatus(t, e.as(t, admin.Token, "DELETE", "/api/users/"+m.User.ID, nil), 204)
	wantStatus(t, e.as(t, m2.Token, "GET", "/api/tests", nil), 401)
	wantStatus(t, e.as(t, admin.Token, "DELETE", "/api/users/"+m.User.ID, nil), 404)
}

func TestProfileAndLogout(t *testing.T) {
	e := newUserEnv(t)
	admin := e.login(t, DefaultSuperadminEmail, DefaultSuperadminPassword)
	other := e.login(t, DefaultSuperadminEmail, DefaultSuperadminPassword)

	wantAPIError(t, e.as(t, admin.Token, "PUT", "/api/me", model.UpdateProfileRequest{CurrentPassword: "nope", NewPassword: "Changed123!"}),
		400, "current password is wrong")
	wantAPIError(t, e.as(t, admin.Token, "PUT", "/api/me", model.UpdateProfileRequest{CurrentPassword: DefaultSuperadminPassword}),
		400, "invalid profile update")
	wantAPIError(t, e.as(t, admin.Token, "PUT", "/api/me", model.UpdateProfileRequest{CurrentPassword: DefaultSuperadminPassword,
		SecurityQuestion: "Favourite city?"}), 400, "invalid profile update")

	rec := e.as(t, admin.Token, "PUT", "/api/me", model.UpdateProfileRequest{CurrentPassword: DefaultSuperadminPassword,
		FullName: "Alice", NewPassword: "Changed123!", SecurityQuestion: "Favourite city?", SecurityAnswer: "Ankara"})
	wantStatus(t, rec, 200)
	if u := decode[model.User](t, rec); u.FullName != "Alice" || u.SecurityQuestion != "Favourite city?" {
		t.Fatalf("profile = %+v", u)
	}
	// The current session stays, the other one ends.
	wantStatus(t, e.as(t, admin.Token, "GET", "/api/tests", nil), 200)
	wantStatus(t, e.as(t, other.Token, "GET", "/api/tests", nil), 401)
	e.login(t, DefaultSuperadminEmail, "Changed123!")

	// Profiles are for users only.
	wantAPIError(t, e.as(t, master, "PUT", "/api/me", model.UpdateProfileRequest{CurrentPassword: "x", FullName: "y"}), 400, "only signed-in users")

	wantStatus(t, e.as(t, admin.Token, "POST", "/api/auth/logout", nil), 204)
	wantStatus(t, e.as(t, admin.Token, "GET", "/api/tests", nil), 401)
}

func TestAccountsDisabledWithoutAuth(t *testing.T) {
	e := newTokEnv(t, func(c *Config) { c.AuthToken = "" })
	wantAPIError(t, e.as(t, "", "POST", "/api/auth/register", model.RegisterRequest{}), 409, "user accounts need serve -token")
	wantAPIError(t, e.as(t, "", "POST", "/api/auth/login", model.LoginRequest{}), 409, "user accounts need serve -token")
	wantAPIError(t, e.as(t, "", "GET", "/api/users", nil), 409, "user accounts need serve -token")
	health := decode[map[string]any](t, e.as(t, "", "GET", "/api/health", nil))
	if health["accounts"] != false {
		t.Fatalf("health = %v", health)
	}
}

func TestNormAnswer(t *testing.T) {
	want := normAnswer("Fatma Hanım")
	for _, in := range []string{"FATMA HANIM", "  fatma   hanım ", "Fatma Hanim", "İzmir"} {
		got := normAnswer(in)
		if in == "İzmir" {
			if got != "izmir" {
				t.Errorf("normAnswer(%q) = %q", in, got)
			}
			continue
		}
		if got != want {
			t.Errorf("normAnswer(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestPasswordHashing(t *testing.T) {
	h, err := hashSecret("Qaz1234!")
	if err != nil || !strings.HasPrefix(h, "pbkdf2-sha256$1000$") {
		t.Fatalf("hash = %q, %v", h, err)
	}
	h2, _ := hashSecret("Qaz1234!")
	if h == h2 {
		t.Fatal("hashes are not salted")
	}
	if !checkSecret(h, "Qaz1234!") || checkSecret(h, "qaz1234!") || checkSecret("", "") || checkSecret("pbkdf2-sha256$x$y$z", "a") {
		t.Fatal("checkSecret is wrong")
	}
}

func TestEnsureDefaultSuperadminConfigured(t *testing.T) {
	e := newTokEnv(t)
	if _, err := EnsureDefaultSuperadmin(context.Background(), e.st, "ops@example.com", "short"); err == nil {
		t.Fatal("a 5-character password was accepted")
	}
	created, err := EnsureDefaultSuperadmin(context.Background(), e.st, " Ops@Example.com ", "a-long-secret")
	if err != nil || !created {
		t.Fatalf("EnsureDefaultSuperadmin = %v, %v", created, err)
	}
	s := e.login(t, "ops@example.com", "a-long-secret")
	if s.User.Role != model.RoleSuperadmin {
		t.Fatalf("role = %q", s.User.Role)
	}
	wantStatus(t, e.as(t, "", "POST", "/api/auth/login", model.LoginRequest{Email: DefaultSuperadminEmail, Password: DefaultSuperadminPassword}), 401)
	if pw, err := GenerateSuperadminPassword(); err != nil || len(pw) < 20 {
		t.Fatalf("GenerateSuperadminPassword = %q, %v", pw, err)
	}
}

func TestRegisterDomains(t *testing.T) {
	signUp := func(e *tokEnv, email string) *httptest.ResponseRecorder {
		return e.as(t, "", "POST", "/api/auth/register", model.RegisterRequest{FullName: "New One", Email: email,
			Password: "Passw0rd!", SecurityQuestion: "Name of my first pet?", SecurityAnswer: "tekir"})
	}
	health := func(e *tokEnv) map[string]any {
		return decode[map[string]any](t, e.as(t, "", "GET", "/api/health", nil))
	}

	closed := newUserEnv(t, func(c *Config) { c.RegisterDomains = nil })
	wantAPIError(t, signUp(closed, "a@corp.example"), 403, "self sign-up is closed")
	if h := health(closed); h["registration"] != false || h["accounts"] != true {
		t.Fatalf("closed health = %v", h)
	}

	limited := newUserEnv(t, func(c *Config) { c.RegisterDomains = []string{"corp.example", "corp2.example"} })
	wantAPIError(t, signUp(limited, "a@gmail.com"), 403, "limited to @corp.example, @corp2.example")
	wantAPIError(t, signUp(limited, "a@sub.corp.example"), 403, "limited to")
	wantStatus(t, signUp(limited, " A@Corp2.Example "), http.StatusCreated)
	if h := health(limited); h["registration"] != true {
		t.Fatalf("limited health = %v", h)
	}
	// Validation still comes first, so a bad body is a 400, not a 403.
	wantAPIError(t, limited.as(t, "", "POST", "/api/auth/register", model.RegisterRequest{Email: "bad"}), 400, "invalid registration")
}

func TestParseRegisterDomains(t *testing.T) {
	for in, want := range map[string]string{"": "", " ": "", "*": "*", "a.com, *": "*", "@Corp.Example, b.io ,": "corp.example,b.io"} {
		got, err := ParseRegisterDomains(in)
		if err != nil || strings.Join(got, ",") != want {
			t.Fatalf("ParseRegisterDomains(%q) = %v, %v; want %q", in, got, err, want)
		}
	}
	for _, bad := range []string{"localhost", "a@b.com", "*.corp.example", ".com", "corp.", "a b.com"} {
		if _, err := ParseRegisterDomains(bad); err == nil {
			t.Fatalf("ParseRegisterDomains(%q) accepted", bad)
		}
	}
}

func TestCreateUser(t *testing.T) {
	e := newUserEnv(t, func(c *Config) { c.RegisterDomains = nil }) // works with sign-up closed
	admin := e.login(t, DefaultSuperadminEmail, DefaultSuperadminPassword)
	req := model.CreateUserRequest{FullName: " Ayşe Yılmaz ", Email: " Ayse@Corp.Example ", Password: "Init1al-pass", Role: model.RoleMember}

	rec := e.as(t, admin.Token, "POST", "/api/users", req)
	wantStatus(t, rec, http.StatusCreated)
	u := decode[model.User](t, rec)
	if u.Email != "ayse@corp.example" || u.FullName != "Ayşe Yılmaz" || u.Role != model.RoleMember || u.SecurityQuestion != "" {
		t.Fatalf("created = %+v", u)
	}
	if s := e.login(t, "ayse@corp.example", "Init1al-pass"); s.User.ID != u.ID {
		t.Fatalf("login as the new user = %+v", s.User)
	}
	wantAPIError(t, e.as(t, admin.Token, "POST", "/api/users", req), 409, "already exists")
	bad := e.as(t, admin.Token, "POST", "/api/users", model.CreateUserRequest{Email: "x", Password: "short", Role: "root"})
	if ae := wantAPIError(t, bad, 400, "invalid user"); len(ae.Details) != 4 {
		t.Fatalf("details = %v", ae.Details)
	}

	// Members and write tokens cannot add users.
	member := e.login(t, "ayse@corp.example", "Init1al-pass")
	req.Email = "x@corp.example"
	wantStatus(t, e.as(t, member.Token, "POST", "/api/users", req), http.StatusForbidden)
	wantStatus(t, e.as(t, "", "POST", "/api/users", req), http.StatusUnauthorized)

	audit := decode[[]model.AuditEntry](t, e.as(t, admin.Token, "GET", "/api/audit", nil))
	found := false
	for _, a := range audit {
		found = found || (a.Action == model.AuditUserCreated && a.Target == "ayse@corp.example" && a.Actor == DefaultSuperadminEmail)
	}
	if !found {
		t.Fatalf("no user.created audit entry: %+v", audit)
	}
}
