package store

import (
	"context"
	"database/sql"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
)

var _ SettingsStore = (*SQLite)(nil)

const (
	sqliteListSettingsSQL = `SELECT key, value, updated_at, updated_by FROM settings ORDER BY key`

	sqliteUpsertSettingSQL = `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
	ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at,
	updated_by = excluded.updated_by`
)

// ListSettings returns every stored setting ordered by key.
func (s *SQLite) ListSettings(ctx context.Context) ([]model.Setting, error) {
	rows, err := s.r.QueryContext(ctx, sqliteListSettingsSQL)
	if err != nil {
		return nil, sqliteErr(err)
	}
	defer rows.Close()
	out := []model.Setting{}
	for rows.Next() {
		var (
			st model.Setting
			at int64
		)
		if err := rows.Scan(&st.Key, &st.Value, &at, &st.UpdatedBy); err != nil {
			return nil, sqliteErr(err)
		}
		st.UpdatedAt = fromMicros(at)
		out = append(out, st)
	}
	if err := rows.Err(); err != nil {
		return nil, sqliteErr(err)
	}
	return out, nil
}

// SetSettings upserts every pair in one transaction.
func (s *SQLite) SetSettings(ctx context.Context, by string, kv map[string]string) error {
	if len(kv) == 0 {
		return nil
	}
	ts := toMicros(now())
	return sqliteTx(ctx, s.w, func(tx *sql.Tx) error {
		for k, v := range kv {
			if _, err := tx.ExecContext(ctx, sqliteUpsertSettingSQL, k, v, ts, by); err != nil {
				return sqliteErr(err)
			}
		}
		return nil
	})
}
