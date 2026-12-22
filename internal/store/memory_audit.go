package store

import (
	"context"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
)

var _ AuditStore = (*Memory)(nil)

// AppendAudit stores one entry.
func (m *Memory) AppendAudit(ctx context.Context, e model.AuditEntry) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	e.ID, e.At = newID(), now()
	m.audit = append(m.audit, e)
	return nil
}

// ListAudit returns the newest entries first.
func (m *Memory) ListAudit(ctx context.Context, limit, offset int) ([]model.AuditEntry, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	if offset < 0 {
		offset = 0
	}
	limit = auditLimit(limit)
	out := []model.AuditEntry{}
	for i := len(m.audit) - 1 - offset; i >= 0 && len(out) < limit; i-- {
		out = append(out, m.audit[i])
	}
	return out, nil
}
