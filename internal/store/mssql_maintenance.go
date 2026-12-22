package store

import "context"

var _ Maintenance = (*MSSQL)(nil)

// Kind reports KindSQLServer.
func (s *MSSQL) Kind() string { return KindSQLServer }

// DatabaseSize returns the size of the current database's data and log
// files (sys.database_files counts 8 KiB pages).
func (s *MSSQL) DatabaseSize(ctx context.Context) (int64, bool, error) {
	var n int64
	if err := s.db.QueryRowContext(ctx, `SELECT CAST(SUM(CAST(size AS BIGINT)) * 8192 AS BIGINT) FROM sys.database_files`).Scan(&n); err != nil {
		return 0, false, mssqlErr(err)
	}
	return n, true, nil
}

// Reclaim does nothing: SQL Server reuses freed space by itself.
func (s *MSSQL) Reclaim(ctx context.Context) (bool, error) { return false, ctx.Err() }
