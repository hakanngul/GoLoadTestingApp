package model

import "time"

// Audit actions recorded by the API (the "action" of an AuditEntry).
const (
	AuditSettingChanged      = "setting.changed"
	AuditNotificationCreated = "notification.created"
	AuditNotificationUpdated = "notification.updated"
	AuditNotificationDeleted = "notification.deleted"
	AuditUserCreated         = "user.created"    // by a superadmin
	AuditUserRegistered      = "user.registered" // self sign-up
	AuditUserUpdated         = "user.updated"
	AuditUserPasswordReset   = "user.password_reset"
	AuditUserSecurityReset   = "user.security_reset"
	AuditUserDeleted         = "user.deleted"
	AuditRunSent             = "run.sent" // a finished run sent to a notification channel by hand
	AuditTokenCreated        = "token.created"
	AuditTokenRevoked        = "token.revoked"
	AuditLoginSucceeded      = "auth.login_succeeded"
	AuditLoginFailed         = "auth.login_failed"
	AuditLoginLocked         = "auth.login_locked" // refused: the email is temporarily locked
	AuditDataCleanup         = "data.cleanup"      // a superadmin deleted data (or reset it) in Settings
	AuditDataExport          = "data.export"       // a superadmin downloaded an export of tests
	AuditDataImport          = "data.import"       // a superadmin imported an export (tests, profiles, ...)
	AuditAuthProfileCreated  = "auth_profile.created"
	AuditAuthProfileUpdated  = "auth_profile.updated"
	AuditAuthProfileDeleted  = "auth_profile.deleted"
	AuditAuthProfileTested   = "auth_profile.tested" // a login tried by hand (Settings, "Try login")
)

// AuditEntry is one security-relevant change made through the API. Detail
// is a short human-readable description; it never contains secrets (URLs
// of notification channels, passwords, tokens).
type AuditEntry struct {
	ID     string    `json:"id"`
	At     time.Time `json:"at"`
	Actor  string    `json:"actor"`  // email or token name; "unknown" without auth
	Action string    `json:"action"` // one of the Audit* constants
	Target string    `json:"target"` // what changed: a setting key, a name, an id
	Detail string    `json:"detail"`
}
