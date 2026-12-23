package store

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
)

// User and session queries (constant literals, see sqlite_sql_test.go).
const (
	sqliteUserCols = `id, full_name, email, role, security_question, created_at, updated_at`

	sqliteCountUsersSQL = `SELECT count(*) FROM users`

	sqliteCountSuperadminsSQL = `SELECT count(*) FROM users WHERE role = 'superadmin'`

	sqliteCreateUserSQL = `INSERT INTO users (id, full_name, email, role, password_hash,
	security_question, security_answer_hash, created_at, updated_at)
	VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`

	sqliteGetUserSQL = `SELECT id, full_name, email, role, security_question, created_at, updated_at
	FROM users WHERE id = ?`

	sqliteUserByEmailSQL = `SELECT id, full_name, email, role, security_question, created_at, updated_at,
	password_hash, security_answer_hash
	FROM users WHERE email = ?`

	sqliteListUsersSQL = `SELECT id, full_name, email, role, security_question, created_at, updated_at
	FROM users ORDER BY created_at, id`

	sqliteUpdateUserSQL = `UPDATE users SET full_name = ?, email = ?, role = ?, updated_at = ? WHERE id = ?`

	sqliteSetUserPasswordSQL = `UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?`

	sqliteDeleteUserSessionsExceptSQL = `DELETE FROM user_sessions WHERE user_id = ? AND hash <> ?`

	sqliteSetUserSecuritySQL = `UPDATE users SET security_question = ?, security_answer_hash = ?, updated_at = ?
	WHERE id = ?`

	sqliteDeleteUserSQL = `DELETE FROM users WHERE id = ?`

	sqliteDeleteExpiredSessionsSQL = `DELETE FROM user_sessions WHERE expires_at <= ?`

	sqliteCreateSessionSQL = `INSERT INTO user_sessions (hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)`

	sqliteSessionUserSQL = `SELECT u.id, u.full_name, u.email, u.role, u.security_question, u.created_at, u.updated_at
	FROM user_sessions s JOIN users u ON u.id = s.user_id
	WHERE s.hash = ? AND s.expires_at > ?`

	sqliteDeleteSessionSQL = `DELETE FROM user_sessions WHERE hash = ?`
)

func scanSQLiteUser(sc interface{ Scan(...any) error }, extra ...any) (model.User, error) {
	var (
		u                model.User
		role             string
		created, updated int64
	)
	dest := append([]any{&u.ID, &u.FullName, &u.Email, &role, &u.SecurityQuestion, &created, &updated}, extra...)
	if err := sc.Scan(dest...); err != nil {
		return model.User{}, sqliteErr(err)
	}
	u.Role = model.UserRole(role)
	u.CreatedAt = fromMicros(created)
	u.UpdatedAt = fromMicros(updated)
	return u, nil
}

// CountUsers returns the number of accounts.
func (s *SQLite) CountUsers(ctx context.Context) (int, error) {
	var n int
	err := s.r.QueryRowContext(ctx, sqliteCountUsersSQL).Scan(&n)
	return n, sqliteErr(err)
}

// CreateUser stores a new user.
func (s *SQLite) CreateUser(ctx context.Context, u model.User, sec UserSecrets) (model.User, error) {
	id := newID()
	at := toMicros(now())
	var out model.User
	err := sqliteTx(ctx, s.w, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, sqliteCreateUserSQL, id, u.FullName, u.Email, string(u.Role),
			sec.PasswordHash, u.SecurityQuestion, sec.AnswerHash, at, at); err != nil {
			return sqliteErr(err)
		}
		var err error
		out, err = scanSQLiteUser(tx.QueryRowContext(ctx, sqliteGetUserSQL, id))
		return err
	})
	return out, err
}

// GetUser returns one user.
func (s *SQLite) GetUser(ctx context.Context, id string) (model.User, error) {
	if !isUUID(id) {
		return model.User{}, ErrNotFound
	}
	return scanSQLiteUser(s.r.QueryRowContext(ctx, sqliteGetUserSQL, id))
}

// UserByEmail returns the user with this email and its secrets.
func (s *SQLite) UserByEmail(ctx context.Context, email string) (model.User, UserSecrets, error) {
	var sec UserSecrets
	u, err := scanSQLiteUser(s.r.QueryRowContext(ctx, sqliteUserByEmailSQL, email), &sec.PasswordHash, &sec.AnswerHash)
	if err != nil {
		return model.User{}, UserSecrets{}, err
	}
	return u, sec, nil
}

// ListUsers returns every user, oldest first.
func (s *SQLite) ListUsers(ctx context.Context) ([]model.User, error) {
	rows, err := s.r.QueryContext(ctx, sqliteListUsersSQL)
	if err != nil {
		return nil, sqliteErr(err)
	}
	defer rows.Close()
	out := []model.User{}
	for rows.Next() {
		u, err := scanSQLiteUser(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, sqliteErr(rows.Err())
}

// lastSuperadminCheck fails with ErrLastSuperadmin when cur is the only
// superadmin (call it before demoting or deleting cur).
func lastSuperadminCheck(ctx context.Context, tx *sql.Tx, cur model.User) error {
	if cur.Role != model.RoleSuperadmin {
		return nil
	}
	var n int
	if err := tx.QueryRowContext(ctx, sqliteCountSuperadminsSQL).Scan(&n); err != nil {
		return sqliteErr(err)
	}
	if n <= 1 {
		return ErrLastSuperadmin
	}
	return nil
}

// UpdateUser sets FullName, Email and Role.
func (s *SQLite) UpdateUser(ctx context.Context, u model.User) (model.User, error) {
	if !isUUID(u.ID) {
		return model.User{}, ErrNotFound
	}
	var out model.User
	err := sqliteTx(ctx, s.w, func(tx *sql.Tx) error {
		cur, err := scanSQLiteUser(tx.QueryRowContext(ctx, sqliteGetUserSQL, u.ID))
		if err != nil {
			return err
		}
		if u.Role != model.RoleSuperadmin {
			if err := lastSuperadminCheck(ctx, tx, cur); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, sqliteUpdateUserSQL, u.FullName, u.Email, string(u.Role),
			toMicros(now()), u.ID); err != nil {
			return sqliteErr(err)
		}
		out, err = scanSQLiteUser(tx.QueryRowContext(ctx, sqliteGetUserSQL, u.ID))
		return err
	})
	return out, err
}

// SetUserPassword replaces the password hash and ends the user's other
// sessions.
func (s *SQLite) SetUserPassword(ctx context.Context, id, hash, keepSession string) error {
	if !isUUID(id) {
		return ErrNotFound
	}
	return sqliteTx(ctx, s.w, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, sqliteSetUserPasswordSQL, hash, toMicros(now()), id)
		if err != nil {
			return sqliteErr(err)
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return ErrNotFound
		}
		_, err = tx.ExecContext(ctx, sqliteDeleteUserSessionsExceptSQL, id, keepSession)
		return sqliteErr(err)
	})
}

// SetUserSecurity replaces the security question and answer hash.
func (s *SQLite) SetUserSecurity(ctx context.Context, id, question, answerHash string) error {
	if !isUUID(id) {
		return ErrNotFound
	}
	return s.execOne(ctx, sqliteSetUserSecuritySQL, question, answerHash, toMicros(now()), id)
}

// DeleteUser deletes a user; sessions and API tokens cascade.
func (s *SQLite) DeleteUser(ctx context.Context, id string) error {
	if !isUUID(id) {
		return ErrNotFound
	}
	return sqliteTx(ctx, s.w, func(tx *sql.Tx) error {
		cur, err := scanSQLiteUser(tx.QueryRowContext(ctx, sqliteGetUserSQL, id))
		if err != nil {
			return err
		}
		if err := lastSuperadminCheck(ctx, tx, cur); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, sqliteDeleteUserSQL, id)
		return sqliteErr(err)
	})
}

// CreateSession stores a session and drops expired ones.
func (s *SQLite) CreateSession(ctx context.Context, userID, hash string, expires time.Time) error {
	if !isUUID(userID) {
		return ErrNotFound
	}
	at := now()
	return sqliteTx(ctx, s.w, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, sqliteDeleteExpiredSessionsSQL, toMicros(at)); err != nil {
			return sqliteErr(err)
		}
		_, err := tx.ExecContext(ctx, sqliteCreateSessionSQL, hash, userID, toMicros(at), toMicros(expires))
		return sqliteErr(err)
	})
}

// SessionUser returns the user of a live session.
func (s *SQLite) SessionUser(ctx context.Context, hash string, at time.Time) (model.User, error) {
	return scanSQLiteUser(s.r.QueryRowContext(ctx, sqliteSessionUserSQL, hash, toMicros(at)))
}

// DeleteSession deletes one session.
func (s *SQLite) DeleteSession(ctx context.Context, hash string) error {
	_, err := s.w.ExecContext(ctx, sqliteDeleteSessionSQL, hash)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return sqliteErr(err)
	}
	return nil
}
