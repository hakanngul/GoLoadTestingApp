package store

import (
	"context"

	"github.com/jackc/pgx/v5"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
)

var _ AuthProfileStore = (*Postgres)(nil)

// Auth profile queries (the column list matches scanAuthProfile).
const (
	pgGetAuthProfileSQL = `SELECT id::text, name, description, spec, secrets, created_at, updated_at
	FROM auth_profiles WHERE id = $1`

	pgGetAuthProfileByNameSQL = `SELECT id::text, name, description, spec, secrets, created_at, updated_at
	FROM auth_profiles WHERE name = $1`

	pgListAuthProfilesSQL = `SELECT id::text, name, description, spec, secrets, created_at, updated_at
	FROM auth_profiles ORDER BY name, id`

	pgCreateAuthProfileSQL = `INSERT INTO auth_profiles (id, name, description, spec, secrets, created_at, updated_at)
	VALUES ($1, $2, $3, $4, $5, $6, $6)`

	pgUpdateAuthProfileSQL = `UPDATE auth_profiles SET name = $2, description = $3, spec = $4, secrets = $5,
	updated_at = $6 WHERE id = $1`

	pgDeleteAuthProfileSQL = `DELETE FROM auth_profiles WHERE id = $1`
)

func (p *Postgres) scanAuthProfile(row pgx.Row) (model.AuthProfile, error) {
	var r authProfileRow
	if err := row.Scan(&r.id, &r.name, &r.description, &r.spec, &r.secrets, &r.created, &r.updated); err != nil {
		return model.AuthProfile{}, mapErr(err)
	}
	r.created, r.updated = r.created.UTC(), r.updated.UTC()
	return r.profile(p.box)
}

func (p *Postgres) getAuthProfile(ctx context.Context, q interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}, query, arg string) (model.AuthProfile, error) {
	return p.scanAuthProfile(q.QueryRow(ctx, query, arg))
}

// ListAuthProfiles returns every profile, name order.
func (p *Postgres) ListAuthProfiles(ctx context.Context) ([]model.AuthProfile, error) {
	rows, err := p.pool.Query(ctx, pgListAuthProfilesSQL)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()
	out := []model.AuthProfile{}
	for rows.Next() {
		ap, err := p.scanAuthProfile(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, ap)
	}
	if err := rows.Err(); err != nil {
		return nil, mapErr(err)
	}
	return out, nil
}

// GetAuthProfile returns one profile.
func (p *Postgres) GetAuthProfile(ctx context.Context, id string) (model.AuthProfile, error) {
	if !isUUID(id) {
		return model.AuthProfile{}, ErrNotFound
	}
	return p.getAuthProfile(ctx, p.pool, pgGetAuthProfileSQL, id)
}

// GetAuthProfileByName looks a profile up by its exact name.
func (p *Postgres) GetAuthProfileByName(ctx context.Context, name string) (model.AuthProfile, error) {
	return p.getAuthProfile(ctx, p.pool, pgGetAuthProfileByNameSQL, name)
}

// sealAuthProfile returns the spec and the (sealed) secrets column values.
func (p *Postgres) sealAuthProfile(ap model.AuthProfile) (spec, secrets string, err error) {
	spec, secrets, err = splitAuthProfile(ap)
	if err != nil {
		return "", "", err
	}
	secrets, err = sealAuthSecrets(p.box, secrets)
	return spec, secrets, err
}

// CreateAuthProfile stores a new profile.
func (p *Postgres) CreateAuthProfile(ctx context.Context, ap model.AuthProfile) (model.AuthProfile, error) {
	spec, secrets, err := p.sealAuthProfile(ap)
	if err != nil {
		return model.AuthProfile{}, err
	}
	id := newID()
	var out model.AuthProfile
	err = pgx.BeginFunc(ctx, p.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, pgCreateAuthProfileSQL,
			id, ap.Name, ap.Description, spec, secrets, now()); err != nil {
			return mapErr(err)
		}
		out, err = p.getAuthProfile(ctx, tx, pgGetAuthProfileSQL, id)
		return err
	})
	if err != nil {
		return model.AuthProfile{}, err
	}
	return out, nil
}

// UpdateAuthProfile replaces everything but ID and CreatedAt.
func (p *Postgres) UpdateAuthProfile(ctx context.Context, ap model.AuthProfile) (model.AuthProfile, error) {
	if !isUUID(ap.ID) {
		return model.AuthProfile{}, ErrNotFound
	}
	spec, secrets, err := p.sealAuthProfile(ap)
	if err != nil {
		return model.AuthProfile{}, err
	}
	var out model.AuthProfile
	err = pgx.BeginFunc(ctx, p.pool, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, pgUpdateAuthProfileSQL,
			ap.ID, ap.Name, ap.Description, spec, secrets, now())
		if err != nil {
			return mapErr(err)
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		out, err = p.getAuthProfile(ctx, tx, pgGetAuthProfileSQL, ap.ID)
		return err
	})
	if err != nil {
		return model.AuthProfile{}, err
	}
	return out, nil
}

// DeleteAuthProfile removes a profile.
func (p *Postgres) DeleteAuthProfile(ctx context.Context, id string) error {
	if !isUUID(id) {
		return ErrNotFound
	}
	tag, err := p.pool.Exec(ctx, pgDeleteAuthProfileSQL, id)
	if err != nil {
		return mapErr(err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}
