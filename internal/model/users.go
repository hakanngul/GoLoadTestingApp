package model

import "time"

// UserRole is the role of a user account.
type UserRole string

const (
	// RoleSuperadmin can do everything, including managing users and every
	// API token.
	RoleSuperadmin UserRole = "superadmin"
	// RoleMember can do everything except managing other users; it sees
	// and manages only its own API tokens.
	RoleMember UserRole = "member"
)

// Valid reports whether r is a known role.
func (r UserRole) Valid() bool { return r == RoleSuperadmin || r == RoleMember }

// Scope is the API scope a signed-in user of this role gets.
func (r UserRole) Scope() TokenScope {
	switch r {
	case RoleSuperadmin:
		return ScopeAdmin
	case RoleMember:
		return ScopeWrite
	}
	return ""
}

// User is a user account. Password and security answer hashes never leave
// the store through this type.
type User struct {
	ID       string   `json:"id"`
	FullName string   `json:"full_name"`
	Email    string   `json:"email"` // lower case, unique
	Role     UserRole `json:"role"`
	// SecurityQuestion is the user's own question for password recovery
	// ("" = none set; the password can then only be reset by a superadmin).
	SecurityQuestion string    `json:"security_question"`
	CreatedAt        time.Time `json:"created_at"`
	UpdatedAt        time.Time `json:"updated_at"`
}

// RegisterRequest is the body of POST /api/auth/register.
type RegisterRequest struct {
	FullName         string `json:"full_name"`
	Email            string `json:"email"`
	Password         string `json:"password"`
	SecurityQuestion string `json:"security_question"`
	SecurityAnswer   string `json:"security_answer"`
}

// LoginRequest is the body of POST /api/auth/login.
type LoginRequest struct {
	Email    string `json:"email"`
	Password string `json:"password"`
}

// SessionResponse answers a successful register or login. Token is a
// bearer secret ("gls_...") for the Authorization header.
type SessionResponse struct {
	Token     string    `json:"token"`
	ExpiresAt time.Time `json:"expires_at"`
	User      User      `json:"user"`
}

// ForgotQuestionRequest is the body of POST /api/auth/forgot/question.
type ForgotQuestionRequest struct {
	Email string `json:"email"`
}

// ForgotQuestionResponse carries the user's security question.
type ForgotQuestionResponse struct {
	Question string `json:"question"`
}

// ForgotResetRequest is the body of POST /api/auth/forgot/reset.
type ForgotResetRequest struct {
	Email       string `json:"email"`
	Answer      string `json:"answer"`
	NewPassword string `json:"new_password"`
}

// UpdateProfileRequest is the body of PUT /api/me (signed-in users only).
// CurrentPassword is always required; empty optional fields are left
// unchanged. SecurityQuestion and SecurityAnswer go together.
type UpdateProfileRequest struct {
	CurrentPassword  string `json:"current_password"`
	FullName         string `json:"full_name,omitempty"`
	NewPassword      string `json:"new_password,omitempty"`
	SecurityQuestion string `json:"security_question,omitempty"`
	SecurityAnswer   string `json:"security_answer,omitempty"`
}

// CreateUserRequest is the body of POST /api/users (superadmin). The user
// can set a security question later on the Account page.
type CreateUserRequest struct {
	FullName string   `json:"full_name"`
	Email    string   `json:"email"`
	Password string   `json:"password"`
	Role     UserRole `json:"role"`
}

// UpdateUserRequest is the body of PUT /api/users/{id} (superadmin).
type UpdateUserRequest struct {
	FullName string   `json:"full_name"`
	Email    string   `json:"email"`
	Role     UserRole `json:"role"`
}

// SetPasswordRequest is the body of PUT /api/users/{id}/password.
type SetPasswordRequest struct {
	Password string `json:"password"`
}

// SetSecurityRequest is the body of PUT /api/users/{id}/security.
type SetSecurityRequest struct {
	Question string `json:"question"`
	Answer   string `json:"answer"`
}
