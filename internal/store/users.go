package store

import (
	"context"
	"errors"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
)

// ErrLastSuperadmin is returned when a change would leave no superadmin.
var ErrLastSuperadmin = errors.New("store: the last superadmin cannot be removed or demoted")

// UserSecrets are the credential hashes of a user. They are written by
// CreateUser / SetUserPassword / SetUserSecurity and read only by
// UserByEmail (for sign-in and password recovery).
type UserSecrets struct {
	PasswordHash string
	AnswerHash   string // "" = no security question
}

// UserStore keeps user accounts and their sign-in sessions. Every Store in
// this package implements it. Emails are stored as given; callers pass
// them lower-cased. Session secrets are stored only as their hash.
type UserStore interface {
	// CountUsers returns the number of accounts.
	CountUsers(ctx context.Context) (int, error)
	// CreateUser stores u (FullName, Email, Role, SecurityQuestion) with a
	// fresh ID and timestamps. Duplicate email: ErrConflict.
	CreateUser(ctx context.Context, u model.User, sec UserSecrets) (model.User, error)
	// GetUser returns one user or ErrNotFound.
	GetUser(ctx context.Context, id string) (model.User, error)
	// UserByEmail returns the user with this email and its secrets, or
	// ErrNotFound.
	UserByEmail(ctx context.Context, email string) (model.User, UserSecrets, error)
	// ListUsers returns every user, oldest first.
	ListUsers(ctx context.Context) ([]model.User, error)
	// UpdateUser sets FullName, Email and Role. Unknown: ErrNotFound;
	// duplicate email: ErrConflict; demoting the last superadmin:
	// ErrLastSuperadmin.
	UpdateUser(ctx context.Context, u model.User) (model.User, error)
	// SetUserPassword replaces the password hash and deletes the user's
	// sessions except keepSession (a session hash, "" = delete all).
	SetUserPassword(ctx context.Context, id, hash, keepSession string) error
	// SetUserSecurity replaces the security question and answer hash.
	SetUserSecurity(ctx context.Context, id, question, answerHash string) error
	// DeleteUser deletes a user with its sessions and API tokens.
	// Deleting the last superadmin: ErrLastSuperadmin.
	DeleteUser(ctx context.Context, id string) error

	// CreateSession stores a session (by secret hash) for userID valid
	// until expires, deleting expired sessions on the way. Unknown user:
	// ErrNotFound.
	CreateSession(ctx context.Context, userID, hash string, expires time.Time) error
	// SessionUser returns the user of the live (not expired at now)
	// session with this hash, or ErrNotFound.
	SessionUser(ctx context.Context, hash string, now time.Time) (model.User, error)
	// DeleteSession deletes one session; unknown is not an error.
	DeleteSession(ctx context.Context, hash string) error
}

var (
	_ UserStore = (*Memory)(nil)
	_ UserStore = (*SQLite)(nil)
)
