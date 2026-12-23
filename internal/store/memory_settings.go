package store

import (
	"context"
	"slices"
	"strings"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
)

var _ SettingsStore = (*Memory)(nil)

// ListSettings returns every stored setting ordered by key.
func (m *Memory) ListSettings(ctx context.Context) ([]model.Setting, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]model.Setting, 0, len(m.settings))
	for _, s := range m.settings {
		out = append(out, s)
	}
	slices.SortFunc(out, func(a, b model.Setting) int { return strings.Compare(a.Key, b.Key) })
	return out, nil
}

// SetSettings upserts every pair.
func (m *Memory) SetSettings(ctx context.Context, by string, kv map[string]string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	ts := now()
	for k, v := range kv {
		m.settings[k] = model.Setting{Key: k, Value: v, UpdatedAt: ts, UpdatedBy: by}
	}
	return nil
}
