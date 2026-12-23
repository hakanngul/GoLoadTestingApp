package api

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/authprofile"
	"github.com/hakanngul/GoLoadTestingApp/internal/environ"
	"github.com/hakanngul/GoLoadTestingApp/internal/model"
	"github.com/hakanngul/GoLoadTestingApp/internal/store"
)

// AuthProfileService is the server's login cache for auth profiles
// (implemented by *authprofile.Provider).
type AuthProfileService interface {
	// Status is the cache state in one environment ("" = the base one).
	Status(id, env string) model.AuthProfileStatus
	// EnvStatuses is the state of every non-base environment with an entry.
	EnvStatuses(id string) map[string]model.AuthProfileStatus
	// Forget drops the login of one environment ("" = the base one).
	Forget(id, env string)
	// ForgetAll drops the logins of every environment.
	ForgetAll(id string)
	Drop(id string)
	TryLogin(ctx context.Context, p model.AuthProfile, env authprofile.Target) (string, error)
}

var _ AuthProfileService = (*authprofile.Provider)(nil)

var errNoAuthProfiles = &httpError{status: http.StatusServiceUnavailable, msg: "auth profiles are not available on this server"}

// tryLoginTimeout bounds the "Try login" request.
const tryLoginTimeout = 2 * time.Minute

// isAuthProfileWrite reports whether pattern changes auth profiles or
// their cache (admin scope; reading masked profiles needs read scope, so
// test authors can pick one).
func isAuthProfileWrite(method, path string) bool {
	return (path == "/api/auth-profiles" || strings.HasPrefix(path, "/api/auth-profiles/")) &&
		method != http.MethodGet && method != http.MethodHead
}

func (s *server) authProfileStore(w http.ResponseWriter, r *http.Request) (store.AuthProfileStore, bool) {
	ps, ok := s.store.(store.AuthProfileStore)
	if !ok || s.authProfiles == nil {
		s.writeErr(w, r, errNoAuthProfiles)
		return nil, false
	}
	return ps, true
}

// maskProfile returns the API view of p: secrets (of the base environment
// and of every variant) replaced by model.MaskedSecret (empty secrets stay
// empty) and the cache status of the base environment and of the others.
func (s *server) maskProfile(p model.AuthProfile) model.AuthProfileView {
	m := p
	m.Accounts, m.SecretVars = maskCredentials(p.Accounts, p.SecretVars)
	if len(p.Environments) > 0 {
		m.Environments = make(map[string]model.AuthProfileEnv, len(p.Environments))
		for name, v := range p.Environments {
			mv := model.AuthProfileEnv{URL: v.URL}
			mv.Accounts, mv.SecretVars = maskCredentials(v.Accounts, v.SecretVars)
			m.Environments[name] = mv
		}
	}
	envStatus := s.authProfiles.EnvStatuses(p.ID)
	if envStatus == nil {
		envStatus = map[string]model.AuthProfileStatus{}
	}
	for name := range p.Environments {
		if _, ok := envStatus[name]; !ok {
			envStatus[name] = model.AuthProfileStatus{}
		}
	}
	return model.AuthProfileView{AuthProfile: m, Status: s.authProfiles.Status(p.ID, ""), EnvStatus: envStatus}
}

func maskCredentials(accounts []model.AuthAccount, vars map[string]string) ([]model.AuthAccount, map[string]string) {
	outA := make([]model.AuthAccount, len(accounts))
	for i, a := range accounts {
		outA[i] = model.AuthAccount{Username: a.Username}
		if a.Password != "" {
			outA[i].Password = model.MaskedSecret
		}
	}
	outV := make(map[string]string, len(vars))
	for k, v := range vars {
		if v != "" {
			v = model.MaskedSecret
		}
		outV[k] = v
	}
	return outA, outV
}

// keepSecrets replaces MaskedSecret values in req with the stored ones
// (accounts are matched by username, variables by name; a variant keeps
// the values of the same environment only). It returns whether any secret
// was set to a new value, and a problem for every mask that has no stored
// value to keep (a renamed account or variable, a new variant).
func keepSecrets(req *model.AuthProfile, cur model.AuthProfile) (changed bool, problems []string) {
	changed, problems = keepCredentials("", req.Accounts, req.SecretVars, cur.Accounts, cur.SecretVars)
	for _, name := range slices.Sorted(maps.Keys(req.Environments)) {
		v := req.Environments[name]
		c, p := keepCredentials("environments."+name+".", v.Accounts, v.SecretVars, cur.Environments[name].Accounts, cur.Environments[name].SecretVars)
		changed = changed || c
		problems = append(problems, p...)
	}
	return changed, problems
}

// keepCredentials is keepSecrets for one environment; prefix is "" or
// "environments.<name>." in the problem paths. It edits accounts and vars
// in place.
func keepCredentials(prefix string, accounts []model.AuthAccount, vars map[string]string, curAccounts []model.AuthAccount, curVars map[string]string) (changed bool, problems []string) {
	old := map[string]string{}
	for _, a := range curAccounts {
		old[a.Username] = a.Password
	}
	for i, a := range accounts {
		prev, had := old[a.Username]
		switch {
		case a.Password == model.MaskedSecret && !had:
			problems = append(problems, fmt.Sprintf("%saccounts[%d].password: no stored password for %q; enter the password", prefix, i, a.Username))
		case a.Password == model.MaskedSecret:
			accounts[i].Password = prev
		case a.Password != prev:
			changed = true
		}
	}
	for k, v := range vars {
		prev, had := curVars[k]
		switch {
		case v == model.MaskedSecret && !had:
			problems = append(problems, fmt.Sprintf("%ssecret_vars.%s: no stored value; enter the value", prefix, k))
		case v == model.MaskedSecret:
			vars[k] = prev
		case v != prev:
			changed = true
		}
	}
	return changed, problems
}

// newProfileMasks reports every mask in a profile that is created (nothing
// stored to keep).
func newProfileMasks(req model.AuthProfile) []string {
	var out []string
	check := func(prefix string, accounts []model.AuthAccount, vars map[string]string) {
		for _, a := range accounts {
			if a.Password == model.MaskedSecret {
				out = append(out, prefix+"accounts: a new profile needs real passwords, not "+model.MaskedSecret)
				break
			}
		}
		for _, k := range slices.Sorted(maps.Keys(vars)) {
			if vars[k] == model.MaskedSecret {
				out = append(out, prefix+"secret_vars."+k+": a new profile needs the real value, not "+model.MaskedSecret)
			}
		}
	}
	check("", req.Accounts, req.SecretVars)
	for _, name := range slices.Sorted(maps.Keys(req.Environments)) {
		v := req.Environments[name]
		check("environments."+name+".", v.Accounts, v.SecretVars)
	}
	return out
}

// normalizeProfile trims names and fills nil collections.
func normalizeProfile(p *model.AuthProfile) {
	p.Name = strings.TrimSpace(p.Name)
	p.Description = strings.TrimSpace(p.Description)
	p.Login.URL = strings.TrimSpace(p.Login.URL)
	p.Login.Method = strings.ToUpper(strings.TrimSpace(p.Login.Method))
	if p.Login.Method == "" {
		p.Login.Method = http.MethodPost
	}
	for i := range p.Accounts {
		p.Accounts[i].Username = strings.TrimSpace(p.Accounts[i].Username)
	}
	if p.SecretVars == nil {
		p.SecretVars = map[string]string{}
	}
	if p.Login.Headers == nil {
		p.Login.Headers = map[string]string{}
	}
	if len(p.Environments) == 0 {
		p.Environments = nil
		return
	}
	for name, v := range p.Environments {
		v.URL = strings.TrimSpace(v.URL)
		if v.Accounts == nil {
			v.Accounts = []model.AuthAccount{}
		}
		for i := range v.Accounts {
			v.Accounts[i].Username = strings.TrimSpace(v.Accounts[i].Username)
		}
		if v.SecretVars == nil {
			v.SecretVars = map[string]string{}
		}
		p.Environments[name] = v
	}
}

// environmentConfig loads the environments setting.
func (s *server) environmentConfig(ctx context.Context) (model.EnvironmentConfig, error) {
	ss, err := s.settingsStore()
	if err != nil {
		return model.EnvironmentConfig{}, err
	}
	return environ.Load(ctx, ss)
}

// validateProfile validates a profile definition, including its variants
// against the environments setting. It returns the problems of a 400 (nil
// when valid) or an error when the setting cannot be read.
func (s *server) validateProfile(ctx context.Context, p model.AuthProfile) ([]string, error) {
	var details []string
	if err := authprofile.Validate(p); err != nil {
		details = validationDetails(err)
	}
	if len(p.Environments) == 0 {
		return details, nil
	}
	cfg, err := s.environmentConfig(ctx)
	if err != nil {
		return nil, err
	}
	for _, name := range slices.Sorted(maps.Keys(p.Environments)) {
		if !authprofile.EnvNameRE.MatchString(name) {
			continue // reported by Validate
		}
		env, ok := cfg.Find(name)
		switch {
		case !ok:
			details = append(details, fmt.Sprintf("environments.%s: there is no environment %q (Settings › Environments)", name, name))
		case env.Base:
			details = append(details, fmt.Sprintf("environments.%s: %q is the base environment; its login belongs in the top-level fields", name, name))
		}
	}
	return details, nil
}

// profileTarget returns the login target of the environment a request
// names ("" = the base environment) and the cache key of it. An unknown
// name is a 400. Without a readable environments setting the empty name
// gives the zero Target.
func (s *server) profileTarget(ctx context.Context, name string) (authprofile.Target, string, error) {
	cfg, err := s.environmentConfig(ctx)
	if err != nil {
		if name == "" {
			return authprofile.Target{}, "", nil
		}
		return authprofile.Target{}, "", err
	}
	env, err := environ.Resolve(cfg, cmp.Or(name, mustBaseName(cfg)))
	var ee *environ.Error
	if errors.As(err, &ee) {
		return authprofile.Target{}, "", &httpError{status: http.StatusBadRequest, msg: ee.Error()}
	}
	if err != nil {
		return authprofile.Target{}, "", err
	}
	key := env.Name
	if env.Base {
		key = ""
	}
	return authprofile.TargetFor(cfg, env, false), key, nil
}

func mustBaseName(cfg model.EnvironmentConfig) string {
	b, _ := cfg.Base()
	return b.Name
}

func validationDetails(err error) []string {
	var out []string
	for _, line := range strings.Split(err.Error(), "\n") {
		if line = strings.TrimSpace(line); line != "" {
			out = append(out, line)
		}
	}
	return out
}

func (s *server) handleListAuthProfiles(w http.ResponseWriter, r *http.Request) {
	ps, ok := s.authProfileStore(w, r)
	if !ok {
		return
	}
	list, err := ps.ListAuthProfiles(r.Context())
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	out := make([]model.AuthProfileView, 0, len(list))
	for _, p := range list {
		out = append(out, s.maskProfile(p))
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *server) handleGetAuthProfile(w http.ResponseWriter, r *http.Request) {
	ps, ok := s.authProfileStore(w, r)
	if !ok {
		return
	}
	p, err := ps.GetAuthProfile(r.Context(), r.PathValue("id"))
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, s.maskProfile(p))
}

func (s *server) handleCreateAuthProfile(w http.ResponseWriter, r *http.Request) {
	ps, ok := s.authProfileStore(w, r)
	if !ok {
		return
	}
	var req model.AuthProfile
	if err := decodeJSON(w, r, &req); err != nil {
		s.writeErr(w, r, err)
		return
	}
	normalizeProfile(&req)
	if masks := newProfileMasks(req); len(masks) > 0 {
		writeError(w, http.StatusBadRequest, "invalid auth profile", masks...)
		return
	}
	details, err := s.validateProfile(r.Context(), req)
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	if len(details) > 0 {
		writeError(w, http.StatusBadRequest, "invalid auth profile", details...)
		return
	}
	req.ID = ""
	created, err := ps.CreateAuthProfile(r.Context(), req)
	if errors.Is(err, store.ErrConflict) {
		writeError(w, http.StatusConflict, fmt.Sprintf("an auth profile named %q already exists", req.Name))
		return
	}
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	s.audit(r, model.AuditAuthProfileCreated, created.Name, profileAuditDetail(created))
	writeJSON(w, http.StatusCreated, s.maskProfile(created))
}

func (s *server) handleUpdateAuthProfile(w http.ResponseWriter, r *http.Request) {
	ps, ok := s.authProfileStore(w, r)
	if !ok {
		return
	}
	var req model.AuthProfile
	if err := decodeJSON(w, r, &req); err != nil {
		s.writeErr(w, r, err)
		return
	}
	cur, err := ps.GetAuthProfile(r.Context(), r.PathValue("id"))
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	normalizeProfile(&req)
	changed, problems := keepSecrets(&req, cur)
	if len(problems) > 0 {
		writeError(w, http.StatusBadRequest, "invalid auth profile", problems...)
		return
	}
	details, err := s.validateProfile(r.Context(), req)
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	if len(details) > 0 {
		writeError(w, http.StatusBadRequest, "invalid auth profile", details...)
		return
	}
	req.ID, req.CreatedAt = cur.ID, cur.CreatedAt
	updated, err := ps.UpdateAuthProfile(r.Context(), req)
	if errors.Is(err, store.ErrConflict) {
		writeError(w, http.StatusConflict, fmt.Sprintf("an auth profile named %q already exists", req.Name))
		return
	}
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	s.authProfiles.Drop(updated.ID) // the next run logs in with the new definition
	detail := profileAuditDetail(updated)
	if changed {
		detail += ", secrets changed"
	}
	s.audit(r, model.AuditAuthProfileUpdated, updated.Name, detail)
	writeJSON(w, http.StatusOK, s.maskProfile(updated))
}

func (s *server) handleDeleteAuthProfile(w http.ResponseWriter, r *http.Request) {
	ps, ok := s.authProfileStore(w, r)
	if !ok {
		return
	}
	id := r.PathValue("id")
	target := id
	if p, err := ps.GetAuthProfile(r.Context(), id); err == nil {
		target = p.Name
	}
	if err := ps.DeleteAuthProfile(r.Context(), id); err != nil {
		s.writeErr(w, r, err)
		return
	}
	s.authProfiles.Drop(id)
	s.audit(r, model.AuditAuthProfileDeleted, target, "")
	w.WriteHeader(http.StatusNoContent)
}

// handleTryAuthProfile logs in now with the stored profile ("Try login")
// and reports the account used or the error. The fresh login replaces the
// cached one. ?environment=<name> picks the environment (empty: the base
// one; a disabled environment can be tried).
func (s *server) handleTryAuthProfile(w http.ResponseWriter, r *http.Request) {
	ps, ok := s.authProfileStore(w, r)
	if !ok {
		return
	}
	p, err := ps.GetAuthProfile(r.Context(), r.PathValue("id"))
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	envName := strings.TrimSpace(r.URL.Query().Get("environment"))
	target, key, err := s.profileTarget(r.Context(), envName)
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), tryLoginTimeout)
	defer cancel()
	account, lerr := s.authProfiles.TryLogin(ctx, p, target)
	out := model.AuthProfileTryResult{OK: lerr == nil, Environment: envName, Account: account, Status: s.authProfiles.Status(p.ID, key)}
	detail := "logged in as " + account
	if lerr != nil {
		out.Error = lerr.Error()
		detail = "failed: " + truncateDetail(out.Error)
	}
	if envName != "" {
		detail += ", environment " + envName
	}
	s.audit(r, model.AuditAuthProfileTested, p.Name, detail)
	writeJSON(w, http.StatusOK, out)
}

// handleForgetAuthProfile drops the cached login ("Forget token").
// ?environment=<name> limits it to one environment; without it every
// environment's login is dropped.
func (s *server) handleForgetAuthProfile(w http.ResponseWriter, r *http.Request) {
	ps, ok := s.authProfileStore(w, r)
	if !ok {
		return
	}
	p, err := ps.GetAuthProfile(r.Context(), r.PathValue("id"))
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	if envName := strings.TrimSpace(r.URL.Query().Get("environment")); envName != "" {
		_, key, err := s.profileTarget(r.Context(), envName)
		if err != nil {
			s.writeErr(w, r, err)
			return
		}
		s.authProfiles.Forget(p.ID, key)
	} else {
		s.authProfiles.ForgetAll(p.ID)
	}
	writeJSON(w, http.StatusOK, s.maskProfile(p))
}

func profileAuditDetail(p model.AuthProfile) string {
	users := make([]string, 0, len(p.Accounts))
	for _, a := range p.Accounts {
		users = append(users, a.Username)
	}
	vars := make([]string, 0, len(p.SecretVars))
	for k := range maps.Keys(p.SecretVars) {
		vars = append(vars, k)
	}
	d := fmt.Sprintf("login %s %s, accounts %s, secret vars %d", p.Login.Method, p.Login.URL, strings.Join(users, ", "), len(vars))
	if len(p.Environments) > 0 {
		d += ", envs " + strings.Join(slices.Sorted(maps.Keys(p.Environments)), ",")
	}
	return d
}

func truncateDetail(s string) string {
	if len(s) > 300 {
		return s[:300] + "…"
	}
	return s
}
