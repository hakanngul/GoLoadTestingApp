package store

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
	"github.com/hakanngul/GoLoadTestingApp/internal/secret"
)

var (
	_ Pruner          = (*MSSQL)(nil)
	_ SecretEncrypter = (*MSSQL)(nil)
)

// mssqlPrunable is the WHERE condition (alias r for runs) selecting
// prunable runs, the same rule as sqlitePrunable; @p1 is the cutoff in
// microseconds.
const mssqlPrunable = `r.status NOT IN (N'queued', N'running') AND r.pinned = 0
	AND COALESCE(r.finished_at, r.started_at) < @p1
	AND NOT EXISTS (SELECT 1 FROM tests t WHERE t.baseline_run_id = r.id)
	AND r.id <> (SELECT TOP 1 l.id FROM runs l
		WHERE l.test_id = r.test_id AND l.status NOT IN (N'queued', N'running')
		ORDER BY l.started_at DESC, l.id DESC)`

// PruneRuns deletes old finished runs except pinned runs, baselines and
// each test's latest finished run (see Pruner). SQL Server reuses freed
// space by itself, so there is no reclaim step.
func (s *MSSQL) PruneRuns(ctx context.Context, olderThan time.Time, dryRun bool) ([]PrunedRun, error) {
	cutoff := toMicros(olderThan)
	rows, err := s.db.QueryContext(ctx, `SELECT r.id, r.test_id, r.test_name, r.status, r.started_at, r.finished_at
		FROM runs r WHERE `+mssqlPrunable+` ORDER BY r.started_at, r.id`, cutoff)
	if err != nil {
		return nil, mssqlErr(err)
	}
	var cands []PrunedRun
	for rows.Next() {
		var (
			p        PrunedRun
			status   string
			started  int64
			finished sql.NullInt64
		)
		if err := rows.Scan(&p.ID, &p.TestID, &p.TestName, &status, &started, &finished); err != nil {
			rows.Close()
			return nil, mssqlErr(err)
		}
		p.Status = model.RunStatus(status)
		p.StartedAt = fromMicros(started)
		if finished.Valid {
			p.FinishedAt = fromMicros(finished.Int64)
		}
		cands = append(cands, p)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, mssqlErr(err)
	}
	rows.Close()
	if dryRun || len(cands) == 0 {
		return cands, nil
	}

	// Delete in chunks (one transaction each), re-checking the condition
	// per run: a run may have become a baseline since it was selected.
	deleted := make(map[string]bool, len(cands))
	for start := 0; start < len(cands); start += sqlitePruneChunk {
		chunk := cands[start:min(start+sqlitePruneChunk, len(cands))]
		var done []string
		err := msTx(ctx, s.db, func(tx *sql.Tx) error {
			done = done[:0]
			for _, p := range chunk {
				res, err := tx.ExecContext(ctx, `DELETE r FROM runs AS r WHERE r.id = @p2 AND `+mssqlPrunable, cutoff, p.ID)
				if err != nil {
					return mssqlErr(err)
				}
				if n, _ := res.RowsAffected(); n > 0 {
					done = append(done, p.ID)
				}
			}
			return nil
		})
		if err != nil {
			return pickPruned(cands, deleted), err
		}
		for _, id := range done {
			deleted[id] = true
		}
	}
	return pickPruned(cands, deleted), nil
}

// SetSecretBox implements SecretEncrypter.
func (s *MSSQL) SetSecretBox(b *secret.Box) { s.box = b }

func (s *MSSQL) sealSecret(plain string) (string, error)  { return sealURL(s.box, plain) }
func (s *MSSQL) openSecret(stored string) (string, error) { return openURL(s.box, stored) }

// EncryptSecrets implements SecretEncrypter.
func (s *MSSQL) EncryptSecrets(ctx context.Context) (int, error) {
	if s.box == nil {
		return 0, nil
	}
	n := 0
	err := msTx(ctx, s.db, func(tx *sql.Tx) error {
		n = 0
		rows, err := tx.QueryContext(ctx, `SELECT id, url FROM notification_channels WITH (UPDLOCK)`)
		if err != nil {
			return mssqlErr(err)
		}
		type row struct{ id, url string }
		var plain []row
		for rows.Next() {
			var r row
			if err := rows.Scan(&r.id, &r.url); err != nil {
				rows.Close()
				return mssqlErr(err)
			}
			if !secret.IsEncrypted(r.url) {
				plain = append(plain, r)
			}
		}
		if err := rows.Close(); err != nil {
			return mssqlErr(err)
		}
		if err := rows.Err(); err != nil {
			return mssqlErr(err)
		}
		for _, r := range plain {
			sealed, err := s.box.Seal(r.url, notificationURLContext)
			if err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `UPDATE notification_channels SET url = @p1 WHERE id = @p2`, sealed, r.id); err != nil {
				return fmt.Errorf("store: encrypt channel %s: %w", r.id, mssqlErr(err))
			}
			n++
		}
		m, err := s.encryptAuthProfileSecrets(ctx, tx)
		n += m
		return err
	})
	if err != nil {
		return 0, err
	}
	return n, nil
}

// encryptAuthProfileSecrets seals the auth_profiles.secrets values still
// stored as plain text and returns how many it changed.
func (s *MSSQL) encryptAuthProfileSecrets(ctx context.Context, tx *sql.Tx) (int, error) {
	rows, err := tx.QueryContext(ctx, `SELECT id, secrets FROM auth_profiles WITH (UPDLOCK)`)
	if err != nil {
		return 0, mssqlErr(err)
	}
	type row struct{ id, secrets string }
	var plain []row
	for rows.Next() {
		var r row
		if err := rows.Scan(&r.id, &r.secrets); err != nil {
			rows.Close()
			return 0, mssqlErr(err)
		}
		if !secret.IsEncrypted(r.secrets) {
			plain = append(plain, r)
		}
	}
	if err := rows.Close(); err != nil {
		return 0, mssqlErr(err)
	}
	if err := rows.Err(); err != nil {
		return 0, mssqlErr(err)
	}
	for _, r := range plain {
		sealed, err := sealAuthSecrets(s.box, r.secrets)
		if err != nil {
			return 0, err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE auth_profiles SET secrets = @p1 WHERE id = @p2`, sealed, r.id); err != nil {
			return 0, fmt.Errorf("store: encrypt auth profile %s: %w", r.id, mssqlErr(err))
		}
	}
	return len(plain), nil
}
