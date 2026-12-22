package store

import (
	"cmp"
	"context"
	"slices"
	"strings"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
)

type memUser struct {
	user model.User
	sec  UserSecrets
}

type memSession struct {
	userID  string
	expires time.Time
}

// userByEmailLocked finds a user by email, case-insensitively like the
// SQLite column (COLLATE NOCASE). m.mu must be held.
func (m *Memory) userByEmailLocked(email string) *memUser {
	for _, u := range m.users {
		if strings.EqualFold(u.user.Email, email) {
			return u
		}
	}
	return nil
}

// fillOwnerLocked sets the read-only owner fields of t. m.mu must be held.
func (m *Memory) fillOwnerLocked(t model.APIToken) model.APIToken {
	t.OwnerEmail, t.OwnerRole = "", ""
	if u := m.users[t.OwnerID]; u != nil {
		t.OwnerEmail, t.OwnerRole = u.user.Email, u.user.Role
	}
	return t
}

func (m *Memory) superadminsLocked() int {
	n := 0
	for _, u := range m.users {
		if u.user.Role == model.RoleSuperadmin {
			n++
		}
	}
	return n
}

// CountUsers returns the number of accounts.
func (m *Memory) CountUsers(ctx context.Context) (int, error) {
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	return len(m.users), nil
}

// CreateUser stores a new user.
func (m *Memory) CreateUser(ctx context.Context, u model.User, sec UserSecrets) (model.User, error) {
	if err := ctx.Err(); err != nil {
		return model.User{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.userByEmailLocked(u.Email) != nil {
		return model.User{}, ErrConflict
	}
	u.ID = newID()
	u.CreatedAt = now()
	u.UpdatedAt = u.CreatedAt
	m.users[u.ID] = &memUser{user: u, sec: sec}
	return u, nil
}

// GetUser returns one user.
func (m *Memory) GetUser(ctx context.Context, id string) (model.User, error) {
	if err := ctx.Err(); err != nil {
		return model.User{}, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	u, ok := m.users[id]
	if !ok {
		return model.User{}, ErrNotFound
	}
	return u.user, nil
}

// UserByEmail returns the user with this email and its secrets.
func (m *Memory) UserByEmail(ctx context.Context, email string) (model.User, UserSecrets, error) {
	if err := ctx.Err(); err != nil {
		return model.User{}, UserSecrets{}, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	u := m.userByEmailLocked(email)
	if u == nil {
		return model.User{}, UserSecrets{}, ErrNotFound
	}
	return u.user, u.sec, nil
}

// ListUsers returns every user, oldest first.
func (m *Memory) ListUsers(ctx context.Context) ([]model.User, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]model.User, 0, len(m.users))
	for _, u := range m.users {
		out = append(out, u.user)
	}
	slices.SortFunc(out, func(a, b model.User) int {
		if c := a.CreatedAt.Compare(b.CreatedAt); c != 0 {
			return c
		}
		return cmp.Compare(a.ID, b.ID)
	})
	return out, nil
}

// UpdateUser sets FullName, Email and Role.
func (m *Memory) UpdateUser(ctx context.Context, u model.User) (model.User, error) {
	if err := ctx.Err(); err != nil {
		return model.User{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	cur, ok := m.users[u.ID]
	if !ok {
		return model.User{}, ErrNotFound
	}
	if o := m.userByEmailLocked(u.Email); o != nil && o != cur {
		return model.User{}, ErrConflict
	}
	if cur.user.Role == model.RoleSuperadmin && u.Role != model.RoleSuperadmin && m.superadminsLocked() <= 1 {
		return model.User{}, ErrLastSuperadmin
	}
	cur.user.FullName, cur.user.Email, cur.user.Role = u.FullName, u.Email, u.Role
	cur.user.UpdatedAt = now()
	return cur.user, nil
}

// SetUserPassword replaces the password hash and ends the user's other
// sessions.
func (m *Memory) SetUserPassword(ctx context.Context, id, hash, keepSession string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	u, ok := m.users[id]
	if !ok {
		return ErrNotFound
	}
	u.sec.PasswordHash = hash
	u.user.UpdatedAt = now()
	for h, s := range m.sessions {
		if s.userID == id && h != keepSession {
			delete(m.sessions, h)
		}
	}
	return nil
}

// SetUserSecurity replaces the security question and answer hash.
func (m *Memory) SetUserSecurity(ctx context.Context, id, question, answerHash string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	u, ok := m.users[id]
	if !ok {
		return ErrNotFound
	}
	u.user.SecurityQuestion = question
	u.sec.AnswerHash = answerHash
	u.user.UpdatedAt = now()
	return nil
}

// DeleteUser deletes a user with its sessions and API tokens.
func (m *Memory) DeleteUser(ctx context.Context, id string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	u, ok := m.users[id]
	if !ok {
		return ErrNotFound
	}
	if u.user.Role == model.RoleSuperadmin && m.superadminsLocked() <= 1 {
		return ErrLastSuperadmin
	}
	delete(m.users, id)
	for h, s := range m.sessions {
		if s.userID == id {
			delete(m.sessions, h)
		}
	}
	for tid, t := range m.tokens {
		if t.tok.OwnerID == id {
			delete(m.tokens, tid)
		}
	}
	return nil
}

// CreateSession stores a session and drops expired ones.
func (m *Memory) CreateSession(ctx context.Context, userID, hash string, expires time.Time) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.users[userID]; !ok {
		return ErrNotFound
	}
	at := now()
	for h, s := range m.sessions {
		if !s.expires.After(at) {
			delete(m.sessions, h)
		}
	}
	if _, dup := m.sessions[hash]; dup {
		return ErrConflict
	}
	m.sessions[hash] = &memSession{userID: userID, expires: normTime(expires)}
	return nil
}

// SessionUser returns the user of a live session.
func (m *Memory) SessionUser(ctx context.Context, hash string, at time.Time) (model.User, error) {
	if err := ctx.Err(); err != nil {
		return model.User{}, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	s, ok := m.sessions[hash]
	if !ok || !s.expires.After(normTime(at)) {
		return model.User{}, ErrNotFound
	}
	u, ok := m.users[s.userID]
	if !ok {
		return model.User{}, ErrNotFound
	}
	return u.user, nil
}

// DeleteSession deletes one session.
func (m *Memory) DeleteSession(ctx context.Context, hash string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.sessions, hash)
	return nil
}
