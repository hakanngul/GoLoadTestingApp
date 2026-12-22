package api

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"math"
	"net"
	"net/http"
	"strings"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
	"github.com/hakanngul/GoLoadTestingApp/internal/store"
)

// User accounts: email + password sign-in with bearer session tokens,
// password recovery through the user's own security question, and user
// management for superadmins. Accounts are only active when auth is
// enabled (serve -token); the master token and API tokens keep working
// next to them.
const (
	sessionSecretPrefix = "gls_"
	sessionTTL          = 7 * 24 * time.Hour

	// DefaultSuperadminEmail is the email of the account
	// EnsureDefaultSuperadmin creates in an empty user table when no other
	// email is given. There is no default password.
	DefaultSuperadminEmail = "admin@goload.local"
	defaultSuperadminName  = "Super Admin"
)

// publicRoutes are reachable without credentials (when auth is enabled).
var publicRoutes = map[string]bool{
	"POST /api/auth/register":        true,
	"POST /api/auth/login":           true,
	"POST /api/auth/forgot/question": true,
	"POST /api/auth/forgot/reset":    true,
}

var (
	errAccountsDisabled = &httpError{status: http.StatusConflict, msg: "user accounts need serve -token (auth is disabled)"}
	errBadCredentials   = &httpError{status: http.StatusUnauthorized, msg: "invalid email or password"}
	errWrongAnswer      = &httpError{status: http.StatusUnauthorized, msg: "the answer to the security question is wrong"}
	errEmailTaken       = &httpError{status: http.StatusConflict, msg: "an account with this email already exists"}
	errLastSuperadmin   = &httpError{status: http.StatusConflict, msg: "the last superadmin cannot be demoted or deleted"}
	errRegisterClosed   = &httpError{status: http.StatusForbidden, msg: "self sign-up is closed; ask a superadmin to create your account"}
	errNotAUser         = &httpError{status: http.StatusBadRequest, msg: "only signed-in users have a profile; sign in with email and password"}
)

// ValidateInitialSuperadmin checks the email and password given for the
// first superadmin (serve: GOLOAD_ADMIN_EMAIL / GOLOAD_ADMIN_PASSWORD).
func ValidateInitialSuperadmin(email, password string) error {
	if err := validEmail(normEmail(email)); err != nil {
		return err
	}
	return validPassword("password", password)
}

// GenerateSuperadminPassword returns a random password for the first
// superadmin when none is configured.
func GenerateSuperadminPassword() (string, error) {
	var b [18]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b[:]), nil
}

// EnsureDefaultSuperadmin creates a superadmin with email and password when
// st keeps users and has none yet. An empty email means
// DefaultSuperadminEmail. It reports whether the account was created; an
// existing user table is never changed.
func EnsureDefaultSuperadmin(ctx context.Context, st store.Store, email, password string) (bool, error) {
	us, ok := st.(store.UserStore)
	if !ok {
		return false, nil
	}
	n, err := us.CountUsers(ctx)
	if err != nil || n > 0 {
		return false, err
	}
	if email == "" {
		email = DefaultSuperadminEmail
	}
	if err := ValidateInitialSuperadmin(email, password); err != nil {
		return false, err
	}
	hash, err := hashSecret(password)
	if err != nil {
		return false, err
	}
	_, err = us.CreateUser(ctx, model.User{FullName: defaultSuperadminName, Email: normEmail(email),
		Role: model.RoleSuperadmin}, store.UserSecrets{PasswordHash: hash})
	if errors.Is(err, store.ErrConflict) {
		return false, nil // created concurrently
	}
	return err == nil, err
}

// userStore returns the store behind the account routes, or the error to
// answer with.
func (s *server) userStore() (store.UserStore, error) {
	if s.authToken == "" {
		return nil, errAccountsDisabled
	}
	if s.users == nil {
		return nil, &httpError{status: http.StatusServiceUnavailable, msg: "user accounts are not supported by this store"}
	}
	return s.users, nil
}

func tooManyAttempts(wait time.Duration) error {
	mins := int(math.Ceil(wait.Minutes()))
	return &httpError{status: http.StatusTooManyRequests,
		msg: fmt.Sprintf("too many failed attempts; try again in %d minute(s)", max(mins, 1))}
}

// newSession signs u in and returns the session secret.
func (s *server) newSession(ctx context.Context, us store.UserStore, u model.User) (model.SessionResponse, error) {
	var b [32]byte
	if _, err := rand.Read(b[:]); err != nil {
		return model.SessionResponse{}, err
	}
	secret := sessionSecretPrefix + base64.RawURLEncoding.EncodeToString(b[:])
	exp := time.Now().Add(sessionTTL).UTC().Truncate(time.Microsecond)
	if err := us.CreateSession(ctx, u.ID, hashToken(secret), exp); err != nil {
		return model.SessionResponse{}, err
	}
	return model.SessionResponse{Token: secret, ExpiresAt: exp, User: u}, nil
}

// lookupSession resolves a "gls_" bearer secret to a user identity. ok is
// false for unknown or expired sessions.
func (s *server) lookupSession(ctx context.Context, secret string) (model.Identity, bool, error) {
	h := hashToken(secret)
	u, err := s.users.SessionUser(ctx, h, time.Now())
	if errors.Is(err, store.ErrNotFound) {
		return model.Identity{}, false, nil
	}
	if err != nil {
		return model.Identity{}, false, err
	}
	id := model.Identity{Kind: "user", Name: u.Email, Scope: u.Role.Scope(), User: &u}
	return id.WithSessionHash(h), true, nil
}

// ---- public routes ---------------------------------------------------------

// ParseRegisterDomains parses serve -register-domains: a comma-separated
// list of email domains allowed to sign up ("example.com,corp.example"),
// "*" for any email, or "" to close self sign-up.
func ParseRegisterDomains(s string) ([]string, error) {
	var out []string
	for _, d := range strings.Split(s, ",") {
		d = strings.ToLower(strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(d), "@")))
		switch {
		case d == "":
			continue
		case d == "*":
			return []string{"*"}, nil
		case strings.ContainsAny(d, "@*/ ") || !strings.Contains(d, ".") || strings.HasPrefix(d, ".") || strings.HasSuffix(d, "."):
			return nil, fmt.Errorf("register domains: %q is not a domain (use example.com, or * for any)", d)
		}
		out = append(out, d)
	}
	return out, nil
}

// registerAllowed reports whether email may sign up itself, or the error
// to answer with.
func (s *server) registerAllowed(email string) error {
	if len(s.registerDomains) == 0 {
		return errRegisterClosed
	}
	domain := email[strings.LastIndexByte(email, '@')+1:]
	for _, d := range s.registerDomains {
		if d == "*" || d == domain {
			return nil
		}
	}
	return &httpError{status: http.StatusForbidden,
		msg: "self sign-up is limited to @" + strings.Join(s.registerDomains, ", @") + " addresses; ask a superadmin to create your account"}
}

func (s *server) handleRegister(w http.ResponseWriter, r *http.Request) {
	us, err := s.userStore()
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	if len(s.registerDomains) == 0 {
		s.writeErr(w, r, errRegisterClosed)
		return
	}
	var req model.RegisterRequest
	if err := decodeJSON(w, r, &req); err != nil {
		s.writeErr(w, r, err)
		return
	}
	name, email := normName(req.FullName), normEmail(req.Email)
	question, answer := normName(req.SecurityQuestion), normAnswer(req.SecurityAnswer)
	var problems []string
	for _, e := range []error{validFullName(name), validEmail(email), validPassword("password", req.Password)} {
		if e != nil {
			problems = append(problems, e.Error())
		}
	}
	problems = append(problems, validSecurity("security_question", "security_answer", question, answer)...)
	if len(problems) > 0 {
		s.writeErr(w, r, &httpError{status: http.StatusBadRequest, msg: "invalid registration", details: problems})
		return
	}
	if err := s.registerAllowed(email); err != nil {
		s.writeErr(w, r, err)
		return
	}
	pw, err := hashSecret(req.Password)
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	ans, err := hashSecret(answer)
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	u, err := us.CreateUser(r.Context(), model.User{FullName: name, Email: email, Role: model.RoleMember,
		SecurityQuestion: question}, store.UserSecrets{PasswordHash: pw, AnswerHash: ans})
	if errors.Is(err, store.ErrConflict) {
		s.writeErr(w, r, errEmailTaken)
		return
	}
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	res, err := s.newSession(r.Context(), us, u)
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	s.auditAs(r, u.Email, model.AuditUserRegistered, u.Email, "self sign-up as member")
	writeJSON(w, http.StatusCreated, res)
}

func (s *server) handleLogin(w http.ResponseWriter, r *http.Request) {
	us, err := s.userStore()
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	var req model.LoginRequest
	if err := decodeJSON(w, r, &req); err != nil {
		s.writeErr(w, r, err)
		return
	}
	email := normEmail(req.Email)
	key := "login:" + email
	now := time.Now()
	typed, from := clipRunes(email, maxAuditEmail), "from "+clientAddr(r)
	if wait := s.limiter.locked(key, now); wait > 0 {
		s.auditAs(r, typed, model.AuditLoginLocked, typed, from)
		s.writeErr(w, r, tooManyAttempts(wait))
		return
	}
	u, sec, err := us.UserByEmail(r.Context(), email)
	switch {
	case errors.Is(err, store.ErrNotFound):
		burnSecretCheck(req.Password)
		s.limiter.fail(key, now)
		s.auditAs(r, typed, model.AuditLoginFailed, typed, from)
		s.writeErr(w, r, errBadCredentials)
		return
	case err != nil:
		s.writeErr(w, r, err)
		return
	}
	if !checkSecret(sec.PasswordHash, req.Password) {
		s.limiter.fail(key, now)
		s.auditAs(r, typed, model.AuditLoginFailed, typed, from) // same entry as an unknown email
		s.writeErr(w, r, errBadCredentials)
		return
	}
	s.limiter.reset(key)
	res, err := s.newSession(r.Context(), us, u)
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	s.auditAs(r, u.Email, model.AuditLoginSucceeded, u.Email, from)
	writeJSON(w, http.StatusOK, res)
}

// maxAuditEmail caps a typed email recorded in the audit log, so
// arbitrary input cannot bloat the table (254 is the longest valid
// address).
const maxAuditEmail = 254

// clipRunes returns s cut to at most n runes.
func clipRunes(s string, n int) string {
	i := 0
	for j := range s {
		if i == n {
			return s[:j]
		}
		i++
	}
	return s
}

// clientAddr is the host part of the connection's remote address. Proxy
// headers (X-Forwarded-For) are client-controlled and deliberately ignored.
func clientAddr(r *http.Request) string {
	if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil {
		return host
	}
	return r.RemoteAddr
}

func (s *server) handleForgotQuestion(w http.ResponseWriter, r *http.Request) {
	us, err := s.userStore()
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	var req model.ForgotQuestionRequest
	if err := decodeJSON(w, r, &req); err != nil {
		s.writeErr(w, r, err)
		return
	}
	u, sec, err := us.UserByEmail(r.Context(), normEmail(req.Email))
	if errors.Is(err, store.ErrNotFound) || (err == nil && (sec.AnswerHash == "" || u.SecurityQuestion == "")) {
		s.writeErr(w, r, &httpError{status: http.StatusNotFound,
			msg: "no security question is set for this email; ask a superadmin to reset your password"})
		return
	}
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, model.ForgotQuestionResponse{Question: u.SecurityQuestion})
}

func (s *server) handleForgotReset(w http.ResponseWriter, r *http.Request) {
	us, err := s.userStore()
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	var req model.ForgotResetRequest
	if err := decodeJSON(w, r, &req); err != nil {
		s.writeErr(w, r, err)
		return
	}
	email, answer := normEmail(req.Email), normAnswer(req.Answer)
	var problems []string
	if answer == "" {
		problems = append(problems, "answer: required")
	}
	if e := validPassword("new_password", req.NewPassword); e != nil {
		problems = append(problems, e.Error())
	}
	if len(problems) > 0 {
		s.writeErr(w, r, &httpError{status: http.StatusBadRequest, msg: "invalid request", details: problems})
		return
	}
	key := "forgot:" + email
	now := time.Now()
	if wait := s.limiter.locked(key, now); wait > 0 {
		s.writeErr(w, r, tooManyAttempts(wait))
		return
	}
	u, sec, err := us.UserByEmail(r.Context(), email)
	if err != nil && !errors.Is(err, store.ErrNotFound) {
		s.writeErr(w, r, err)
		return
	}
	if err != nil || sec.AnswerHash == "" {
		burnSecretCheck(answer)
		s.limiter.fail(key, now)
		s.writeErr(w, r, errWrongAnswer)
		return
	}
	if !checkSecret(sec.AnswerHash, answer) {
		s.limiter.fail(key, now)
		s.writeErr(w, r, errWrongAnswer)
		return
	}
	hash, err := hashSecret(req.NewPassword)
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	if err := us.SetUserPassword(r.Context(), u.ID, hash, ""); err != nil {
		s.writeErr(w, r, err)
		return
	}
	s.limiter.reset(key)
	s.limiter.reset("login:" + email)
	w.WriteHeader(http.StatusNoContent)
}

// ---- signed-in user --------------------------------------------------------

func (s *server) handleLogout(w http.ResponseWriter, r *http.Request) {
	id, _ := model.IdentityFrom(r.Context())
	if id.Kind == "user" && s.users != nil {
		if err := s.users.DeleteSession(r.Context(), id.SessionHash()); err != nil {
			s.writeErr(w, r, err)
			return
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

// handleUpdateProfile answers PUT /api/me: the signed-in user changes its
// name, password and/or security question, confirming the current
// password.
func (s *server) handleUpdateProfile(w http.ResponseWriter, r *http.Request) {
	us, err := s.userStore()
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	id, _ := model.IdentityFrom(r.Context())
	if id.Kind != "user" || id.User == nil {
		s.writeErr(w, r, errNotAUser)
		return
	}
	var req model.UpdateProfileRequest
	if err := decodeJSON(w, r, &req); err != nil {
		s.writeErr(w, r, err)
		return
	}
	name := normName(req.FullName)
	question, answer := normName(req.SecurityQuestion), normAnswer(req.SecurityAnswer)
	var problems []string
	if req.CurrentPassword == "" {
		problems = append(problems, "current_password: required")
	}
	if name != "" {
		if e := validFullName(name); e != nil {
			problems = append(problems, e.Error())
		}
	}
	if req.NewPassword != "" {
		if e := validPassword("new_password", req.NewPassword); e != nil {
			problems = append(problems, e.Error())
		}
	}
	setSecurity := question != "" || answer != ""
	if setSecurity {
		problems = append(problems, validSecurity("security_question", "security_answer", question, answer)...)
	}
	if name == "" && req.NewPassword == "" && !setSecurity {
		problems = append(problems, "nothing to change: set full_name, new_password or security_question + security_answer")
	}
	if len(problems) > 0 {
		s.writeErr(w, r, &httpError{status: http.StatusBadRequest, msg: "invalid profile update", details: problems})
		return
	}

	ctx := r.Context()
	cur, sec, err := us.UserByEmail(ctx, id.User.Email)
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	key := "login:" + cur.Email
	now := time.Now()
	if wait := s.limiter.locked(key, now); wait > 0 {
		s.writeErr(w, r, tooManyAttempts(wait))
		return
	}
	if !checkSecret(sec.PasswordHash, req.CurrentPassword) {
		s.limiter.fail(key, now)
		s.writeErr(w, r, &httpError{status: http.StatusBadRequest, msg: "current password is wrong"})
		return
	}
	s.limiter.reset(key)

	if name != "" && name != cur.FullName {
		cur.FullName = name
		if _, err := us.UpdateUser(ctx, cur); err != nil {
			s.writeErr(w, r, err)
			return
		}
	}
	if req.NewPassword != "" {
		hash, err := hashSecret(req.NewPassword)
		if err == nil {
			err = us.SetUserPassword(ctx, cur.ID, hash, id.SessionHash())
		}
		if err != nil {
			s.writeErr(w, r, err)
			return
		}
	}
	if setSecurity {
		ans, err := hashSecret(answer)
		if err == nil {
			err = us.SetUserSecurity(ctx, cur.ID, question, ans)
		}
		if err != nil {
			s.writeErr(w, r, err)
			return
		}
	}
	u, err := us.GetUser(ctx, cur.ID)
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, u)
}

// ---- user management (superadmin) -----------------------------------------

func (s *server) handleListUsers(w http.ResponseWriter, r *http.Request) {
	us, err := s.userStore()
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	list, err := us.ListUsers(r.Context())
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, nonNil(list))
}

// handleCreateUser answers POST /api/users: a superadmin adds an account
// (works whether or not self sign-up is open).
func (s *server) handleCreateUser(w http.ResponseWriter, r *http.Request) {
	us, err := s.userStore()
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	var req model.CreateUserRequest
	if err := decodeJSON(w, r, &req); err != nil {
		s.writeErr(w, r, err)
		return
	}
	name, email := normName(req.FullName), normEmail(req.Email)
	var problems []string
	for _, e := range []error{validFullName(name), validEmail(email), validPassword("password", req.Password)} {
		if e != nil {
			problems = append(problems, e.Error())
		}
	}
	if !req.Role.Valid() {
		problems = append(problems, `role: "superadmin" or "member"`)
	}
	if len(problems) > 0 {
		s.writeErr(w, r, &httpError{status: http.StatusBadRequest, msg: "invalid user", details: problems})
		return
	}
	pw, err := hashSecret(req.Password)
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	u, err := us.CreateUser(r.Context(), model.User{FullName: name, Email: email, Role: req.Role}, store.UserSecrets{PasswordHash: pw})
	if errors.Is(err, store.ErrConflict) {
		s.writeErr(w, r, errEmailTaken)
		return
	}
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	s.audit(r, model.AuditUserCreated, u.Email, fmt.Sprintf("name %q, role %s", u.FullName, u.Role))
	writeJSON(w, http.StatusCreated, u)
}

func (s *server) handleGetUser(w http.ResponseWriter, r *http.Request) {
	us, err := s.userStore()
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	u, err := us.GetUser(r.Context(), r.PathValue("id"))
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, u)
}

func (s *server) handleUpdateUser(w http.ResponseWriter, r *http.Request) {
	us, err := s.userStore()
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	var req model.UpdateUserRequest
	if err := decodeJSON(w, r, &req); err != nil {
		s.writeErr(w, r, err)
		return
	}
	name, email := normName(req.FullName), normEmail(req.Email)
	var problems []string
	for _, e := range []error{validFullName(name), validEmail(email)} {
		if e != nil {
			problems = append(problems, e.Error())
		}
	}
	if !req.Role.Valid() {
		problems = append(problems, `role: "superadmin" or "member"`)
	}
	if len(problems) > 0 {
		s.writeErr(w, r, &httpError{status: http.StatusBadRequest, msg: "invalid user", details: problems})
		return
	}
	id := r.PathValue("id")
	u, err := us.UpdateUser(r.Context(), model.User{ID: id, FullName: name, Email: email, Role: req.Role})
	switch {
	case errors.Is(err, store.ErrConflict):
		s.writeErr(w, r, errEmailTaken)
		return
	case errors.Is(err, store.ErrLastSuperadmin):
		s.writeErr(w, r, errLastSuperadmin)
		return
	case err != nil:
		s.writeErr(w, r, err)
		return
	}
	if s.tokens != nil {
		s.tokens.forgetOwner(id) // the owner's role caps its tokens
	}
	s.audit(r, model.AuditUserUpdated, u.Email, fmt.Sprintf("name %q, role %s", u.FullName, u.Role))
	writeJSON(w, http.StatusOK, u)
}

func (s *server) handleSetUserPassword(w http.ResponseWriter, r *http.Request) {
	us, err := s.userStore()
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	var req model.SetPasswordRequest
	if err := decodeJSON(w, r, &req); err != nil {
		s.writeErr(w, r, err)
		return
	}
	if e := validPassword("password", req.Password); e != nil {
		s.writeErr(w, r, &httpError{status: http.StatusBadRequest, msg: "invalid password", details: []string{e.Error()}})
		return
	}
	u, err := us.GetUser(r.Context(), r.PathValue("id"))
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	hash, err := hashSecret(req.Password)
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	keep := ""
	if me, _ := model.IdentityFrom(r.Context()); me.Kind == "user" && me.User != nil && me.User.ID == u.ID {
		keep = me.SessionHash()
	}
	if err := us.SetUserPassword(r.Context(), u.ID, hash, keep); err != nil {
		s.writeErr(w, r, err)
		return
	}
	s.limiter.reset("login:" + u.Email)
	s.limiter.reset("forgot:" + u.Email)
	s.audit(r, model.AuditUserPasswordReset, u.Email, "password reset by a superadmin; the user's sessions ended")
	w.WriteHeader(http.StatusNoContent)
}

func (s *server) handleSetUserSecurity(w http.ResponseWriter, r *http.Request) {
	us, err := s.userStore()
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	var req model.SetSecurityRequest
	if err := decodeJSON(w, r, &req); err != nil {
		s.writeErr(w, r, err)
		return
	}
	question, answer := normName(req.Question), normAnswer(req.Answer)
	if p := validSecurity("question", "answer", question, answer); len(p) > 0 {
		s.writeErr(w, r, &httpError{status: http.StatusBadRequest, msg: "invalid security question", details: p})
		return
	}
	ans, err := hashSecret(answer)
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	id := r.PathValue("id")
	target := id
	if u, err := us.GetUser(r.Context(), id); err == nil {
		target = u.Email
	}
	if err := us.SetUserSecurity(r.Context(), id, question, ans); err != nil {
		s.writeErr(w, r, err)
		return
	}
	s.audit(r, model.AuditUserSecurityReset, target, "security question changed by a superadmin")
	w.WriteHeader(http.StatusNoContent)
}

func (s *server) handleDeleteUser(w http.ResponseWriter, r *http.Request) {
	us, err := s.userStore()
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	id := r.PathValue("id")
	target := id
	if u, gerr := us.GetUser(r.Context(), id); gerr == nil {
		target = u.Email
	}
	err = us.DeleteUser(r.Context(), id)
	if errors.Is(err, store.ErrLastSuperadmin) {
		s.writeErr(w, r, errLastSuperadmin)
		return
	}
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	if s.tokens != nil {
		s.tokens.forgetOwner(id)
	}
	s.audit(r, model.AuditUserDeleted, target, "account, sessions and API tokens deleted")
	w.WriteHeader(http.StatusNoContent)
}
