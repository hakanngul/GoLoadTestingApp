package store

import (
	"context"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
)

// MaxAuditList is the most entries ListAudit returns.
const MaxAuditList = 500

// AuditStore keeps the audit log. Every Store in this package implements
// it; it is a separate interface so test doubles of Store need not.
type AuditStore interface {
	// AppendAudit stores e with a fresh ID and the current time (the ID
	// and At of e are ignored).
	AppendAudit(ctx context.Context, e model.AuditEntry) error
	// ListAudit returns the newest entries first: at most limit (1..
	// MaxAuditList; anything else means 100), after skipping offset.
	ListAudit(ctx context.Context, limit, offset int) ([]model.AuditEntry, error)
}

func auditLimit(n int) int {
	if n < 1 || n > MaxAuditList {
		return 100
	}
	return n
}
