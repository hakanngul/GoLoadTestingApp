package store

import "context"

var _ Maintenance = (*Memory)(nil)

// Kind reports KindMemory.
func (m *Memory) Kind() string { return KindMemory }

// DatabaseSize is unknown for the in-memory store.
func (m *Memory) DatabaseSize(ctx context.Context) (int64, bool, error) {
	return 0, false, ctx.Err()
}

// Reclaim does nothing: freed memory goes back to the Go runtime.
func (m *Memory) Reclaim(ctx context.Context) (bool, error) { return false, ctx.Err() }
