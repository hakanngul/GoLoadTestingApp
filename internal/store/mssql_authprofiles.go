package store

import (
	"context"
	"database/sql"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
)

var _ AuthProfileStore = (*MSSQL)(nil)

const mssqlAuthProfileCols = `id, name, description, spec, secrets, created_at, updated_at`

func (s *MSSQL) scanAuthProfile(sc interface{ Scan(...any) error }) (model.AuthProfile, error) {
	var (
		r                authProfileRow
		created, updated int64
	)
	if err := sc.Scan(&r.id, &r.name, &r.description, &r.spec, &r.secrets, &created, &updated); err != nil {
		return model.AuthProfile{}, mssqlErr(err)
	}
	r.created, r.updated = fromMicros(created), fromMicros(updated)
	return r.profile(s.box)
}

func (s *MSSQL) getAuthProfile(ctx context.Context, q sqliteQuerier, where, arg string) (model.AuthProfile, error) {
	return s.scanAuthProfile(q.QueryRowContext(ctx,
		`SELECT `+mssqlAuthProfileCols+` FROM auth_profiles WHERE `+where+` = @p1`, arg))
}

// ListAuthProfiles returns every profile, name order.
func (s *MSSQL) ListAuthProfiles(ctx context.Context) ([]model.AuthProfile, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+mssqlAuthProfileCols+` FROM auth_profiles ORDER BY name, id`)
	if err != nil {
		return nil, mssqlErr(err)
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
		return nil, mssqlErr(err)
	}
	return out, nil
}

// GetAuthProfile returns one profile.
func (s *MSSQL) GetAuthProfile(ctx context.Context, id string) (model.AuthProfile, error) {
	if !isUUID(id) {
		return model.AuthProfile{}, ErrNotFound
	}
	return s.getAuthProfile(ctx, s.db, "id", id)
}

// GetAuthProfileByName looks a profile up by its exact name.
func (s *MSSQL) GetAuthProfileByName(ctx context.Context, name string) (model.AuthProfile, error) {
	return s.getAuthProfile(ctx, s.db, "name", name)
}

// sealAuthProfile returns the spec and the (sealed) secrets column values.
func (s *MSSQL) sealAuthProfile(p model.AuthProfile) (spec, secrets string, err error) {
	spec, secrets, err = splitAuthProfile(p)
	if err != nil {
		return "", "", err
	}
	secrets, err = sealAuthSecrets(s.box, secrets)
	return spec, secrets, err
}

// CreateAuthProfile stores a new profile.
func (s *MSSQL) CreateAuthProfile(ctx context.Context, p model.AuthProfile) (model.AuthProfile, error) {
	spec, secrets, err := s.sealAuthProfile(p)
	if err != nil {
		return model.AuthProfile{}, err
	}
	id, ts := newID(), toMicros(now())
	var out model.AuthProfile
	err = msTx(ctx, s.db, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO auth_profiles
			(id, name, description, spec, secrets, created_at, updated_at)
			VALUES (@p1, @p2, @p3, @p4, @p5, @p6, @p6)`,
			id, p.Name, p.Description, spec, secrets, ts); err != nil {
			return mssqlErr(err)
		}
		out, err = s.getAuthProfile(ctx, tx, "id", id)
		return err
	})
	if err != nil {
		return model.AuthProfile{}, err
	}
	return out, nil
}

// UpdateAuthProfile replaces everything but ID and CreatedAt.
func (s *MSSQL) UpdateAuthProfile(ctx context.Context, p model.AuthProfile) (model.AuthProfile, error) {
	if !isUUID(p.ID) {
		return model.AuthProfile{}, ErrNotFound
	}
	spec, secrets, err := s.sealAuthProfile(p)
	if err != nil {
		return model.AuthProfile{}, err
	}
	var out model.AuthProfile
	err = msTx(ctx, s.db, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `UPDATE auth_profiles SET name = @p1, description = @p2, spec = @p3,
			secrets = @p4, updated_at = @p5 WHERE id = @p6`,
			p.Name, p.Description, spec, secrets, toMicros(now()), p.ID)
		if err != nil {
			return mssqlErr(err)
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return ErrNotFound
		}
		out, err = s.getAuthProfile(ctx, tx, "id", p.ID)
		return err
	})
	if err != nil {
		return model.AuthProfile{}, err
	}
	return out, nil
}

// DeleteAuthProfile removes a profile.
func (s *MSSQL) DeleteAuthProfile(ctx context.Context, id string) error {
	if !isUUID(id) {
		return ErrNotFound
	}
	return s.execOne(ctx, `DELETE FROM auth_profiles WHERE id = @p1`, id)
}
