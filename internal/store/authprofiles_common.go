package store

import (
	"encoding/json"
	"fmt"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
	"github.com/hakanngul/GoLoadTestingApp/internal/secret"
)

// authProfileSecretsContext binds an encrypted auth_profiles.secrets value
// to its column.
const authProfileSecretsContext = "auth_profiles.secrets"

// authProfileSpec is the stored JSON of the non-secret parts of a profile
// (auth_profiles.spec). Account passwords are empty and SecretVars keep
// their names with empty values; the real values live in authProfileSecrets.
type authProfileSpec struct {
	Login      model.AuthProfileLogin  `json:"login"`
	Accounts   []model.AuthAccount     `json:"accounts"`
	SecretVars map[string]string       `json:"secret_vars"`
	Failure    model.AuthFailurePolicy `json:"failure"`
	TTLSeconds int                     `json:"ttl_seconds"`
	// Environments holds the per-environment variants, secrets stripped
	// the same way (see authProfileSecrets.Environments).
	Environments map[string]model.AuthProfileEnv `json:"environments,omitempty"`
}

// authProfileSecrets is the stored JSON of the secret parts of a profile
// (auth_profiles.secrets, sealed when a secret box is set). Passwords has
// one entry per account, in the same order.
type authProfileSecrets struct {
	Passwords []string          `json:"passwords"`
	Vars      map[string]string `json:"vars"`
	// Environments are the secrets of each per-environment variant.
	Environments map[string]authProfileEnvSecrets `json:"environments,omitempty"`
}

// authProfileEnvSecrets are the secrets of one variant, like
// authProfileSecrets.
type authProfileEnvSecrets struct {
	Passwords []string          `json:"passwords"`
	Vars      map[string]string `json:"vars"`
}

// normalizeAuthProfile returns a deep copy of p whose slices and maps are
// never nil.
func normalizeAuthProfile(p model.AuthProfile) model.AuthProfile {
	accounts := make([]model.AuthAccount, len(p.Accounts))
	copy(accounts, p.Accounts)
	p.Accounts = accounts

	vars := make(map[string]string, len(p.SecretVars))
	for k, v := range p.SecretVars {
		vars[k] = v
	}
	p.SecretVars = vars

	headers := make(map[string]string, len(p.Login.Headers))
	for k, v := range p.Login.Headers {
		headers[k] = v
	}
	p.Login.Headers = headers

	extract := make([]model.AuthExtract, len(p.Login.Extract))
	copy(extract, p.Login.Extract)
	p.Login.Extract = extract

	status := make([]int, len(p.Failure.PermanentStatus))
	copy(status, p.Failure.PermanentStatus)
	p.Failure.PermanentStatus = status

	body := make([]string, len(p.Failure.PermanentBody))
	copy(body, p.Failure.PermanentBody)
	p.Failure.PermanentBody = body

	if p.Environments != nil {
		envs := make(map[string]model.AuthProfileEnv, len(p.Environments))
		for name, e := range p.Environments {
			acc := make([]model.AuthAccount, len(e.Accounts))
			copy(acc, e.Accounts)
			ev := make(map[string]string, len(e.SecretVars))
			for k, v := range e.SecretVars {
				ev[k] = v
			}
			envs[name] = model.AuthProfileEnv{URL: e.URL, Accounts: acc, SecretVars: ev}
		}
		p.Environments = envs
	}
	return p
}

// splitAuthProfile separates the secrets of p from the rest. It returns
// the JSON for the spec column (no secret in it) and the plain JSON for
// the secrets column.
func splitAuthProfile(p model.AuthProfile) (spec, secrets string, err error) {
	p = normalizeAuthProfile(p)
	sec := authProfileSecrets{
		Passwords: make([]string, len(p.Accounts)),
		Vars:      p.SecretVars,
	}
	accounts := make([]model.AuthAccount, len(p.Accounts))
	for i, a := range p.Accounts {
		sec.Passwords[i] = a.Password
		a.Password = ""
		accounts[i] = a
	}
	names := make(map[string]string, len(p.SecretVars))
	for k := range p.SecretVars {
		names[k] = ""
	}
	var envSpecs map[string]model.AuthProfileEnv
	if len(p.Environments) > 0 {
		envSpecs = make(map[string]model.AuthProfileEnv, len(p.Environments))
		sec.Environments = make(map[string]authProfileEnvSecrets, len(p.Environments))
		for name, e := range p.Environments {
			es := authProfileEnvSecrets{Passwords: make([]string, len(e.Accounts)), Vars: e.SecretVars}
			acc := make([]model.AuthAccount, len(e.Accounts))
			for i, a := range e.Accounts {
				es.Passwords[i] = a.Password
				a.Password = ""
				acc[i] = a
			}
			vn := make(map[string]string, len(e.SecretVars))
			for k := range e.SecretVars {
				vn[k] = ""
			}
			envSpecs[name] = model.AuthProfileEnv{URL: e.URL, Accounts: acc, SecretVars: vn}
			sec.Environments[name] = es
		}
	}
	specJSON, err := json.Marshal(authProfileSpec{
		Login:        p.Login,
		Accounts:     accounts,
		SecretVars:   names,
		Failure:      p.Failure,
		TTLSeconds:   p.TTLSeconds,
		Environments: envSpecs,
	})
	if err != nil {
		return "", "", fmt.Errorf("store: encode auth profile: %w", err)
	}
	secJSON, err := json.Marshal(sec)
	if err != nil {
		return "", "", fmt.Errorf("store: encode auth profile secrets: %w", err)
	}
	return string(specJSON), string(secJSON), nil
}

// sealAuthSecrets encrypts the secrets JSON with b (plain text when b is
// nil).
func sealAuthSecrets(b *secret.Box, plain string) (string, error) {
	if b == nil {
		return plain, nil
	}
	return b.Seal(plain, authProfileSecretsContext)
}

// openAuthSecrets decrypts a stored secrets value; plain values pass
// through.
func openAuthSecrets(b *secret.Box, stored string) (string, error) {
	if !secret.IsEncrypted(stored) {
		return stored, nil
	}
	if b == nil {
		return "", secret.ErrNoKey
	}
	return b.Open(stored, authProfileSecretsContext)
}

// authProfileRow holds the columns of one auth_profiles row, timestamps
// already decoded.
type authProfileRow struct {
	id, name, description string
	spec, secrets         string // secrets as stored (possibly sealed)
	created, updated      time.Time
}

// profile merges the secrets back into the spec and returns the complete
// profile (slices and maps never nil).
func (r authProfileRow) profile(box *secret.Box) (model.AuthProfile, error) {
	var spec authProfileSpec
	if r.spec != "" {
		if err := json.Unmarshal([]byte(r.spec), &spec); err != nil {
			return model.AuthProfile{}, fmt.Errorf("store: decode auth profile %s: %w", r.id, err)
		}
	}
	plain, err := openAuthSecrets(box, r.secrets)
	if err != nil {
		return model.AuthProfile{}, err
	}
	var sec authProfileSecrets
	if plain != "" {
		if err := json.Unmarshal([]byte(plain), &sec); err != nil {
			return model.AuthProfile{}, fmt.Errorf("store: decode auth profile %s secrets: %w", r.id, err)
		}
	}
	if len(sec.Passwords) != len(spec.Accounts) {
		return model.AuthProfile{}, fmt.Errorf("store: auth profile %s: %d passwords for %d accounts",
			r.id, len(sec.Passwords), len(spec.Accounts))
	}
	for i := range spec.Accounts {
		spec.Accounts[i].Password = sec.Passwords[i]
	}
	for k := range spec.SecretVars {
		spec.SecretVars[k] = sec.Vars[k]
	}
	for name, e := range spec.Environments {
		es := sec.Environments[name]
		if len(es.Passwords) != len(e.Accounts) {
			return model.AuthProfile{}, fmt.Errorf("store: auth profile %s environment %s: %d passwords for %d accounts",
				r.id, name, len(es.Passwords), len(e.Accounts))
		}
		for i := range e.Accounts {
			e.Accounts[i].Password = es.Passwords[i]
		}
		if e.SecretVars == nil {
			e.SecretVars = map[string]string{}
		}
		for k := range e.SecretVars {
			e.SecretVars[k] = es.Vars[k]
		}
		spec.Environments[name] = e
	}
	return normalizeAuthProfile(model.AuthProfile{
		ID:           r.id,
		Name:         r.name,
		Description:  r.description,
		Login:        spec.Login,
		Accounts:     spec.Accounts,
		SecretVars:   spec.SecretVars,
		Failure:      spec.Failure,
		TTLSeconds:   spec.TTLSeconds,
		Environments: spec.Environments,
		CreatedAt:    r.created,
		UpdatedAt:    r.updated,
	}), nil
}
