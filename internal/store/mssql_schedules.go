package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
)

var _ ScheduleStore = (*MSSQL)(nil)

// mssqlScheduleSelect selects the columns mssqlScheduleRow scans.
const mssqlScheduleSelect = `SELECT s.id, COALESCE(s.test_id, N''), COALESCE(s.suite_id, N''), COALESCE(t.name, N''), COALESCE(su.name, N''),
	s.name, s.enabled, s.kind, s.run_at_local, s.cron, s.timezone, s.load_override, s.workers, s.label, s.notes, s.overlap, s.queue_timeout_ms,
	s.created_at, s.updated_at, s.next_run_at, s.last_run_at, s.last_run_id, s.last_status, s.last_message
	FROM schedules s LEFT JOIN tests t ON t.id = s.test_id LEFT JOIN suites su ON su.id = s.suite_id`

// mssqlScheduleRow receives one schedules row (mssqlScheduleSelect).
type mssqlScheduleRow struct {
	s                              model.Schedule
	enabled                        bool
	load                           sql.NullString
	created, updated               int64
	nextRunAt, lastRunAt           sql.NullInt64
	kind, overlap, testNm, suiteNm string
}

func (r *mssqlScheduleRow) dest() []any {
	s := &r.s
	return []any{&s.ID, &s.TestID, &s.SuiteID, &r.testNm, &r.suiteNm, &s.Name, &r.enabled, &r.kind, &s.At, &s.Cron,
		&s.Timezone, &r.load, &s.Workers, &s.Label, &s.Notes, &r.overlap, &s.QueueTimeoutMs,
		&r.created, &r.updated, &r.nextRunAt, &r.lastRunAt, &s.LastRunID, &s.LastStatus, &s.LastMessage}
}

func (r *mssqlScheduleRow) schedule() (model.Schedule, error) {
	out := r.s
	out.TestName = r.testNm
	out.SuiteName = r.suiteNm
	out.Enabled = r.enabled
	out.Kind = model.ScheduleKind(r.kind)
	out.Overlap = model.OverlapPolicy(r.overlap)
	out.CreatedAt = fromMicros(r.created)
	out.UpdatedAt = fromMicros(r.updated)
	if r.nextRunAt.Valid {
		t := fromMicros(r.nextRunAt.Int64)
		out.NextRunAt = &t
	}
	if r.lastRunAt.Valid {
		t := fromMicros(r.lastRunAt.Int64)
		out.LastRunAt = &t
	}
	if r.load.Valid && r.load.String != "" && r.load.String != "null" {
		out.Load = new(model.LoadOverride)
		if err := json.Unmarshal([]byte(r.load.String), out.Load); err != nil {
			return model.Schedule{}, fmt.Errorf("store: decode schedule load: %w", err)
		}
	}
	return out, nil
}

func (s *MSSQL) getSchedule(ctx context.Context, q sqliteQuerier, id string) (model.Schedule, error) {
	var r mssqlScheduleRow
	if err := q.QueryRowContext(ctx, mssqlScheduleSelect+` WHERE s.id = @p1`, id).Scan(r.dest()...); err != nil {
		return model.Schedule{}, mssqlErr(err)
	}
	return r.schedule()
}

// ListSchedules returns schedules oldest created first (one test's when
// testID != "").
func (s *MSSQL) ListSchedules(ctx context.Context, testID string) ([]model.Schedule, error) {
	var (
		rows *sql.Rows
		err  error
	)
	switch {
	case testID == "":
		rows, err = s.db.QueryContext(ctx, mssqlScheduleSelect+` ORDER BY s.created_at, s.id`)
	case !isUUID(testID):
		return []model.Schedule{}, nil
	default:
		rows, err = s.db.QueryContext(ctx, mssqlScheduleSelect+` WHERE s.test_id = @p1 ORDER BY s.created_at, s.id`, testID)
	}
	if err != nil {
		return nil, mssqlErr(err)
	}
	defer rows.Close()
	out := []model.Schedule{}
	for rows.Next() {
		var r mssqlScheduleRow
		if err := rows.Scan(r.dest()...); err != nil {
			return nil, mssqlErr(err)
		}
		sc, err := r.schedule()
		if err != nil {
			return nil, err
		}
		out = append(out, sc)
	}
	if err := rows.Err(); err != nil {
		return nil, mssqlErr(err)
	}
	return out, nil
}

// GetSchedule returns one schedule.
func (s *MSSQL) GetSchedule(ctx context.Context, id string) (model.Schedule, error) {
	if !isUUID(id) {
		return model.Schedule{}, ErrNotFound
	}
	return s.getSchedule(ctx, s.db, id)
}

// CreateSchedule stores a new schedule for an existing test or suite.
func (s *MSSQL) CreateSchedule(ctx context.Context, sc model.Schedule) (model.Schedule, error) {
	if !scheduleTargetOK(sc) {
		return model.Schedule{}, ErrNotFound
	}
	load, err := encodeLoad(sc.Load)
	if err != nil {
		return model.Schedule{}, err
	}
	id, ts := newID(), toMicros(now())
	var out model.Schedule
	err = msTx(ctx, s.db, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO schedules (id, test_id, suite_id, name, enabled, kind, run_at_local, cron,
			timezone, load_override, workers, label, notes, overlap, queue_timeout_ms,
			created_at, updated_at, next_run_at)
			VALUES (@p1, NULLIF(@p2, N''), NULLIF(@p3, N''), @p4, @p5, @p6, @p7, @p8, @p9, @p10, @p11, @p12, @p13, @p14, @p15, @p16, @p17, @p18)`,
			id, sc.TestID, sc.SuiteID, sc.Name, sc.Enabled, string(sc.Kind), sc.At, sc.Cron,
			sc.Timezone, load, sc.Workers, sc.Label, sc.Notes, string(sc.Overlap), sc.QueueTimeoutMs,
			ts, ts, optMicros(sc.NextRunAt)); err != nil {
			return mssqlErr(err)
		}
		out, err = s.getSchedule(ctx, tx, id)
		return err
	})
	if err != nil {
		return model.Schedule{}, err
	}
	return out, nil
}

// UpdateSchedule replaces the spec, Enabled and NextRunAt of a schedule.
func (s *MSSQL) UpdateSchedule(ctx context.Context, sc model.Schedule) (model.Schedule, error) {
	if !isUUID(sc.ID) || !scheduleTargetOK(sc) {
		return model.Schedule{}, ErrNotFound
	}
	load, err := encodeLoad(sc.Load)
	if err != nil {
		return model.Schedule{}, err
	}
	var out model.Schedule
	err = msTx(ctx, s.db, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `UPDATE schedules SET test_id = NULLIF(@p1, N''), suite_id = NULLIF(@p2, N''),
			name = @p3, enabled = @p4, kind = @p5, run_at_local = @p6, cron = @p7, timezone = @p8, load_override = @p9,
			workers = @p10, label = @p11, notes = @p12, overlap = @p13, queue_timeout_ms = @p14, updated_at = @p15,
			next_run_at = @p16
			WHERE id = @p17`,
			sc.TestID, sc.SuiteID, sc.Name, sc.Enabled, string(sc.Kind), sc.At, sc.Cron, sc.Timezone,
			load, sc.Workers, sc.Label, sc.Notes, string(sc.Overlap), sc.QueueTimeoutMs,
			toMicros(now()), optMicros(sc.NextRunAt), sc.ID)
		if err != nil {
			return mssqlErr(err)
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return ErrNotFound
		}
		out, err = s.getSchedule(ctx, tx, sc.ID)
		return err
	})
	if err != nil {
		return model.Schedule{}, err
	}
	return out, nil
}

// DeleteSchedule removes a schedule (runs it started keep schedule_id).
func (s *MSSQL) DeleteSchedule(ctx context.Context, id string) error {
	if !isUUID(id) {
		return ErrNotFound
	}
	return s.execOne(ctx, `DELETE FROM schedules WHERE id = @p1`, id)
}

// AdvanceSchedule records an occurrence if the schedule is still enabled
// and due at due (compare and set); see ScheduleStore.
func (s *MSSQL) AdvanceSchedule(ctx context.Context, id string, due time.Time, a ScheduleAdvance) (model.Schedule, error) {
	if !isUUID(id) {
		return model.Schedule{}, ErrNotFound
	}
	var out model.Schedule
	err := msTx(ctx, s.db, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `UPDATE schedules SET next_run_at = @p1, enabled = @p2,
			last_run_at = COALESCE(@p3, last_run_at), last_run_id = @p4, last_status = @p5, last_message = @p6
			WHERE id = @p7 AND enabled = 1 AND next_run_at = @p8`,
			optMicros(a.NextRunAt), a.Enabled, optMicros(&a.Result.At),
			a.Result.RunID, a.Result.Status, a.Result.Message, id, toMicros(due))
		if err != nil {
			return mssqlErr(err)
		}
		if n, _ := res.RowsAffected(); n == 0 {
			var c int
			if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM schedules WHERE id = @p1`, id).Scan(&c); err != nil {
				return mssqlErr(err)
			}
			if c == 0 {
				return ErrNotFound
			}
			return ErrConflict
		}
		out, err = s.getSchedule(ctx, tx, id)
		return err
	})
	if err != nil {
		return model.Schedule{}, err
	}
	return out, nil
}

// SetScheduleResult replaces the Last* fields of a schedule.
func (s *MSSQL) SetScheduleResult(ctx context.Context, id string, r ScheduleResult) (model.Schedule, error) {
	if !isUUID(id) {
		return model.Schedule{}, ErrNotFound
	}
	var out model.Schedule
	err := msTx(ctx, s.db, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `UPDATE schedules SET last_run_at = COALESCE(@p1, last_run_at),
			last_run_id = @p2, last_status = @p3, last_message = @p4
			WHERE id = @p5`, optMicros(&r.At), r.RunID, r.Status, r.Message, id)
		if err != nil {
			return mssqlErr(err)
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return ErrNotFound
		}
		out, err = s.getSchedule(ctx, tx, id)
		return err
	})
	if err != nil {
		return model.Schedule{}, err
	}
	return out, nil
}
