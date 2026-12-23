package model

import "time"

// SettingEnvironments is the settings key holding the EnvironmentConfig as
// JSON (see docs/environments-plan.md).
const SettingEnvironments = "environments"

// Audit action of a change to the environment configuration.
const AuditEnvironmentsChanged = "environments.changed"

// EnvironmentConfigVersion is the current layout: variables (keys) as rows,
// environments as columns. Version 0/1 stored per-environment from→to
// mappings; they are upgraded when read.
const EnvironmentConfigVersion = 2

// Environment variable types.
const (
	// EnvVarURL is an address (scheme://host[:port]). Tests may use it as
	// {{env.KEY}}, and the base environment's value written in a test is
	// replaced by the chosen environment's value (so tests that hard-code
	// the stage address run in dev too).
	EnvVarURL = "url"
	// EnvVarProfile is an auth profile name. auth.profile set to the base
	// environment's value is renamed to the chosen environment's value; it
	// can also be written as {{env.KEY}}.
	EnvVarProfile = "profile"
	// EnvVarText is any other value (an id, a language, a feature flag),
	// used only as {{env.KEY}}.
	EnvVarText = "text"
)

// EnvVar is a row of the environment table: a key with one value per
// environment (Environment.Values). Values are not secret: passwords and
// tokens belong in auth profiles.
type EnvVar struct {
	// Key is used in tests as {{env.KEY}}: letters, digits, '_' and '-'.
	Key         string `json:"key"`
	Type        string `json:"type"` // url | profile | text
	Description string `json:"description,omitempty"`
}

// Environment is a column of the environment table. Tests are written for
// the base environment; a run in another one gets that environment's
// values.
type Environment struct {
	// Name is the key used by runs and the API: lower case letters,
	// digits and '-', e.g. "stage", "dev", "finance".
	Name string `json:"name"`
	// Label is the display name; Name when empty.
	Label       string `json:"label,omitempty"`
	Description string `json:"description,omitempty"`
	// Enabled environments can be chosen for a run.
	Enabled bool `json:"enabled"`
	// Base marks the environment the tests are written for. Exactly one
	// environment is the base.
	Base bool `json:"base,omitempty"`
	// Values holds this environment's value of each variable (by key). A
	// missing or empty value means "not available here": a test that needs
	// it does not start in this environment.
	Values map[string]string `json:"values"`

	// Hosts and Profiles are derived by the server on read (the base
	// environment's value → this environment's value, per url / profile
	// variable) and ignored on write. Version 0/1 configurations stored
	// them as the source; they are upgraded to Values.
	Hosts    []HostMapping    `json:"hosts"`
	Profiles []ProfileMapping `json:"profiles"`
}

// DisplayName is Label, or Name without one.
func (e Environment) DisplayName() string {
	if e.Label != "" {
		return e.Label
	}
	return e.Name
}

// HostMapping replaces an origin (scheme://host[:port]) of the base
// environment with this environment's; paths are kept.
type HostMapping struct {
	From string `json:"from"`
	To   string `json:"to"`
}

// ProfileMapping replaces an auth profile name.
type ProfileMapping struct {
	From string `json:"from"`
	To   string `json:"to"`
}

// EnvironmentConfig is the body of GET and PUT /api/environments.
type EnvironmentConfig struct {
	// Version is EnvironmentConfigVersion (send back what GET returned).
	Version int `json:"version"`
	// Default is the environment preselected in the UI and used by runs
	// that name none (schedules, CI, older clients).
	Default      string        `json:"default"`
	Variables    []EnvVar      `json:"variables"`
	Environments []Environment `json:"environments"`
	// Set by the server on GET; ignored on PUT.
	UpdatedAt *time.Time `json:"updated_at,omitempty"`
	UpdatedBy string     `json:"updated_by,omitempty"`
	// Stored is false while the built-in defaults are in use (nothing
	// saved yet).
	Stored bool `json:"stored"`
}

// Find returns the environment called name.
func (c EnvironmentConfig) Find(name string) (Environment, bool) {
	for _, e := range c.Environments {
		if e.Name == name {
			return e, true
		}
	}
	return Environment{}, false
}

// Base returns the base environment.
func (c EnvironmentConfig) Base() (Environment, bool) {
	for _, e := range c.Environments {
		if e.Base {
			return e, true
		}
	}
	return Environment{}, false
}

// Var returns the variable called key.
func (c EnvironmentConfig) Var(key string) (EnvVar, bool) {
	for _, v := range c.Variables {
		if v.Key == key {
			return v, true
		}
	}
	return EnvVar{}, false
}
