package store

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
)

var (
	_ SettingsStore = (*Postgres)(nil)
	_ AuditStore    = (*Postgres)(nil)
)

const (
	pgListSettingsSQL = `SELECT key, value, updated_at, updated_by FROM settings ORDER BY key`

	pgUpsertSettingSQL = `INSERT INTO settings (key, value, updated_at, updated_by) VALUES ($1, $2, $3, $4)
	ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at,
	updated_by = excluded.updated_by`

	pgAppendAuditSQL = `INSERT INTO audit_log (id, at, actor, action, target, detail) VALUES ($1, $2, $3, $4, $5, $6)`

	pgListAuditSQL = `SELECT id::text, at, actor, action, target, detail FROM audit_log
	ORDER BY at DESC, id DESC LIMIT $1 OFFSET $2`
)

// ListSettings returns every stored setting ordered by key.
func (p *Postgres) ListSettings(ctx context.Context) ([]model.Setting, error) {
	rows, err := p.pool.Query(ctx, pgListSettingsSQL)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()
	out := []model.Setting{}
	for rows.Next() {
		var st model.Setting
		var at time.Time
		if err := rows.Scan(&st.Key, &st.Value, &at, &st.UpdatedBy); err != nil {
			return nil, mapErr(err)
		}
		st.UpdatedAt = at.UTC()
		out = append(out, st)
	}
	return out, mapErr(rows.Err())
}

// SetSettings upserts every pair in one transaction.
func (p *Postgres) SetSettings(ctx context.Context, by string, kv map[string]string) error {
	if len(kv) == 0 {
		return nil
	}
	ts := now()
	return pgx.BeginFunc(ctx, p.pool, func(tx pgx.Tx) error {
		for k, v := range kv {
			if _, err := tx.Exec(ctx, pgUpsertSettingSQL, k, v, ts, by); err != nil {
				return mapErr(err)
			}
		}
		return nil
	})
}

// AppendAudit stores one entry.
func (p *Postgres) AppendAudit(ctx context.Context, e model.AuditEntry) error {
	_, err := p.pool.Exec(ctx, pgAppendAuditSQL, newID(), now(), e.Actor, e.Action, e.Target, e.Detail)
	return mapErr(err)
}

// ListAudit returns the newest entries first.
func (p *Postgres) ListAudit(ctx context.Context, limit, offset int) ([]model.AuditEntry, error) {
	if offset < 0 {
		offset = 0
	}
	rows, err := p.pool.Query(ctx, pgListAuditSQL, auditLimit(limit), offset)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()
	out := []model.AuditEntry{}
	for rows.Next() {
		var e model.AuditEntry
		var at time.Time
		if err := rows.Scan(&e.ID, &at, &e.Actor, &e.Action, &e.Target, &e.Detail); err != nil {
			return nil, mapErr(err)
		}
		e.At = at.UTC()
		out = append(out, e)
	}
	return out, mapErr(rows.Err())
}
