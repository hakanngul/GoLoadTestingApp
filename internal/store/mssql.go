package store

import (
	"context"
	"database/sql"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	mssql "github.com/microsoft/go-mssqldb"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
	"github.com/hakanngul/GoLoadTestingApp/internal/secret"
)

//go:embed migrations_mssql/*.sql
var mssqlMigrationFS embed.FS

// MSSQL is a Store backed by Microsoft SQL Server (2016 or newer, or Azure
// SQL) through github.com/microsoft/go-mssqldb (pure Go, no CGO).
//
// It follows the SQLite store closely: the same column encodings
// (timestamps as BIGINT microseconds, JSON as text) and the same queries,
// rewritten for T-SQL (@pN parameters, TOP / OFFSET-FETCH, OUTPUT instead of
// RETURNING, MERGE instead of ON CONFLICT). Tables are created in the
// login's default schema of the database named in the connection string.
type MSSQL struct {
	db  *sql.DB
	box *secret.Box // encrypts stored secrets (see SetSecretBox); nil = plain text
}

var _ Store = (*MSSQL)(nil)

// mssqlMigrationLock is the sp_getapplock resource that serialises schema
// migrations between masters starting at the same time.
const mssqlMigrationLock = "goload_schema_migrations"

// mssqlDeadlockRetries is how often a transaction chosen as a deadlock
// victim (error 1205) is retried before the error is returned.
const mssqlDeadlockRetries = 3

// NewMSSQL connects to dsn ("sqlserver://user:password@host:1433?database=goload"),
// verifies the connection and applies pending embedded migrations.
func NewMSSQL(ctx context.Context, dsn string) (*MSSQL, error) {
	db, err := sql.Open("sqlserver", dsn)
	if err != nil {
		return nil, fmt.Errorf("store: mssql: open: %w", err)
	}
	db.SetMaxOpenConns(16)
	db.SetMaxIdleConns(8)
	db.SetConnMaxIdleTime(5 * time.Minute)
	if err := db.PingContext(ctx); err != nil {
		db.Close()
		return nil, fmt.Errorf("store: mssql: connect: %w", err)
	}
	if err := migrateMSSQL(ctx, db); err != nil {
		db.Close()
		return nil, err
	}
	return &MSSQL{db: db}, nil
}

// Close releases every pooled connection.
func (s *MSSQL) Close() { s.db.Close() }

// ---- migrations ------------------------------------------------------------

// mssqlBatchSep matches a line holding only GO, the batch separator of
// SQL Server scripts.
var mssqlBatchSep = regexp.MustCompile(`(?im)^[ \t]*GO[ \t]*$`)

// splitMSSQLBatches splits a migration into its GO-separated batches,
// dropping empty ones.
func splitMSSQLBatches(script string) []string {
	var out []string
	for _, b := range mssqlBatchSep.Split(script, -1) {
		if strings.TrimSpace(stripSQLComments(b)) != "" {
			out = append(out, b)
		}
	}
	return out
}

// stripSQLComments removes "--" line comments (used only to detect empty
// batches).
func stripSQLComments(s string) string {
	var b strings.Builder
	for _, line := range strings.Split(s, "\n") {
		if i := strings.Index(line, "--"); i >= 0 {
			line = line[:i]
		}
		b.WriteString(line)
		b.WriteByte('\n')
	}
	return b.String()
}

// migrateMSSQL applies pending migrations in version order inside one
// transaction that holds an exclusive application lock, so masters starting
// at the same time cannot both apply one. DDL is transactional on SQL
// Server: a failed migration leaves nothing behind.
func migrateMSSQL(ctx context.Context, db *sql.DB) error {
	migs, err := loadMigrationsFrom(mssqlMigrationFS, "migrations_mssql")
	if err != nil {
		return err
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("store: mssql: migrate: begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // no-op after Commit

	if _, err := tx.ExecContext(ctx, `DECLARE @r INT;
		EXEC @r = sp_getapplock @Resource = @p1, @LockMode = N'Exclusive', @LockOwner = N'Transaction', @LockTimeout = 120000;
		IF @r < 0 THROW 50000, N'goload: could not take the schema migration lock', 1;`, mssqlMigrationLock); err != nil {
		return fmt.Errorf("store: mssql: migrate: lock: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `IF OBJECT_ID(N'schema_migrations', N'U') IS NULL
		CREATE TABLE schema_migrations (
			version    INT    NOT NULL CONSTRAINT schema_migrations_pk PRIMARY KEY,
			applied_at BIGINT NOT NULL
		);`); err != nil {
		return fmt.Errorf("store: mssql: migrate: create schema_migrations: %w", err)
	}
	applied := map[int]bool{}
	rows, err := tx.QueryContext(ctx, `SELECT version FROM schema_migrations`)
	if err != nil {
		return fmt.Errorf("store: mssql: migrate: list applied: %w", err)
	}
	for rows.Next() {
		var v int
		if err := rows.Scan(&v); err != nil {
			rows.Close()
			return fmt.Errorf("store: mssql: migrate: list applied: %w", err)
		}
		applied[v] = true
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return fmt.Errorf("store: mssql: migrate: list applied: %w", err)
	}
	for _, m := range migs {
		if applied[m.version] {
			continue
		}
		for i, batch := range splitMSSQLBatches(m.sql) {
			if _, err := tx.ExecContext(ctx, batch); err != nil {
				return fmt.Errorf("store: mssql: migrate: apply %s (batch %d): %w", m.name, i+1, err)
			}
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO schema_migrations (version, applied_at) VALUES (@p1, @p2)`,
			m.version, toMicros(now())); err != nil {
			return fmt.Errorf("store: mssql: migrate: record %s: %w", m.name, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("store: mssql: migrate: commit: %w", err)
	}
	return nil
}

// ---- helpers ---------------------------------------------------------------

// SQL Server error numbers the store translates.
const (
	mssqlErrUniqueConstraint = 2627 // violation of a PRIMARY KEY or UNIQUE constraint
	mssqlErrUniqueIndex      = 2601 // duplicate key row in a unique index
	mssqlErrConstraint       = 547  // FOREIGN KEY (or CHECK) constraint conflict
	mssqlErrDeadlock         = 1205 // chosen as deadlock victim
)

// mssqlErr translates driver errors into the package's sentinel errors: no
// rows -> ErrNotFound, unique violation -> ErrConflict and foreign-key
// violation (missing parent) -> ErrNotFound.
func mssqlErr(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if errors.Is(err, ErrNotFound) || errors.Is(err, ErrConflict) || errors.Is(err, ErrLastSuperadmin) {
		return err
	}
	var me mssql.Error
	if errors.As(err, &me) {
		switch me.Number {
		case mssqlErrUniqueConstraint, mssqlErrUniqueIndex:
			return fmt.Errorf("%w: %s", ErrConflict, me.Message)
		case mssqlErrConstraint:
			return fmt.Errorf("%w: %s", ErrNotFound, me.Message)
		}
	}
	return fmt.Errorf("store: %w", err)
}

func isMSSQLDeadlock(err error) bool {
	var me mssql.Error
	return errors.As(err, &me) && me.Number == mssqlErrDeadlock
}

// msTx runs fn in a transaction, committing on success. A transaction
// chosen as a deadlock victim is retried (fn must be safe to run again).
func msTx(ctx context.Context, db *sql.DB, fn func(tx *sql.Tx) error) error {
	for attempt := 0; ; attempt++ {
		err := msTxOnce(ctx, db, fn)
		if err == nil || attempt >= mssqlDeadlockRetries || !isMSSQLDeadlock(err) || ctx.Err() != nil {
			return err
		}
	}
}

func msTxOnce(ctx context.Context, db *sql.DB, fn func(tx *sql.Tx) error) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return mssqlErr(err)
	}
	if err := fn(tx); err != nil {
		_ = tx.Rollback()
		return err
	}
	return mssqlErr(tx.Commit())
}

// execOne runs a write that must affect at least one row (else
// ErrNotFound).
func (s *MSSQL) execOne(ctx context.Context, query string, args ...any) error {
	res, err := s.db.ExecContext(ctx, query, args...)
	if err != nil {
		return mssqlErr(err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// msRunRow receives one runs row. It reuses the SQLite row type (same
// column encodings) except for pinned, which is a BIT here.
type msRunRow struct {
	sqliteRunRow
	pinnedBit sql.NullBool
}

func (r *msRunRow) dest() []any {
	d := r.sqliteRunRow.dest()
	d[16] = &r.pinnedBit // the pinned column (see sqliteRunRow.dest)
	return d
}

// run converts a scanned row; ok is false when the row was all NULL.
func (r *msRunRow) run() (model.Run, bool, error) {
	r.sqliteRunRow.pinned = sql.NullInt64{Valid: r.pinnedBit.Valid}
	if r.pinnedBit.Bool {
		r.sqliteRunRow.pinned.Int64 = 1
	}
	return r.sqliteRunRow.run()
}

// mssqlRunCols are the runs columns in the order msRunRow scans, for
// alias r; mssqlRunOutputCols is the same list for an OUTPUT clause.
const (
	mssqlRunCols = `r.id, r.test_id, r.test_name, r.status, r.yaml, r.workers,
	r.started_at, r.finished_at, r.summary, r.thresholds, r.peak_cpu, r.warnings, r.error,
	r.label, r.notes, r.schedule_id, r.pinned, r.started_by, r.environment`
	mssqlRunOutputCols = `inserted.id, inserted.test_id, inserted.test_name, inserted.status, inserted.yaml, inserted.workers,
	inserted.started_at, inserted.finished_at, inserted.summary, inserted.thresholds, inserted.peak_cpu, inserted.warnings, inserted.error,
	inserted.label, inserted.notes, inserted.schedule_id, inserted.pinned, inserted.started_by, inserted.environment`
)

func scanMSSQLRuns(rows *sql.Rows) ([]model.Run, error) {
	defer rows.Close()
	out := []model.Run{}
	for rows.Next() {
		var rr msRunRow
		if err := rows.Scan(rr.dest()...); err != nil {
			return nil, mssqlErr(err)
		}
		r, _, err := rr.run()
		if err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		return nil, mssqlErr(err)
	}
	return out, nil
}

// mssqlTestCols selects the columns sqliteTestRow scans, for alias t; the
// files are aggregated as a JSON array ordered by name (NULL when none).
const mssqlTestCols = `t.id, t.name, t.yaml, t.created_at, t.updated_at, COALESCE(t.baseline_run_id, N''),
	(SELECT f.name, f.size FROM test_files f WHERE f.test_id = t.id ORDER BY f.name FOR JSON PATH)`

// ---- tests -----------------------------------------------------------------

// ListTests returns all tests, most recently updated first, each with its
// files and newest run, in a single query.
func (s *MSSQL) ListTests(ctx context.Context) ([]model.Test, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+mssqlTestCols+`, `+strings.ReplaceAll(mssqlRunCols, "r.", "lr.")+`
		FROM tests t
		OUTER APPLY (SELECT TOP 1 r.* FROM runs r WHERE r.test_id = t.id
			ORDER BY r.started_at DESC, r.id DESC) lr
		ORDER BY t.updated_at DESC, t.id DESC`)
	if err != nil {
		return nil, mssqlErr(err)
	}
	defer rows.Close()
	out := []model.Test{}
	for rows.Next() {
		var (
			tr sqliteTestRow
			rr msRunRow
		)
		if err := rows.Scan(append(tr.dest(), rr.dest()...)...); err != nil {
			return nil, mssqlErr(err)
		}
		t, err := tr.test()
		if err != nil {
			return nil, err
		}
		r, ok, err := rr.run()
		if err != nil {
			return nil, err
		}
		if ok {
			t.LastRun = &r
		}
		out = append(out, t)
	}
	if err := rows.Err(); err != nil {
		return nil, mssqlErr(err)
	}
	return out, nil
}

// GetTest returns one test with its file list (LastRun is not filled).
func (s *MSSQL) GetTest(ctx context.Context, id string) (model.Test, error) {
	if !isUUID(id) {
		return model.Test{}, ErrNotFound
	}
	return s.getTest(ctx, s.db, id)
}

func (s *MSSQL) getTest(ctx context.Context, q sqliteQuerier, id string) (model.Test, error) {
	var tr sqliteTestRow
	if err := q.QueryRowContext(ctx, `SELECT `+mssqlTestCols+` FROM tests t WHERE t.id = @p1`, id).
		Scan(tr.dest()...); err != nil {
		return model.Test{}, mssqlErr(err)
	}
	return tr.test()
}

// CreateTest stores a new test with a fresh ID and timestamps. A duplicate
// name yields ErrConflict.
func (s *MSSQL) CreateTest(ctx context.Context, t model.Test) (model.Test, error) {
	ts := now()
	out := model.Test{ID: newID(), Name: t.Name, YAML: t.YAML, Files: []model.FileInfo{}, CreatedAt: ts, UpdatedAt: ts}
	_, err := s.db.ExecContext(ctx, `INSERT INTO tests (id, name, yaml, created_at, updated_at) VALUES (@p1, @p2, @p3, @p4, @p5)`,
		out.ID, out.Name, out.YAML, toMicros(ts), toMicros(ts))
	if err != nil {
		return model.Test{}, mssqlErr(err)
	}
	return out, nil
}

// UpdateTest replaces the name and YAML of an existing test and bumps
// UpdatedAt.
func (s *MSSQL) UpdateTest(ctx context.Context, t model.Test) (model.Test, error) {
	if !isUUID(t.ID) {
		return model.Test{}, ErrNotFound
	}
	var out model.Test
	err := msTx(ctx, s.db, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `UPDATE tests SET name = @p1, yaml = @p2, updated_at = @p3 WHERE id = @p4`,
			t.Name, t.YAML, toMicros(now()), t.ID)
		if err != nil {
			return mssqlErr(err)
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return ErrNotFound
		}
		out, err = s.getTest(ctx, tx, t.ID)
		return err
	})
	if err != nil {
		return model.Test{}, err
	}
	return out, nil
}

// DeleteTest removes a test; files, runs (with metrics and error samples)
// and schedules go with it through ON DELETE CASCADE.
func (s *MSSQL) DeleteTest(ctx context.Context, id string) error {
	if !isUUID(id) {
		return ErrNotFound
	}
	return s.execOne(ctx, `DELETE FROM tests WHERE id = @p1`, id)
}

// ---- files -----------------------------------------------------------------

// PutFile creates or replaces a data file attached to a test.
func (s *MSSQL) PutFile(ctx context.Context, testID, name string, content []byte) error {
	if !isUUID(testID) {
		return ErrNotFound
	}
	if content == nil {
		content = []byte{}
	}
	_, err := s.db.ExecContext(ctx, `MERGE test_files WITH (HOLDLOCK) AS tgt
		USING (SELECT @p1 AS test_id, @p2 AS name) AS src
		ON tgt.test_id = src.test_id AND tgt.name = src.name
		WHEN MATCHED THEN UPDATE SET content = @p3, size = @p4
		WHEN NOT MATCHED THEN INSERT (test_id, name, content, size) VALUES (@p1, @p2, @p3, @p4);`,
		testID, name, content, int64(len(content)))
	return mssqlErr(err)
}

// GetFile returns a file's content.
func (s *MSSQL) GetFile(ctx context.Context, testID, name string) ([]byte, error) {
	if !isUUID(testID) {
		return nil, ErrNotFound
	}
	var content []byte
	if err := s.db.QueryRowContext(ctx, `SELECT content FROM test_files WHERE test_id = @p1 AND name = @p2`,
		testID, name).Scan(&content); err != nil {
		return nil, mssqlErr(err)
	}
	if content == nil {
		content = []byte{}
	}
	return content, nil
}

// DeleteFile removes a file from a test.
func (s *MSSQL) DeleteFile(ctx context.Context, testID, name string) error {
	if !isUUID(testID) {
		return ErrNotFound
	}
	return s.execOne(ctx, `DELETE FROM test_files WHERE test_id = @p1 AND name = @p2`, testID, name)
}

// ---- runs ------------------------------------------------------------------

// CreateRun stores a new run for an existing test. The store assigns the
// ID; StartedAt defaults to now, Status to queued and TestName to the
// test's current name. An unknown test yields ErrNotFound.
func (s *MSSQL) CreateRun(ctx context.Context, r model.Run) (model.Run, error) {
	if !isUUID(r.TestID) {
		return model.Run{}, ErrNotFound
	}
	a, err := sqliteRunArgs(r) // test_name .. error, same encoding as SQLite
	if err != nil {
		return model.Run{}, err
	}
	var rr msRunRow
	err = s.db.QueryRowContext(ctx, `
		INSERT INTO runs (id, test_id, test_name, status, yaml, workers, started_at, finished_at,
		                  summary, thresholds, peak_cpu, warnings, error, label, notes, schedule_id, started_by, environment)
		OUTPUT `+mssqlRunOutputCols+`
		SELECT @p1, t.id, COALESCE(NULLIF(@p2, N''), t.name), COALESCE(NULLIF(@p3, N''), N'queued'),
		       @p4, @p5, COALESCE(@p6, @p7), @p8, @p9, @p10, @p11, @p12, @p13, @p14, @p15, @p16, @p17, @p18
		FROM tests t WHERE t.id = @p19`,
		newID(), a[0], a[1], a[2], a[3], a[4], toMicros(now()), a[5], a[6], a[7], a[8], a[9], a[10],
		r.Label, r.Notes, r.ScheduleID, r.StartedBy, r.Environment, r.TestID).Scan(rr.dest()...)
	if err != nil {
		return model.Run{}, mssqlErr(err)
	}
	out, _, err := rr.run()
	return out, err
}

// UpdateRun replaces every field of an existing run except ID, TestID,
// Label and Notes. A zero StartedAt keeps the stored value.
func (s *MSSQL) UpdateRun(ctx context.Context, r model.Run) error {
	if !isUUID(r.ID) {
		return ErrNotFound
	}
	a, err := sqliteRunArgs(r)
	if err != nil {
		return err
	}
	return s.execOne(ctx, `
		UPDATE runs SET test_name = @p1, status = @p2, yaml = @p3, workers = @p4,
		       started_at = COALESCE(@p5, started_at), finished_at = @p6, summary = @p7,
		       thresholds = @p8, peak_cpu = @p9, warnings = @p10, error = @p11
		WHERE id = @p12`, append(a, r.ID)...)
}

// GetRun returns one run.
func (s *MSSQL) GetRun(ctx context.Context, id string) (model.Run, error) {
	if !isUUID(id) {
		return model.Run{}, ErrNotFound
	}
	var rr msRunRow
	if err := s.db.QueryRowContext(ctx, `SELECT `+mssqlRunCols+` FROM runs r WHERE r.id = @p1`, id).
		Scan(rr.dest()...); err != nil {
		return model.Run{}, mssqlErr(err)
	}
	out, _, err := rr.run()
	return out, err
}

// ListRuns returns runs newest first, optionally restricted to one test.
// A non-positive limit means 50.
func (s *MSSQL) ListRuns(ctx context.Context, f RunFilter) ([]model.Run, error) {
	limit := f.Limit
	if limit <= 0 {
		limit = defaultRunLimit
	}
	var (
		rows *sql.Rows
		err  error
	)
	switch {
	case f.TestID == "":
		rows, err = s.db.QueryContext(ctx, `SELECT TOP (@p1) `+mssqlRunCols+` FROM runs r
			ORDER BY r.started_at DESC, r.id DESC`, limit)
	case !isUUID(f.TestID):
		return []model.Run{}, nil
	default:
		rows, err = s.db.QueryContext(ctx, `SELECT TOP (@p2) `+mssqlRunCols+` FROM runs r WHERE r.test_id = @p1
			ORDER BY r.started_at DESC, r.id DESC`, f.TestID, limit)
	}
	if err != nil {
		return nil, mssqlErr(err)
	}
	return scanMSSQLRuns(rows)
}

// MarkInterrupted moves every queued or running run to error with msg and
// sets FinishedAt to now. It returns the number of runs changed.
func (s *MSSQL) MarkInterrupted(ctx context.Context, msg string) (int, error) {
	res, err := s.db.ExecContext(ctx, `UPDATE runs SET status = N'error', error = @p1, finished_at = @p2
		WHERE status IN (N'queued', N'running')`, msg, toMicros(now()))
	if err != nil {
		return 0, mssqlErr(err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return 0, mssqlErr(err)
	}
	return int(n), nil
}

// UpdateRunMeta sets label, notes and/or pinned (nil = unchanged).
func (s *MSSQL) UpdateRunMeta(ctx context.Context, id string, label, notes *string, pinned *bool) (model.Run, error) {
	if !isUUID(id) {
		return model.Run{}, ErrNotFound
	}
	var rr msRunRow
	err := s.db.QueryRowContext(ctx, `UPDATE runs SET label = COALESCE(@p1, label), notes = COALESCE(@p2, notes),
		pinned = COALESCE(@p3, pinned)
		OUTPUT `+mssqlRunOutputCols+`
		WHERE id = @p4`, label, notes, pinned, id).Scan(rr.dest()...)
	if err != nil {
		return model.Run{}, mssqlErr(err)
	}
	out, _, err := rr.run()
	return out, err
}

// DeleteRun removes a run; metrics and error samples cascade, and a test
// baseline pointing at it is cleared first (no foreign key does it here).
func (s *MSSQL) DeleteRun(ctx context.Context, id string) error {
	if !isUUID(id) {
		return ErrNotFound
	}
	return msTx(ctx, s.db, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `UPDATE tests SET baseline_run_id = NULL WHERE baseline_run_id = @p1`, id); err != nil {
			return mssqlErr(err)
		}
		res, err := tx.ExecContext(ctx, `DELETE FROM runs WHERE id = @p1`, id)
		if err != nil {
			return mssqlErr(err)
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return ErrNotFound
		}
		return nil
	})
}

// SetBaseline sets or clears a test's baseline run.
func (s *MSSQL) SetBaseline(ctx context.Context, testID, runID string) (model.Test, error) {
	if !isUUID(testID) {
		return model.Test{}, ErrNotFound
	}
	if runID != "" && !isUUID(runID) {
		return model.Test{}, ErrNotFound
	}
	var out model.Test
	err := msTx(ctx, s.db, func(tx *sql.Tx) error {
		var tid string
		if err := tx.QueryRowContext(ctx, `SELECT id FROM tests WITH (UPDLOCK) WHERE id = @p1`, testID).Scan(&tid); err != nil {
			return mssqlErr(err)
		}
		var baseline any // nil -> NULL
		if runID != "" {
			// The lock keeps a concurrent DeleteRun from removing the run
			// before the baseline points at it.
			var owner string
			if err := tx.QueryRowContext(ctx, `SELECT test_id FROM runs WITH (UPDLOCK, HOLDLOCK) WHERE id = @p1`, runID).
				Scan(&owner); err != nil {
				return mssqlErr(err)
			}
			if owner != testID {
				return fmt.Errorf("%w: run belongs to another test", ErrConflict)
			}
			baseline = runID
		}
		if _, err := tx.ExecContext(ctx, `UPDATE tests SET baseline_run_id = @p1 WHERE id = @p2`, baseline, testID); err != nil {
			return mssqlErr(err)
		}
		var err error
		out, err = s.getTest(ctx, tx, testID)
		return err
	})
	if err != nil {
		return model.Test{}, err
	}
	return out, nil
}

// RunsSince returns runs started at or after since, newest first, with
// summaries stripped of by_step.
func (s *MSSQL) RunsSince(ctx context.Context, since time.Time) ([]model.Run, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+mssqlRunCols+` FROM runs r WHERE r.started_at >= @p1
		ORDER BY r.started_at DESC, r.id DESC`, toMicros(since))
	if err != nil {
		return nil, mssqlErr(err)
	}
	runs, err := scanMSSQLRuns(rows)
	if err != nil {
		return nil, err
	}
	for i := range runs {
		if runs[i].Summary != nil {
			runs[i].Summary.ByStep = nil
		}
	}
	return runs, nil
}

// ---- metrics & error samples ------------------------------------------------

// AppendMetric stores one per-second point and its encoded snapshot. A
// point with the same T as an existing one replaces it. An unknown run
// yields ErrNotFound.
func (s *MSSQL) AppendMetric(ctx context.Context, runID string, pt model.MetricPoint, snapshot []byte) error {
	if !isUUID(runID) {
		return ErrNotFound
	}
	pt.T = normTime(pt.T)
	pj, err := json.Marshal(pt)
	if err != nil {
		return fmt.Errorf("store: encode metric point: %w", err)
	}
	if snapshot == nil {
		snapshot = []byte{}
	}
	_, err = s.db.ExecContext(ctx, `MERGE run_metrics WITH (HOLDLOCK) AS tgt
		USING (SELECT @p1 AS run_id, @p2 AS t) AS src
		ON tgt.run_id = src.run_id AND tgt.t = src.t
		WHEN MATCHED THEN UPDATE SET point = @p3, snapshot = @p4
		WHEN NOT MATCHED THEN INSERT (run_id, t, point, snapshot) VALUES (@p1, @p2, @p3, @p4);`,
		runID, toMicros(pt.T), string(pj), snapshot)
	return mssqlErr(err)
}

// ListMetrics returns a run's points ordered by T (empty for unknown runs).
func (s *MSSQL) ListMetrics(ctx context.Context, runID string) ([]model.MetricPoint, error) {
	pts, _, err := s.listMetrics(ctx, runID, false)
	return pts, err
}

// ListSnapshots returns a run's encoded snapshots ordered by T (one per
// stored point, empty for unknown runs).
func (s *MSSQL) ListSnapshots(ctx context.Context, runID string) ([][]byte, error) {
	out := [][]byte{}
	if !isUUID(runID) {
		return out, nil
	}
	rows, err := s.db.QueryContext(ctx, `SELECT snapshot FROM run_metrics WHERE run_id = @p1 ORDER BY t`, runID)
	if err != nil {
		return nil, mssqlErr(err)
	}
	defer rows.Close()
	for rows.Next() {
		var b []byte
		if err := rows.Scan(&b); err != nil {
			return nil, mssqlErr(err)
		}
		if b == nil {
			b = []byte{}
		}
		out = append(out, b)
	}
	if err := rows.Err(); err != nil {
		return nil, mssqlErr(err)
	}
	return out, nil
}

// ListMetricsWithSnapshots returns a run's points and snapshots, aligned.
func (s *MSSQL) ListMetricsWithSnapshots(ctx context.Context, runID string) ([]model.MetricPoint, [][]byte, error) {
	return s.listMetrics(ctx, runID, true)
}

func (s *MSSQL) listMetrics(ctx context.Context, runID string, withSnaps bool) ([]model.MetricPoint, [][]byte, error) {
	pts, snaps := []model.MetricPoint{}, [][]byte{}
	if !isUUID(runID) {
		return pts, snaps, nil
	}
	q := `SELECT t, point FROM run_metrics WHERE run_id = @p1 ORDER BY t`
	if withSnaps {
		q = `SELECT t, point, snapshot FROM run_metrics WHERE run_id = @p1 ORDER BY t`
	}
	rows, err := s.db.QueryContext(ctx, q, runID)
	if err != nil {
		return nil, nil, mssqlErr(err)
	}
	defer rows.Close()
	for rows.Next() {
		var (
			t  int64
			pj string
			b  []byte
			pt model.MetricPoint
		)
		dest := []any{&t, &pj}
		if withSnaps {
			dest = append(dest, &b)
		}
		if err := rows.Scan(dest...); err != nil {
			return nil, nil, mssqlErr(err)
		}
		if err := json.Unmarshal([]byte(pj), &pt); err != nil {
			return nil, nil, fmt.Errorf("store: decode metric point: %w", err)
		}
		pt.T = fromMicros(t)
		pts = append(pts, pt)
		if withSnaps {
			if b == nil {
				b = []byte{}
			}
			snaps = append(snaps, b)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, nil, mssqlErr(err)
	}
	return pts, snaps, nil
}

// AppendErrorSamples stores error samples for a run in one transaction.
// An empty slice is a no-op; an unknown run yields ErrNotFound.
func (s *MSSQL) AppendErrorSamples(ctx context.Context, runID string, samples []model.ErrorSample) error {
	if len(samples) == 0 {
		return nil
	}
	if !isUUID(runID) {
		return ErrNotFound
	}
	return msTx(ctx, s.db, func(tx *sql.Tx) error {
		for _, e := range samples {
			if _, err := tx.ExecContext(ctx, `INSERT INTO run_errors (run_id, t, step, status, message)
				VALUES (@p1, @p2, @p3, @p4, @p5)`, runID, toMicros(e.T), e.Step, e.Status, e.Message); err != nil {
				return mssqlErr(err)
			}
		}
		return nil
	})
}

// ListErrorSamples returns a run's error samples ordered by T, then
// insertion order (empty for unknown runs).
func (s *MSSQL) ListErrorSamples(ctx context.Context, runID string) ([]model.ErrorSample, error) {
	out := []model.ErrorSample{}
	if !isUUID(runID) {
		return out, nil
	}
	rows, err := s.db.QueryContext(ctx, `SELECT t, step, status, message FROM run_errors
		WHERE run_id = @p1 ORDER BY t, id`, runID)
	if err != nil {
		return nil, mssqlErr(err)
	}
	defer rows.Close()
	for rows.Next() {
		var (
			e model.ErrorSample
			t int64
		)
		if err := rows.Scan(&t, &e.Step, &e.Status, &e.Message); err != nil {
			return nil, mssqlErr(err)
		}
		e.T = fromMicros(t)
		out = append(out, e)
	}
	if err := rows.Err(); err != nil {
		return nil, mssqlErr(err)
	}
	return out, nil
}

// SetErrorGroups replaces a run's error groups (stored as JSON).
func (s *MSSQL) SetErrorGroups(ctx context.Context, runID string, groups []model.ErrorGroup) error {
	if !isUUID(runID) {
		return ErrNotFound
	}
	cp := make([]model.ErrorGroup, len(groups))
	for i, g := range groups {
		g.First, g.Last = normTime(g.First), normTime(g.Last)
		cp[i] = g
	}
	b, err := json.Marshal(cp)
	if err != nil {
		return fmt.Errorf("store: encode error groups: %w", err)
	}
	return s.execOne(ctx, `UPDATE runs SET error_groups = @p1 WHERE id = @p2`, string(b), runID)
}

// ListErrorGroups returns a run's stored error groups.
func (s *MSSQL) ListErrorGroups(ctx context.Context, runID string) ([]model.ErrorGroup, error) {
	if !isUUID(runID) {
		return nil, ErrNotFound
	}
	var b string
	if err := s.db.QueryRowContext(ctx, `SELECT COALESCE(error_groups, N'[]') FROM runs WHERE id = @p1`, runID).
		Scan(&b); err != nil {
		return nil, mssqlErr(err)
	}
	out := []model.ErrorGroup{}
	if err := json.Unmarshal([]byte(b), &out); err != nil {
		return nil, fmt.Errorf("store: decode error groups: %w", err)
	}
	if out == nil {
		out = []model.ErrorGroup{}
	}
	for i := range out {
		if !out[i].First.IsZero() {
			out[i].First = out[i].First.UTC()
		}
		if !out[i].Last.IsZero() {
			out[i].Last = out[i].Last.UTC()
		}
	}
	return out, nil
}
