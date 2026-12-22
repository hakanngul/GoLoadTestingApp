package environ

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
	"github.com/hakanngul/GoLoadTestingApp/internal/store"
)

// Load returns the saved configuration, or Defaults (Stored false) when
// none is saved. A saved value that no longer validates is an error, so a
// broken configuration never silently falls back to the defaults.
func Load(ctx context.Context, ss store.SettingsStore) (model.EnvironmentConfig, error) {
	rows, err := ss.ListSettings(ctx)
	if err != nil {
		return model.EnvironmentConfig{}, err
	}
	for _, r := range rows {
		if r.Key != model.SettingEnvironments {
			continue
		}
		var cfg model.EnvironmentConfig
		if err := json.Unmarshal([]byte(r.Value), &cfg); err != nil {
			return model.EnvironmentConfig{}, fmt.Errorf("environments: stored configuration is not valid JSON: %w", err)
		}
		if d := Validate(&cfg); len(d) > 0 {
			return model.EnvironmentConfig{}, fmt.Errorf("environments: stored configuration is invalid: %v", d)
		}
		DropInertProfiles(&cfg)
		at := r.UpdatedAt
		cfg = Derive(cfg)
		cfg.UpdatedAt, cfg.UpdatedBy, cfg.Stored = &at, r.UpdatedBy, true
		return cfg, nil
	}
	return Defaults(), nil
}

// Save validates cfg and stores it. It returns the validation details
// (nothing stored) or a store error.
func Save(ctx context.Context, ss store.SettingsStore, by string, cfg model.EnvironmentConfig) ([]string, error) {
	if d := Validate(&cfg); len(d) > 0 {
		return d, nil
	}
	cfg.UpdatedAt, cfg.UpdatedBy, cfg.Stored = nil, "", false
	for i := range cfg.Environments { // derived on read, not stored
		cfg.Environments[i].Hosts, cfg.Environments[i].Profiles = nil, nil
	}
	b, err := json.Marshal(cfg)
	if err != nil {
		return nil, err
	}
	return nil, ss.SetSettings(ctx, by, map[string]string{model.SettingEnvironments: string(b)})
}

// Resolve returns the environment a run asks for: name, or cfg.Default
// when name is empty.
func Resolve(cfg model.EnvironmentConfig, name string) (model.Environment, error) {
	if name == "" {
		name = cfg.Default
	}
	env, ok := cfg.Find(name)
	if !ok {
		return model.Environment{}, &Error{Env: name, Details: []string{"unknown environment"}}
	}
	return env, nil // cfg comes from Load: Hosts and Profiles are derived
}
