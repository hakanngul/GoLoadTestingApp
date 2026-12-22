package store

import (
	"context"
	"database/sql"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
)

var _ AuthProfileStore = (*SQLite)(nil)

// Auth profile queries (constant literals, see sqlite_sql_test.go).
const (
	sqliteAuthProfileCols = `id, name, description, spec, secrets, created_at, updated_at`

	sqliteGetAuthProfileSQL = `SELECT id, name, description, spec, secrets, created_at, updated_at
	FROM auth_profiles WHERE id = ?`

	sqliteGetAuthProfileByNameSQL = `SELECT id, name, description, spec, secrets, created_at, updated_at
	FROM auth_profiles WHERE name = ?`

	sqliteListAuthProfilesSQL = `SELECT id, name, description, spec, secrets, created_at, updated_at
	FROM auth_profiles ORDER BY name, id`

	sqliteCreateAuthProfileSQL = `INSERT INTO auth_profiles (id, name, description, spec, secrets, created_at, updated_at)
	VALUES (?, ?, ?, ?, ?, ?, ?)`

	sqliteUpdateAuthProfileSQL = `UPDATE auth_profiles SET name = ?, description = ?, spec = ?, secrets = ?,
	updated_at = ? WHERE id = ?`

	sqliteDeleteAuthProfileSQL = `DELETE FROM auth_profiles WHERE id = ?`
)

func (s *SQLite) scanAuthProfile(sc interface{ Scan(...any) error }) (model.AuthProfile, error) {
	var (
		r                authProfileRow
		created, updated int64
	)
	if err := sc.Scan(&r.id, &r.name, &r.description, &r.spec, &r.secrets, &created, &updated); err != nil {
		return model.AuthProfile{}, sqliteErr(err)
	}
	r.created, r.updated = fromMicros(created), fromMicros(updated)
	return r.profile(s.box)
}

func (s *SQLite) getAuthProfile(ctx context.Context, q sqliteQuerier, query, arg string) (model.AuthProfile, error) {
	return s.scanAuthProfile(q.QueryRowContext(ctx, query, arg))
}

// ListAuthProfiles returns every profile, name order.
func (s *SQLite) ListAuthProfiles(ctx context.Context) ([]model.AuthProfile, error) {
	rows, err := s.r.QueryContext(ctx, sqliteListAuthProfilesSQL)
	if err != nil {
		return nil, sqliteErr(err)
	}
	defer rows.Close()
	out := []model.AuthProfile{}
	for rows.Next() {
		p, err := s.scanAuthProfile(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	if err := rows.Err(); err != nil {
		return nil, sqliteErr(err)
	}
	return out, nil
}

// GetAuthProfile returns one profile.
func (s *SQLite) GetAuthProfile(ctx context.Context, id string) (model.AuthProfile, error) {
	if !isUUID(id) {
		return model.AuthProfile{}, ErrNotFound
	}
	return s.getAuthProfile(ctx, s.r, sqliteGetAuthProfileSQL, id)
}

// GetAuthProfileByName looks a profile up by its exact name.
func (s *SQLite) GetAuthProfileByName(ctx context.Context, name string) (model.AuthProfile, error) {
	return s.getAuthProfile(ctx, s.r, sqliteGetAuthProfileByNameSQL, name)
}

// sealAuthProfile returns the spec and the (sealed) secrets column values.
func (s *SQLite) sealAuthProfile(p model.AuthProfile) (spec, secrets string, err error) {
	spec, secrets, err = splitAuthProfile(p)
	if err != nil {
		return "", "", err
	}
	secrets, err = sealAuthSecrets(s.box, secrets)
	return spec, secrets, err
}

// CreateAuthProfile stores a new profile.
func (s *SQLite) CreateAuthProfile(ctx context.Context, p model.AuthProfile) (model.AuthProfile, error) {
	spec, secrets, err := s.sealAuthProfile(p)
	if err != nil {
		return model.AuthProfile{}, err
	}
	id, ts := newID(), toMicros(now())
	var out model.AuthProfile
	err = sqliteTx(ctx, s.w, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, sqliteCreateAuthProfileSQL,
			id, p.Name, p.Description, spec, secrets, ts, ts); err != nil {
			return sqliteErr(err)
		}
		out, err = s.getAuthProfile(ctx, tx, sqliteGetAuthProfileSQL, id)
		return err
	})
	if err != nil {
		return model.AuthProfile{}, err
	}
	return out, nil
}

// UpdateAuthProfile replaces everything but ID and CreatedAt.
func (s *SQLite) UpdateAuthProfile(ctx context.Context, p model.AuthProfile) (model.AuthProfile, error) {
	if !isUUID(p.ID) {
		return model.AuthProfile{}, ErrNotFound
	}
	spec, secrets, err := s.sealAuthProfile(p)
	if err != nil {
		return model.AuthProfile{}, err
	}
	var out model.AuthProfile
	err = sqliteTx(ctx, s.w, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, sqliteUpdateAuthProfileSQL,
			p.Name, p.Description, spec, secrets, toMicros(now()), p.ID)
		if err != nil {
			return sqliteErr(err)
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return ErrNotFound
		}
		out, err = s.getAuthProfile(ctx, tx, sqliteGetAuthProfileSQL, p.ID)
		return err
	})
	if err != nil {
		return model.AuthProfile{}, err
	}
	return out, nil
}

// DeleteAuthProfile removes a profile.
func (s *SQLite) DeleteAuthProfile(ctx context.Context, id string) error {
	if !isUUID(id) {
		return ErrNotFound
	}
	return s.execOne(ctx, sqliteDeleteAuthProfileSQL, id)
}
