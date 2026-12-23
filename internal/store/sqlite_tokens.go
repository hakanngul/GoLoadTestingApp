package store

import (
	"context"
	"database/sql"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
)

// API token queries (constant literals, see sqlite_sql_test.go).
const (
	// t = api_tokens, u = users (LEFT JOIN on the owner).
	sqliteTokenCols = `t.id, t.name, t.scope, t.prefix, t.created_at, t.last_used_at, t.expires_at,
	t.owner_id, u.email, u.role`

	sqliteListTokensSQL = `SELECT t.id, t.name, t.scope, t.prefix, t.created_at, t.last_used_at, t.expires_at,
	t.owner_id, u.email, u.role
	FROM api_tokens t LEFT JOIN users u ON u.id = t.owner_id
	ORDER BY t.created_at DESC, t.id DESC`

	sqliteGetTokenSQL = `SELECT t.id, t.name, t.scope, t.prefix, t.created_at, t.last_used_at, t.expires_at,
	t.owner_id, u.email, u.role
	FROM api_tokens t LEFT JOIN users u ON u.id = t.owner_id WHERE t.id = ?`

	sqliteTokenByHashSQL = `SELECT t.id, t.name, t.scope, t.prefix, t.created_at, t.last_used_at, t.expires_at,
	t.owner_id, u.email, u.role
	FROM api_tokens t LEFT JOIN users u ON u.id = t.owner_id WHERE t.hash = ?`

	sqliteCreateTokenSQL = `INSERT INTO api_tokens (id, name, scope, prefix, hash, created_at, expires_at, owner_id)
	VALUES (?, ?, ?, ?, ?, ?, ?, ?)`

	sqliteDeleteTokenSQL = `DELETE FROM api_tokens WHERE id = ?`

	sqliteTouchTokenSQL = `UPDATE api_tokens SET last_used_at = ? WHERE id = ?`
)

// optString encodes an optional string ("" = NULL).
func optString(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func scanSQLiteToken(sc interface{ Scan(...any) error }) (model.APIToken, error) {
	var (
		t                  model.APIToken
		scope              string
		created            int64
		lastUsed, expires  sql.NullInt64
		owner, email, role sql.NullString
	)
	if err := sc.Scan(&t.ID, &t.Name, &scope, &t.Prefix, &created, &lastUsed, &expires,
		&owner, &email, &role); err != nil {
		return model.APIToken{}, sqliteErr(err)
	}
	t.Scope = model.TokenScope(scope)
	t.OwnerID, t.OwnerEmail, t.OwnerRole = owner.String, email.String, model.UserRole(role.String)
	t.CreatedAt = fromMicros(created)
	if lastUsed.Valid {
		v := fromMicros(lastUsed.Int64)
		t.LastUsedAt = &v
	}
	if expires.Valid {
		v := fromMicros(expires.Int64)
		t.ExpiresAt = &v
	}
	return t, nil
}

// ListTokens returns every token, newest created first.
func (s *SQLite) ListTokens(ctx context.Context) ([]model.APIToken, error) {
	rows, err := s.r.QueryContext(ctx, sqliteListTokensSQL)
	if err != nil {
		return nil, sqliteErr(err)
	}
	defer rows.Close()
	out := []model.APIToken{}
	for rows.Next() {
		t, err := scanSQLiteToken(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, sqliteErr(rows.Err())
}

// CreateToken stores a new token.
func (s *SQLite) CreateToken(ctx context.Context, t model.APIToken, hash string) (model.APIToken, error) {
	if t.CreatedAt.IsZero() {
		t.CreatedAt = now()
	}
	id := newID()
	var out model.APIToken
	err := sqliteTx(ctx, s.w, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, sqliteCreateTokenSQL, id, t.Name, string(t.Scope), t.Prefix, hash,
			toMicros(t.CreatedAt), optMicros(t.ExpiresAt), optString(t.OwnerID)); err != nil {
			return sqliteErr(err)
		}
		var err error
		out, err = scanSQLiteToken(tx.QueryRowContext(ctx, sqliteGetTokenSQL, id))
		return err
	})
	return out, err
}

// TokenByHash returns the token whose secret hashes to hash.
func (s *SQLite) TokenByHash(ctx context.Context, hash string) (model.APIToken, error) {
	return scanSQLiteToken(s.r.QueryRowContext(ctx, sqliteTokenByHashSQL, hash))
}

// DeleteToken revokes a token.
func (s *SQLite) DeleteToken(ctx context.Context, id string) error {
	if !isUUID(id) {
		return ErrNotFound
	}
	return s.execOne(ctx, sqliteDeleteTokenSQL, id)
}

// TouchToken sets last_used_at.
func (s *SQLite) TouchToken(ctx context.Context, id string, at time.Time) error {
	if !isUUID(id) {
		return ErrNotFound
	}
	return s.execOne(ctx, sqliteTouchTokenSQL, toMicros(at), id)
}
