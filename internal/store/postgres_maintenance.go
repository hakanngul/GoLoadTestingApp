package store

import "context"

var _ Maintenance = (*Postgres)(nil)

// Kind reports KindPostgres.
func (p *Postgres) Kind() string { return KindPostgres }

// DatabaseSize returns pg_database_size of the current database.
func (p *Postgres) DatabaseSize(ctx context.Context) (int64, bool, error) {
	var n int64
	if err := p.pool.QueryRow(ctx, `SELECT pg_database_size(current_database())`).Scan(&n); err != nil {
		return 0, false, mapErr(err)
	}
	return n, true, nil
}

// Reclaim does nothing: PostgreSQL's autovacuum reuses freed space and
// VACUUM FULL is left to the operator.
func (p *Postgres) Reclaim(ctx context.Context) (bool, error) { return false, ctx.Err() }
