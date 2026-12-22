package store

import (
	"context"
	"database/sql"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
)

var _ SuiteStore = (*MSSQL)(nil)

const (
	mssqlSuiteCols = `id, name, description, mode, stop_on_failure, gap_ms, items, created_at, updated_at`

	mssqlSuiteRunCols = `id, suite_id, suite_name, status, mode, stop_on_failure, gap_ms, label,
	started_at, finished_at, items, error, started_by`
)

func scanMSSQLSuite(sc interface{ Scan(...any) error }) (model.Suite, error) {
	var (
		s                model.Suite
		mode, items      string
		created, updated int64
	)
	if err := sc.Scan(&s.ID, &s.Name, &s.Description, &mode, &s.StopOnFailure, &s.GapMs, &items, &created, &updated); err != nil {
		return model.Suite{}, mssqlErr(err)
	}
	var err error
	if s.Items, err = decodeSuiteItems(items); err != nil {
		return model.Suite{}, err
	}
	s.Mode = model.SuiteMode(mode)
	s.CreatedAt = fromMicros(created)
	s.UpdatedAt = fromMicros(updated)
	return s, nil
}

func scanMSSQLSuiteRun(sc interface{ Scan(...any) error }) (model.SuiteRun, error) {
	var (
		r                   model.SuiteRun
		status, mode, items string
		started             int64
		finished            sql.NullInt64
	)
	if err := sc.Scan(&r.ID, &r.SuiteID, &r.SuiteName, &status, &mode, &r.StopOnFailure, &r.GapMs, &r.Label,
		&started, &finished, &items, &r.Error, &r.StartedBy); err != nil {
		return model.SuiteRun{}, mssqlErr(err)
	}
	var err error
	if r.Items, err = decodeSuiteRunItems(items); err != nil {
		return model.SuiteRun{}, err
	}
	r.Status = model.RunStatus(status)
	r.Mode = model.SuiteMode(mode)
	r.StartedAt = fromMicros(started)
	if finished.Valid {
		t := fromMicros(finished.Int64)
		r.FinishedAt = &t
	}
	return r, nil
}

// ListSuites returns every suite in name order.
func (s *MSSQL) ListSuites(ctx context.Context) ([]model.Suite, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+mssqlSuiteCols+` FROM suites ORDER BY name, id`)
	if err != nil {
		return nil, mssqlErr(err)
	}
	defer rows.Close()
	out := []model.Suite{}
	for rows.Next() {
		su, err := scanMSSQLSuite(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, su)
	}
	return out, mssqlErr(rows.Err())
}

// GetSuite returns one suite.
func (s *MSSQL) GetSuite(ctx context.Context, id string) (model.Suite, error) {
	if !isUUID(id) {
		return model.Suite{}, ErrNotFound
	}
	return scanMSSQLSuite(s.db.QueryRowContext(ctx, `SELECT `+mssqlSuiteCols+` FROM suites WHERE id = @p1`, id))
}

// CreateSuite stores a new suite.
func (s *MSSQL) CreateSuite(ctx context.Context, su model.Suite) (model.Suite, error) {
	items, err := encodeSuiteItems(su.Items)
	if err != nil {
		return model.Suite{}, err
	}
	id, ts := newID(), toMicros(now())
	var out model.Suite
	err = msTx(ctx, s.db, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO suites (id, name, description, mode, stop_on_failure, gap_ms, items,
			created_at, updated_at) VALUES (@p1, @p2, @p3, @p4, @p5, @p6, @p7, @p8, @p9)`,
			id, su.Name, su.Description, string(su.Mode), su.StopOnFailure, su.GapMs, items, ts, ts); err != nil {
			return mssqlErr(err)
		}
		out, err = scanMSSQLSuite(tx.QueryRowContext(ctx, `SELECT `+mssqlSuiteCols+` FROM suites WHERE id = @p1`, id))
		return err
	})
	return out, err
}

// UpdateSuite replaces a suite's definition.
func (s *MSSQL) UpdateSuite(ctx context.Context, su model.Suite) (model.Suite, error) {
	if !isUUID(su.ID) {
		return model.Suite{}, ErrNotFound
	}
	items, err := encodeSuiteItems(su.Items)
	if err != nil {
		return model.Suite{}, err
	}
	var out model.Suite
	err = msTx(ctx, s.db, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `UPDATE suites SET name = @p1, description = @p2, mode = @p3, stop_on_failure = @p4,
			gap_ms = @p5, items = @p6, updated_at = @p7 WHERE id = @p8`,
			su.Name, su.Description, string(su.Mode), su.StopOnFailure, su.GapMs, items, toMicros(now()), su.ID)
		if err != nil {
			return mssqlErr(err)
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return ErrNotFound
		}
		out, err = scanMSSQLSuite(tx.QueryRowContext(ctx, `SELECT `+mssqlSuiteCols+` FROM suites WHERE id = @p1`, su.ID))
		return err
	})
	return out, err
}

// DeleteSuite removes a suite and its suite runs.
func (s *MSSQL) DeleteSuite(ctx context.Context, id string) error {
	if !isUUID(id) {
		return ErrNotFound
	}
	return s.execOne(ctx, `DELETE FROM suites WHERE id = @p1`, id)
}

// CreateSuiteRun stores a new suite run.
func (s *MSSQL) CreateSuiteRun(ctx context.Context, r model.SuiteRun) (model.SuiteRun, error) {
	if !isUUID(r.SuiteID) {
		return model.SuiteRun{}, ErrNotFound
	}
	items, err := encodeSuiteRunItems(r.Items)
	if err != nil {
		return model.SuiteRun{}, err
	}
	id := newID()
	var out model.SuiteRun
	err = msTx(ctx, s.db, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO suite_runs (id, suite_id, suite_name, status, mode, stop_on_failure,
			gap_ms, label, started_at, finished_at, items, error, started_by)
			VALUES (@p1, @p2, @p3, @p4, @p5, @p6, @p7, @p8, @p9, @p10, @p11, @p12, @p13)`,
			id, r.SuiteID, r.SuiteName, string(r.Status), string(r.Mode), r.StopOnFailure, r.GapMs, r.Label,
			toMicros(r.StartedAt), optMicros(r.FinishedAt), items, r.Error, r.StartedBy); err != nil {
			return mssqlErr(err)
		}
		out, err = scanMSSQLSuiteRun(tx.QueryRowContext(ctx, `SELECT `+mssqlSuiteRunCols+` FROM suite_runs WHERE id = @p1`, id))
		return err
	})
	return out, err
}

// UpdateSuiteRun replaces the mutable fields of a suite run.
func (s *MSSQL) UpdateSuiteRun(ctx context.Context, r model.SuiteRun) error {
	if !isUUID(r.ID) {
		return ErrNotFound
	}
	items, err := encodeSuiteRunItems(r.Items)
	if err != nil {
		return err
	}
	return s.execOne(ctx, `UPDATE suite_runs SET status = @p1, finished_at = @p2, items = @p3, error = @p4 WHERE id = @p5`,
		string(r.Status), optMicros(r.FinishedAt), items, r.Error, r.ID)
}

// GetSuiteRun returns one suite run.
func (s *MSSQL) GetSuiteRun(ctx context.Context, id string) (model.SuiteRun, error) {
	if !isUUID(id) {
		return model.SuiteRun{}, ErrNotFound
	}
	return scanMSSQLSuiteRun(s.db.QueryRowContext(ctx, `SELECT `+mssqlSuiteRunCols+` FROM suite_runs WHERE id = @p1`, id))
}

// ListSuiteRuns returns suite runs newest first.
func (s *MSSQL) ListSuiteRuns(ctx context.Context, f SuiteRunFilter) ([]model.SuiteRun, error) {
	if f.SuiteID != "" && !isUUID(f.SuiteID) {
		return []model.SuiteRun{}, nil
	}
	rows, err := s.db.QueryContext(ctx, `SELECT TOP (@p3) `+mssqlSuiteRunCols+` FROM suite_runs
		WHERE (@p1 = N'' OR suite_id = @p1) AND (@p2 = 0 OR status IN (N'queued', N'running'))
		ORDER BY started_at DESC, id DESC`, f.SuiteID, boolInt(f.Active), suiteRunLimit(f))
	if err != nil {
		return nil, mssqlErr(err)
	}
	defer rows.Close()
	out := []model.SuiteRun{}
	for rows.Next() {
		r, err := scanMSSQLSuiteRun(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, mssqlErr(rows.Err())
}

// DeleteSuiteRun removes one suite run.
func (s *MSSQL) DeleteSuiteRun(ctx context.Context, id string) error {
	if !isUUID(id) {
		return ErrNotFound
	}
	return s.execOne(ctx, `DELETE FROM suite_runs WHERE id = @p1`, id)
}
