# Data cleanup API (superadmin)

Contract between the Go API and the Settings → Data cleanup tab. All routes
are under `/api/admin/` and need the `admin` scope (superadmin users, the
master token, admin API tokens); add `/api/admin` to `isAdminRoute` in
`internal/api/settings.go`.

Deleted data cannot be restored. Every non-dry-run cleanup and every export
writes one audit entry.

## GET /api/admin/cleanup/summary

```json
{
  "store": "sqlite",                 // store kind: sqlite | postgres | sqlserver | memory
  "db_bytes": 4542464,               // database size in bytes; null when the store cannot tell
  "runs": 46, "active_runs": 0,
  "pinned_runs": 1, "baseline_runs": 3,
  "problem_runs": 9,                 // runs matched by runs.filter.problem (see below)
  "tests": 5, "suites": 2, "suite_runs": 7, "active_suite_runs": 0,
  "schedules": 3,
  "files": 4, "files_bytes": 120345,
  "unused_files": 1, "unused_files_bytes": 2048,
  "tokens": 6, "expired_tokens": 2,
  "retention_seconds": 0,            // serve -retention (0 = keep forever)
  "reset_allowed": true,             // serve started with GOLOAD_ALLOW_RESET=1
  "top_tests": [                     // up to 10, most run-seconds first
    { "test_id": "…", "name": "Stage - Slots", "runs": 12, "run_seconds": 1840, "est_bytes": 7536640 }
  ]
}
```

- `est_bytes` is an estimate: run-seconds × 4096 (≈4 KiB per run-second on
  SQLite, see README Retention). The UI labels it as an estimate.
- A file is **unused** when the test's scenario does not reference it
  (`data.file` of the scenario, after parsing the YAML; a file of a test whose
  YAML does not parse counts as used).

## POST /api/admin/cleanup

Request (every section optional; at least one must select something):

```json
{
  "dry_run": true,
  "runs": {
    "ids": ["…"],                     // explicit runs, or
    "filter": {                       // every run matching ALL given fields
      "test_id": "…",
      "statuses": ["passed", "failed", "stopped", "error"],
      "from": "2026-11-01",           // started_at >= from (date or RFC 3339)
      "to": "2026-11-20",             // started_at <= end of that day
      "host": "stage.example.com",     // base_url host, www. ignored on both sides
      "problem": true                 // status error, or 0 requests, or error_rate >= 0.999
    },
    "include_pinned": false,          // default false: pinned runs are kept
    "include_baselines": false        // default false: runs that are a test's baseline are kept
  },
  "tests": { "ids": ["…"] },         // deletes the tests with their runs, files and schedules
  "suites": { "ids": ["…"] },        // deletes the suites with their suite runs (tests stay)
  "suite_runs": { "ids": ["…"], "suite_id": "…", "all_finished": false },
                                      // suite run history only; suite_id limits all_finished
  "schedules": { "ids": ["…"] },
  "files": { "unused": true, "items": [{ "test_id": "…", "name": "users.csv" }] },
  "tokens": { "expired": true, "ids": ["…"] },
  "reset": false                      // everything: runs, tests, suites, suite runs, schedules, files.
                                      // Users, API tokens, settings, notification channels and the
                                      // audit log stay. 403 unless reset_allowed.
}
```

Rules:
- `runs.ids` and `runs.filter` may be combined (union).
- Active items are never deleted; they are reported under `skipped`:
  queued/running runs, tests with an active run, suites with an active suite
  run, active suite runs.
- With `dry_run: true` nothing changes and the response says what would go.
- Deleting runs also forgets their cached reports (`reporter.Forget`).
- After a real cleanup that deleted runs or tests, a store that can reclaim
  disk space does so (SQLite: the same reclaim step retention uses); the
  response gives `reclaimed: true` when it ran.
- One audit entry per real cleanup: action `data.cleanup`, target
  `cleanup` (or `reset`), detail like `12 runs, 2 tests, 1 suite, 3 schedules,
  1 file, 2 tokens deleted`. Never put names of secrets in it.

Response 200:

```json
{
  "dry_run": true,
  "deleted": { "runs": 12, "tests": 2, "suites": 1, "suite_runs": 4, "schedules": 3, "files": 1, "tokens": 2 },
  "skipped": { "active": 1, "pinned": 1, "baselines": 2 },
  "runs": [ { "id": "…", "test_name": "…", "started_at": "…", "status": "failed" } ],   // up to 200, newest first
  "tests": [ { "id": "…", "name": "…" } ],
  "suites": [ { "id": "…", "name": "…" } ],
  "schedules": [ { "id": "…", "name": "…" } ],
  "files": [ { "test_id": "…", "test_name": "…", "name": "users.csv" } ],
  "tokens": [ { "id": "…", "name": "ci" } ],
  "reclaimed": false
}
```

Counts in `deleted` include cascades (runs of deleted tests count in `runs`;
schedules of deleted tests count in `schedules`; suite runs of deleted suites
count in `suite_runs`).

Errors: 400 nothing selected / bad filter (messages in English, e.g.
`nothing selected`, `runs.filter.from: use YYYY-MM-DD or an RFC 3339 time`),
403 reset not allowed (`full reset is disabled on this server; start it with
GOLOAD_ALLOW_RESET=1`), 503 when the store lacks the needed interface.

## GET /api/admin/export?tests=id1,id2

ZIP download (`Content-Disposition: attachment; filename="goload-export-YYYY-MM-DD.zip"`);
`tests` empty or missing = every test. Contents:

```
manifest.json            {"exported_at": "...", "version": "...", "tests": [{"id","name","file"}], "suites": [...]}
tests/<safe-name>.yaml   the scenario YAML
tests/<safe-name>/<file> attached data files
suites.json              suite definitions (items reference test names and ids)
schedules.json           schedules of the exported tests
```

Audit entry: action `data.export`, detail `N tests exported`.

## Server flag

`serve -allow-reset` / `GOLOAD_ALLOW_RESET=1` enables `reset`. `make serve`
sets it for local development; production default is off.
