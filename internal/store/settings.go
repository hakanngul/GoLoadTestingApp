package store

import (
	"context"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
)

// SettingsStore keeps instance-wide application settings as key/value
// pairs. Every Store in this package implements it; it is a separate
// interface so test doubles of Store need not. The store does not
// interpret keys or values; the API layer validates them.
type SettingsStore interface {
	// ListSettings returns every stored setting ordered by key (empty,
	// never nil, if none).
	ListSettings(ctx context.Context) ([]model.Setting, error)
	// SetSettings upserts every pair in one transaction, stamping the same
	// UpdatedAt and UpdatedBy on all of them.
	SetSettings(ctx context.Context, by string, kv map[string]string) error
}
