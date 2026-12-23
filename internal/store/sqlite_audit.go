package store

import (
	"context"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
)

var _ AuditStore = (*SQLite)(nil)

const (
	sqliteAppendAuditSQL = `INSERT INTO audit_log (id, at, actor, action, target, detail) VALUES (?, ?, ?, ?, ?, ?)`

	sqliteListAuditSQL = `SELECT id, at, actor, action, target, detail FROM audit_log
	ORDER BY at DESC, id DESC LIMIT ? OFFSET ?`
)

// AppendAudit stores one entry.
func (s *SQLite) AppendAudit(ctx context.Context, e model.AuditEntry) error {
	_, err := s.w.ExecContext(ctx, sqliteAppendAuditSQL, newID(), toMicros(now()), e.Actor, e.Action, e.Target, e.Detail)
	return sqliteErr(err)
}

// ListAudit returns the newest entries first.
func (s *SQLite) ListAudit(ctx context.Context, limit, offset int) ([]model.AuditEntry, error) {
	if offset < 0 {
		offset = 0
	}
	rows, err := s.r.QueryContext(ctx, sqliteListAuditSQL, auditLimit(limit), offset)
	if err != nil {
		return nil, sqliteErr(err)
	}
	defer rows.Close()
	out := []model.AuditEntry{}
	for rows.Next() {
		var (
			e  model.AuditEntry
			at int64
		)
		if err := rows.Scan(&e.ID, &at, &e.Actor, &e.Action, &e.Target, &e.Detail); err != nil {
			return nil, sqliteErr(err)
		}
		e.At = fromMicros(at)
		out = append(out, e)
	}
	if err := rows.Err(); err != nil {
		return nil, sqliteErr(err)
	}
	return out, nil
}
