package model

import "time"

// Setting keys. Every key the API accepts is listed here; the store itself
// keeps arbitrary keys.
const (
	// SettingPalette is the instance-wide colour palette (see Palettes).
	SettingPalette = "appearance.palette"
	// SettingRetention is how long finished runs are kept ("90d", "" =
	// forever).
	SettingRetention = "general.retention"
	// SettingPublicURL is the base URL of links in notifications.
	SettingPublicURL = "general.public_url"
	// SettingAllowlist is the comma-separated target allowlist.
	SettingAllowlist = "security.allowlist"
)

// Sources of an effective setting (Settings.Sources).
const (
	SourceUI      = "ui"      // stored by a superadmin in Settings
	SourceStartup = "startup" // the flag / environment variable the server started with
)

// DefaultPalette is used until a superadmin picks another one.
const DefaultPalette = "yellow"

// Palettes lists the accepted values of SettingPalette. The matching
// colours live in web/src/styles.css ([data-palette="..."]).
var Palettes = []string{"yellow", "blue", "teal", "purple", "graphite"}

// IsPalette reports whether p is a known palette id.
func IsPalette(p string) bool {
	for _, v := range Palettes {
		if v == p {
			return true
		}
	}
	return false
}

// Setting is one stored application setting.
type Setting struct {
	Key       string    `json:"key"`
	Value     string    `json:"value"`
	UpdatedAt time.Time `json:"updated_at"`
	UpdatedBy string    `json:"updated_by"`
}

// Settings is the body of GET/PUT /api/settings: every setting with its
// effective value (the default when nothing is stored) and the choices the
// UI may offer.
type Settings struct {
	Palette  string   `json:"palette"`
	Palettes []string `json:"palettes"`
	// Retention is "90d", "36h0m0s", ... or "" when runs are kept forever.
	Retention string `json:"retention"`
	// PublicURL is the base URL of links in notifications ("" = none).
	PublicURL string `json:"public_url"`
	// Allowlist lists the hosts, wildcards and CIDRs runs may target.
	Allowlist []string `json:"allowlist"`
	// Sources says where each effective value comes from: SourceUI or
	// SourceStartup, by "palette", "retention", "public_url", "allowlist".
	Sources map[string]string `json:"sources"`
	// RuntimeAvailable is false when this server cannot apply General
	// settings live (they are shown but cannot be changed).
	RuntimeAvailable bool `json:"runtime_available"`
	// UpdatedAt / UpdatedBy describe the last change (zero / "" if none).
	UpdatedAt *time.Time `json:"updated_at,omitempty"`
	UpdatedBy string     `json:"updated_by,omitempty"`
}

// UpdateSettingsRequest is the body of PUT /api/settings. A nil field is
// left unchanged.
type UpdateSettingsRequest struct {
	Palette   *string   `json:"palette,omitempty"`
	Retention *string   `json:"retention,omitempty"` // "90d", "" or "0" = keep forever; min 1h
	PublicURL *string   `json:"public_url,omitempty"`
	Allowlist *[]string `json:"allowlist,omitempty"` // never empty
	// ConfirmAllowAll must be true to save an allowlist that contains "*"
	// (load to any host).
	ConfirmAllowAll bool `json:"confirm_allow_all,omitempty"`
}

// RetentionPreview is the body of GET /api/settings/retention-preview: what
// a retention would delete right now.
type RetentionPreview struct {
	Retention string `json:"retention"`
	// Count is the number of finished runs that would be deleted.
	Count int `json:"count"`
	// Oldest lists up to 10 of them, oldest first.
	Oldest []RetentionPreviewRun `json:"oldest"`
}

// RetentionPreviewRun is one run a retention would delete.
type RetentionPreviewRun struct {
	ID        string    `json:"id"`
	TestName  string    `json:"test_name"`
	Status    RunStatus `json:"status"`
	StartedAt time.Time `json:"started_at"`
}

// Appearance is the body of GET /api/appearance, readable by every
// signed-in caller so the UI can apply the instance palette.
type Appearance struct {
	Palette string `json:"palette"`
}
