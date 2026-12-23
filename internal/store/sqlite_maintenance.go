package store

import (
	"context"
	"fmt"
)

var _ Maintenance = (*SQLite)(nil)

// Kind reports KindSQLite.
func (s *SQLite) Kind() string { return KindSQLite }

// DatabaseSize returns page_count * page_size, the size of the main
// database file including free pages (the -wal file is not counted). An
// in-memory database has no file size.
func (s *SQLite) DatabaseSize(ctx context.Context) (int64, bool, error) {
	if s.memory {
		return 0, false, nil
	}
	var pages, pageSize int64
	if err := s.r.QueryRowContext(ctx, `PRAGMA page_count`).Scan(&pages); err != nil {
		return 0, false, sqliteErr(err)
	}
	if err := s.r.QueryRowContext(ctx, `PRAGMA page_size`).Scan(&pageSize); err != nil {
		return 0, false, sqliteErr(err)
	}
	return pages * pageSize, true, nil
}

// Reclaim runs the space reclaim step retention uses (see reclaim): a
// one-time VACUUM on a database created without incremental auto-vacuum,
// else an incremental vacuum.
func (s *SQLite) Reclaim(ctx context.Context) (bool, error) {
	if s.memory {
		return false, nil
	}
	if err := s.reclaim(ctx); err != nil {
		return false, fmt.Errorf("store: sqlite: %w", err)
	}
	return true, nil
}
