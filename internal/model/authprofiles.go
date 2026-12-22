package model

import "time"

// AuthProfile is a reusable, centrally managed login (docs/auth-profiles.md).
//
// A scenario refers to it by name (auth: {profile: <name>}). The master
// logs in once with the first account that works, caches the result
// (extracted variables and cookies) and shares it with every test, suite
// and worker that uses the profile. Accounts[].Password and SecretVars
// values are secrets: the store keeps them encrypted when a secret key is
// configured and the API never returns them (MaskedSecret).
type AuthProfile struct {
	ID          string           `json:"id"`
	Name        string           `json:"name"`
	Description string           `json:"description"`
	Login       AuthProfileLogin `json:"login"`
	// Accounts are tried in order; the next one is used when a login
	// fails permanently (see AuthFailurePolicy). At least one.
	Accounts []AuthAccount `json:"accounts"`
	// SecretVars are extra secret values (e.g. a gateway Basic header)
	// available as {{name}} in the login request and in every step of a
	// scenario using the profile.
	SecretVars map[string]string `json:"secret_vars"`
	Failure    AuthFailurePolicy `json:"failure"`
	// TTLSeconds is how long a login is reused; 0 means until a step
	// answers 401.
	TTLSeconds int `json:"ttl_seconds"`
	// Environments holds the parts that differ in environments other than
	// the base one (environment name -> login URL, accounts and secret
	// values). Login.URL, Accounts and SecretVars above belong to the base
	// environment. A secret of one environment is never sent to another.
	Environments map[string]AuthProfileEnv `json:"environments,omitempty"`
	CreatedAt    time.Time                 `json:"created_at"`
	UpdatedAt    time.Time                 `json:"updated_at"`
}

// AuthProfileEnv is the variant of a profile for one non-base environment.
type AuthProfileEnv struct {
	// URL is the login URL of the environment; empty means Login.URL
	// (mapped to the environment's addresses, see package authprofile).
	URL string `json:"url,omitempty"`
	// Accounts are tried in order, like AuthProfile.Accounts. At least one.
	Accounts []AuthAccount `json:"accounts"`
	// SecretVars are the environment's own secret values; nothing is
	// inherited from the base environment.
	SecretVars map[string]string `json:"secret_vars"`
}

// AuthProfileLogin is the login request. Header values and the body may
// use {{username}}, {{password}} (the current account) and SecretVars.
type AuthProfileLogin struct {
	Method  string            `json:"method"` // default POST
	URL     string            `json:"url"`    // absolute http(s) URL
	Headers map[string]string `json:"headers"`
	Body    string            `json:"body"`
	// Extract lists the variables taken from the response (at least one,
	// unless the login only sets a session cookie). From is json, header
	// or regex, as in scenario steps.
	Extract []AuthExtract `json:"extract"`
	// ExpectStatus is the status of a successful login; 0 means any
	// status below 400.
	ExpectStatus int `json:"expect_status"`
}

// AuthExtract takes one variable from the login response.
type AuthExtract struct {
	Var  string `json:"var"`
	From string `json:"from"` // json, header or regex
	Expr string `json:"expr"`
}

// AuthAccount is one set of credentials.
type AuthAccount struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

// AuthFailurePolicy decides what a failed login means.
//
// A failure is permanent when the response status is in PermanentStatus
// or the body contains one of PermanentBody (rate limit, captcha, locked
// account): that account is not tried again and the next one is used.
// Any other failure (timeout, 5xx, failed extract) is transient and is
// retried up to Retries times with 1s, 2s, 4s ... between attempts.
type AuthFailurePolicy struct {
	PermanentStatus []int    `json:"permanent_status"`
	PermanentBody   []string `json:"permanent_body"`
	// Retries per account for transient failures (default 2, max 10).
	Retries int `json:"retries"`
	// BetweenAccountsMs is the pause before trying the next account
	// (default 1000).
	BetweenAccountsMs int `json:"between_accounts_ms"`
	// SkipSeconds is how long an account is skipped after a permanent
	// failure (0 = the default, 15 minutes; at most 24 hours). A short
	// value suits a rate limit that lifts after a few minutes.
	SkipSeconds int `json:"skip_seconds,omitempty"`
}

// AuthProfileStatus is the master's cache state of a profile.
type AuthProfileStatus struct {
	// Cached reports whether a login result is cached and still valid.
	Cached     bool       `json:"cached"`
	Account    string     `json:"account,omitempty"` // username of the cached login
	ObtainedAt *time.Time `json:"obtained_at,omitempty"`
	ExpiresAt  *time.Time `json:"expires_at,omitempty"`
	// Logins counts login requests sent since the server started.
	Logins      int64      `json:"logins"`
	LastError   string     `json:"last_error,omitempty"`
	LastErrorAt *time.Time `json:"last_error_at,omitempty"`
}

// AuthProfileView is what the API returns: the profile with every secret
// replaced by MaskedSecret, plus its cache status. Status is the base
// environment's; EnvStatus has the other environments that have a variant
// or a cache state.
type AuthProfileView struct {
	AuthProfile
	Status    AuthProfileStatus            `json:"status"`
	EnvStatus map[string]AuthProfileStatus `json:"env_status"`
}

// MaskedSecret replaces secret values in API responses. Sent back
// unchanged in an update it means "keep the stored value".
const MaskedSecret = "***"

// AuthProfileTryResult is the answer of POST /api/auth-profiles/{id}/test.
type AuthProfileTryResult struct {
	OK bool `json:"ok"`
	// Environment is the environment that was tried (empty: the base one).
	Environment string            `json:"environment,omitempty"`
	Account     string            `json:"account,omitempty"`
	Error       string            `json:"error,omitempty"`
	Status      AuthProfileStatus `json:"status"`
}
