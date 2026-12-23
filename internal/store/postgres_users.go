package store

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
)

var _ UserStore = (*Postgres)(nil)

// User and session queries. Emails compare case-insensitively through the
// lower(email) unique index.
const (
	pgUserCols = `id::text, full_name, email, role, security_question, created_at, updated_at`

	pgCountUsersSQL = `SELECT count(*) FROM users`

	// Locks the superadmin rows so two concurrent demotions cannot both
	// pass the "last superadmin" check.
	pgLockSuperadminsSQL = `SELECT id FROM users WHERE role = 'superadmin' FOR UPDATE`

	pgCreateUserSQL = `INSERT INTO users (id, full_name, email, role, password_hash,
	security_question, security_answer_hash, created_at, updated_at)
	VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)`

	pgGetUserSQL = `SELECT id::text, full_name, email, role, security_question, created_at, updated_at
	FROM users WHERE id = $1`

	pgUserByEmailSQL = `SELECT id::text, full_name, email, role, security_question, created_at, updated_at,
	password_hash, security_answer_hash
	FROM users WHERE lower(email) = lower($1)`

	pgListUsersSQL = `SELECT id::text, full_name, email, role, security_question, created_at, updated_at
	FROM users ORDER BY created_at, id`

	pgUpdateUserSQL = `UPDATE users SET full_name = $2, email = $3, role = $4, updated_at = $5 WHERE id = $1`

	pgSetUserPasswordSQL = `UPDATE users SET password_hash = $2, updated_at = $3 WHERE id = $1`

	pgDeleteUserSessionsExceptSQL = `DELETE FROM user_sessions WHERE user_id = $1 AND hash <> $2`

	pgSetUserSecuritySQL = `UPDATE users SET security_question = $2, security_answer_hash = $3, updated_at = $4
	WHERE id = $1`

	pgDeleteUserSQL = `DELETE FROM users WHERE id = $1`

	pgDeleteExpiredSessionsSQL = `DELETE FROM user_sessions WHERE expires_at <= $1`

	pgCreateSessionSQL = `INSERT INTO user_sessions (hash, user_id, created_at, expires_at) VALUES ($1, $2, $3, $4)`

	pgSessionUserSQL = `SELECT u.id::text, u.full_name, u.email, u.role, u.security_question, u.created_at, u.updated_at
	FROM user_sessions s JOIN users u ON u.id = s.user_id
	WHERE s.hash = $1 AND s.expires_at > $2`

	pgDeleteSessionSQL = `DELETE FROM user_sessions WHERE hash = $1`
)

func scanPgUser(row pgx.Row, extra ...any) (model.User, error) {
	var (
		u    model.User
		role string
	)
	dest := append([]any{&u.ID, &u.FullName, &u.Email, &role, &u.SecurityQuestion, &u.CreatedAt, &u.UpdatedAt}, extra...)
	if err := row.Scan(dest...); err != nil {
		return model.User{}, mapErr(err)
	}
	u.Role = model.UserRole(role)
	u.CreatedAt = u.CreatedAt.UTC()
	u.UpdatedAt = u.UpdatedAt.UTC()
	return u, nil
}

// CountUsers returns the number of accounts.
func (p *Postgres) CountUsers(ctx context.Context) (int, error) {
	var n int
	err := p.pool.QueryRow(ctx, pgCountUsersSQL).Scan(&n)
	return n, mapErr(err)
}

// CreateUser stores a new user.
func (p *Postgres) CreateUser(ctx context.Context, u model.User, sec UserSecrets) (model.User, error) {
	id := newID()
	var out model.User
	err := pgx.BeginFunc(ctx, p.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, pgCreateUserSQL, id, u.FullName, u.Email, string(u.Role),
			sec.PasswordHash, u.SecurityQuestion, sec.AnswerHash, now()); err != nil {
			return mapErr(err)
		}
		var err error
		out, err = scanPgUser(tx.QueryRow(ctx, pgGetUserSQL, id))
		return err
	})
	return out, err
}

// GetUser returns one user.
func (p *Postgres) GetUser(ctx context.Context, id string) (model.User, error) {
	if !isUUID(id) {
		return model.User{}, ErrNotFound
	}
	return scanPgUser(p.pool.QueryRow(ctx, pgGetUserSQL, id))
}

// UserByEmail returns the user with this email and its secrets.
func (p *Postgres) UserByEmail(ctx context.Context, email string) (model.User, UserSecrets, error) {
	var sec UserSecrets
	u, err := scanPgUser(p.pool.QueryRow(ctx, pgUserByEmailSQL, email), &sec.PasswordHash, &sec.AnswerHash)
	if err != nil {
		return model.User{}, UserSecrets{}, err
	}
	return u, sec, nil
}

// ListUsers returns every user, oldest first.
func (p *Postgres) ListUsers(ctx context.Context) ([]model.User, error) {
	rows, err := p.pool.Query(ctx, pgListUsersSQL)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()
	out := []model.User{}
	for rows.Next() {
		u, err := scanPgUser(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, mapErr(rows.Err())
}

// pgLastSuperadminCheck fails with ErrLastSuperadmin when cur is the only
// superadmin (call it before demoting or deleting cur).
func pgLastSuperadminCheck(ctx context.Context, tx pgx.Tx, cur model.User) error {
	if cur.Role != model.RoleSuperadmin {
		return nil
	}
	rows, err := tx.Query(ctx, pgLockSuperadminsSQL)
	if err != nil {
		return mapErr(err)
	}
	n := 0
	for rows.Next() {
		n++
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return mapErr(err)
	}
	if n <= 1 {
		return ErrLastSuperadmin
	}
	return nil
}

// UpdateUser sets FullName, Email and Role.
func (p *Postgres) UpdateUser(ctx context.Context, u model.User) (model.User, error) {
	if !isUUID(u.ID) {
		return model.User{}, ErrNotFound
	}
	var out model.User
	err := pgx.BeginFunc(ctx, p.pool, func(tx pgx.Tx) error {
		cur, err := scanPgUser(tx.QueryRow(ctx, pgGetUserSQL+` FOR UPDATE`, u.ID))
		if err != nil {
			return err
		}
		if u.Role != model.RoleSuperadmin {
			if err := pgLastSuperadminCheck(ctx, tx, cur); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx, pgUpdateUserSQL, u.ID, u.FullName, u.Email, string(u.Role), now()); err != nil {
			return mapErr(err)
		}
		out, err = scanPgUser(tx.QueryRow(ctx, pgGetUserSQL, u.ID))
		return err
	})
	return out, err
}

// SetUserPassword replaces the password hash and ends the user's other
// sessions.
func (p *Postgres) SetUserPassword(ctx context.Context, id, hash, keepSession string) error {
	if !isUUID(id) {
		return ErrNotFound
	}
	return pgx.BeginFunc(ctx, p.pool, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, pgSetUserPasswordSQL, id, hash, now())
		if err != nil {
			return mapErr(err)
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		_, err = tx.Exec(ctx, pgDeleteUserSessionsExceptSQL, id, keepSession)
		return mapErr(err)
	})
}

// SetUserSecurity replaces the security question and answer hash.
func (p *Postgres) SetUserSecurity(ctx context.Context, id, question, answerHash string) error {
	if !isUUID(id) {
		return ErrNotFound
	}
	tag, err := p.pool.Exec(ctx, pgSetUserSecuritySQL, id, question, answerHash, now())
	if err != nil {
		return mapErr(err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// DeleteUser deletes a user; sessions and API tokens cascade.
func (p *Postgres) DeleteUser(ctx context.Context, id string) error {
	if !isUUID(id) {
		return ErrNotFound
	}
	return pgx.BeginFunc(ctx, p.pool, func(tx pgx.Tx) error {
		cur, err := scanPgUser(tx.QueryRow(ctx, pgGetUserSQL+` FOR UPDATE`, id))
		if err != nil {
			return err
		}
		if err := pgLastSuperadminCheck(ctx, tx, cur); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, pgDeleteUserSQL, id)
		return mapErr(err)
	})
}

// CreateSession stores a session and drops expired ones.
func (p *Postgres) CreateSession(ctx context.Context, userID, hash string, expires time.Time) error {
	if !isUUID(userID) {
		return ErrNotFound
	}
	at := now()
	return pgx.BeginFunc(ctx, p.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, pgDeleteExpiredSessionsSQL, at); err != nil {
			return mapErr(err)
		}
		_, err := tx.Exec(ctx, pgCreateSessionSQL, hash, userID, at, normTime(expires))
		return mapErr(err)
	})
}

// SessionUser returns the user of a live session.
func (p *Postgres) SessionUser(ctx context.Context, hash string, at time.Time) (model.User, error) {
	return scanPgUser(p.pool.QueryRow(ctx, pgSessionUserSQL, hash, normTime(at)))
}

// DeleteSession deletes one session.
func (p *Postgres) DeleteSession(ctx context.Context, hash string) error {
	_, err := p.pool.Exec(ctx, pgDeleteSessionSQL, hash)
	return mapErr(err)
}
