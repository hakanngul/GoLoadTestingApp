// Package api serves the REST API, the SSE live stream and the embedded UI.
//
// CONTRACT (routes). JSON bodies use internal/model types. Errors are
// model.APIError with an appropriate status (400 validation, 401, 403, 404,
// 409, 500).
//
// AUTH AND SCOPES. With auth disabled (no `serve -token`) every caller is
// admin. With it, /api/* (except /api/health) needs "Authorization: Bearer
// <secret>" (the live stream also accepts ?access_token=), where secret is
// the master token (admin) or a scoped API token ("glt_" + 32 random bytes,
// base64url; only its SHA-256 is stored; unknown, revoked or expired: 401).
// A token may only call routes up to its scope, otherwise 403 with
// `this token has scope "read"; "run" is needed`. Scopes are ordered:
//
//	read   GET/HEAD everything, POST /api/validate, POST /api/schedules/preview
//	run    read + POST /api/tests/try, POST /api/tests/{id}/runs, POST /api/runs/{id}/stop,
//	       POST /api/suites/{id}/runs, POST /api/suite-runs/{id}/stop, POST /api/schedules/{id}/run-now
//	write  run + every other mutation (tests, files, PATCH/DELETE runs, baseline, suites,
//	       schedules) + GET /api/audit (without sign-in, user and token entries)
//	admin  write + /api/tokens (GET, POST, DELETE) + /api/users + /api/settings +
//	       /api/notifications (every method: webhook URLs are secrets) + the full /api/audit +
//	       /api/admin (data cleanup and export) + POST/PUT/DELETE /api/auth-profiles...
//	       (reading masked auth profiles needs read scope)
//
// ENVIRONMENTS (environments.go; docs/environments-plan.md). Tests are
// written for the base environment (stage); a run can be started in
// another one, whose host and auth-profile mappings rewrite a copy of the
// scenario (the saved test is not changed).
//
//	GET /api/environments  -> model.EnvironmentConfig (read scope; built-in
//	                          defaults with stored=false until saved)
//	PUT /api/environments  model.EnvironmentConfig -> saved config (admin;
//	                          400 with details when invalid)
//
// POST /api/tests/{id}/runs takes "environment": "<name>" ("" = default).
// A non-base environment refuses (400) a test whose hosts or auth profile
// it does not map. The run records it as run.environment.
//
// STRESS RUNS. POST /api/tests/{id}/runs accepts load {"mode":"stress",
// "users"|"rate": ceiling, "from", "window_ms", "stress": model.StressSpec}:
// the load rises linearly from "from" to the ceiling over the window and the
// run ends itself when the target breaks (package stress). The result is
// summary.breakpoint (model.Breakpoint). Single runs only; schedules and
// suites reject mode stress.
//
// AUTH PROFILES (authprofiles.go; docs/auth-profiles.md). A shared,
// cached login used by scenarios with auth: {profile: <name>}. Passwords
// and secret variables are never returned: they read "***", and "***" sent
// back in an update keeps the stored value (accounts matched by username,
// variables by name). Changing a profile drops its cached login. 503 when
// the server has no Config.AuthProfiles.
//
//	GET    /api/auth-profiles                -> []model.AuthProfileView (name order; masked, with status)
//	POST   /api/auth-profiles                model.AuthProfile -> 201 model.AuthProfileView (400, 409 name taken)
//	GET    /api/auth-profiles/{id}           -> model.AuthProfileView
//	PUT    /api/auth-profiles/{id}           model.AuthProfile -> model.AuthProfileView
//	DELETE /api/auth-profiles/{id}           -> 204
//	POST   /api/auth-profiles/{id}/test      -> model.AuthProfileTryResult (logs in now; 200 also on failure)
//	POST   /api/auth-profiles/{id}/forget    -> model.AuthProfileView (cached login dropped)
//
// Audit: auth_profile.created / updated / deleted / tested (no secrets).
//
// APPLICATION SETTINGS (settings.go; superadmin / admin scope). A key/value
// store behind GET and PUT /api/settings (model.Settings, model.UpdateSettingsRequest;
// 400 on invalid values, 503 for retention / public URL / allowlist when the
// server has no Config.Runtime). Palette, retention ("90d", "0" = forever,
// min 1h), public URL and the target allowlist (never empty; "*" needs
// confirm_allow_all) are validated together and saved only if all are valid.
// A saved value wins over the flag / environment (Settings.Sources says which
// is in force) and is applied to the running server at once: the next run is
// checked against the new allowlist, the retention loop prunes right away,
// notifications use the new public URL.
//
//	GET /api/settings/retention-preview?value=30d   -> model.RetentionPreview (nothing is deleted)
//	GET /api/audit?limit=&offset=                   -> []model.AuditEntry, newest first (limit <= 500); below admin
//	                                                   scope without auth.*, user.* and token.* entries
//
// DATA CLEANUP AND EXPORT (cleanup.go; superadmin / admin scope; contract in
// docs/cleanup-api.md). Deleted data cannot be restored; active (queued or
// running) runs, tests with an active run, suites with an active suite run
// and active suite runs are never deleted but reported under "skipped".
//
//	GET    /api/admin/cleanup/summary        -> row counts, database size (null when unknown), unused files,
//	                                            expired tokens, top tests by run-seconds, reset_allowed
//	POST   /api/admin/cleanup                {dry_run, runs{ids, filter{test_id, statuses, from, to, host,
//	                                         problem}, include_pinned, include_baselines}, tests{ids},
//	                                         suites{ids}, suite_runs{ids, suite_id, all_finished},
//	                                         schedules{ids}, files{unused, items[]}, tokens{expired, ids},
//	                                         reset} -> {deleted, skipped, runs, tests, ..., reclaimed}
//	                                         (400 nothing selected / bad filter, 403 reset without
//	                                         serve -allow-reset / GOLOAD_ALLOW_RESET=1, 503 store lacks
//	                                         suites / schedules / tokens). Pinned runs and test baselines
//	                                         are kept unless include_pinned / include_baselines. Runs,
//	                                         suites, schedules, tokens and tests are deleted through the
//	                                         same paths as their DELETE routes. dry_run changes nothing.
//	GET    /api/admin/export?tests=id1,id2   -> ZIP: manifest.json, tests/<name>.yaml, tests/<name>/<file>,
//	                                         suites.json, schedules.json, environments.json,
//	                                         auth_profiles.json (no passwords; every test when tests is empty)
//	POST   /api/admin/export                 {tests[], passphrase} -> the same ZIP; a passphrase (at least 8
//	                                         characters, else 400) adds secrets.json: the profile passwords
//	                                         encrypted with PBKDF2-SHA256 + AES-256-GCM
//	POST   /api/admin/import                 multipart file (ZIP, at most 64 MiB), passphrase, mode
//	                                         preview|apply (default preview), on_conflict skip|overwrite
//	                                         (default skip) -> ImportReport (400 bad ZIP / no manifest / wrong
//	                                         passphrase). Matches by name; schedules arrive disabled; run
//	                                         history is not imported. See docs/import-plan.md.
//
// Each real cleanup, each export and each applied import is appended to the
// audit log (data.cleanup, data.export, data.import).
//
// Every change to settings, notification channels, users and API tokens is
// appended to the audit log; entries never hold secrets. The effective
// palette is also served read-scoped by GET /api/appearance
// (model.Appearance) so the UI of every signed-in user can apply it.
//
// USER ACCOUNTS (users.go; only with auth). Email/password sign-in returns
// a session secret ("gls_" + 32 random bytes, SHA-256 stored, 7 days) used
// as a bearer token like the others. Roles map to scopes: superadmin =
// admin, member = write; members may also manage their own API tokens
// (never above write) and see only those. A user's token never grants
// more than the user's current role; deleting the user deletes its
// tokens. serve creates the first superadmin in an empty user table
// (GOLOAD_ADMIN_EMAIL, default DefaultSuperadminEmail; GOLOAD_ADMIN_PASSWORD,
// or a random password printed once to stderr). Five wrong passwords
// or security answers for one email lock it for 15 minutes (429).
//
//	Public (no credentials; 409 without auth):
//	POST   /api/auth/register                model.RegisterRequest {full_name, email, password 8..128,
//	                                         security_question 3..200, security_answer 1..100}
//	                                         -> 201 model.SessionResponse (role member; 409 email taken)
//	POST   /api/auth/login                   model.LoginRequest -> model.SessionResponse (401 bad credentials)
//	POST   /api/auth/forgot/question         {email} -> {question} (404 no question set)
//	POST   /api/auth/forgot/reset            {email, answer, new_password} -> 204 (401 wrong answer;
//	                                         answers are case/space-insensitive; ends all sessions)
//	Signed in:
//	POST   /api/auth/logout                  -> 204 (ends this session)
//	PUT    /api/me                           model.UpdateProfileRequest -> model.User (users only;
//	                                         current_password required; keeps this session)
//	Superadmin (admin scope):
//	GET    /api/users, GET /api/users/{id}   -> []model.User / model.User (no hashes)
//	POST   /api/users                        model.CreateUserRequest {full_name, email, password, role} -> 201 model.User
//	PUT    /api/users/{id}                   model.UpdateUserRequest -> model.User
//	                                         (409 email taken or last superadmin demoted)
//	PUT    /api/users/{id}/password          {password} -> 204 (ends the user's sessions)
//	PUT    /api/users/{id}/security          {question, answer} -> 204
//	DELETE /api/users/{id}                   -> 204 (409 last superadmin)
//
// The scope of every route is derived by routeScope (tokens.go) at
// registration; TestRouteScopes fails when a new non-GET route is not
// classified. The caller's model.Identity travels in the request context.
//
// AUDIT. model.Run and model.SuiteRun carry started_by: "admin" (master
// token), "token:<name>", "user:<email>", "schedule:<schedule name>" for timed schedule
// fires (run-now records the caller instead), "" when auth is disabled or
// for rows from before the feature. Item runs of a suite run inherit the
// suite run's value. Clients cannot set it: it is not read from request
// bodies. Notifications mention it.
//
//	GET    /api/health                       -> {"status":"ok","version":"...","retention_seconds":N}
//	                                            (serve -retention; 0 = runs are kept forever)
//	GET    /api/me                           -> model.Identity {kind: none|master|token|user, name, scope, user?}
//	                                            (any authenticated caller; none/admin when auth is disabled)
//
//	API tokens (admin only; 409 "API tokens need serve -token (auth is disabled)" without auth):
//	GET    /api/tokens                       -> []model.APIToken (newest first; never the secret)
//	POST   /api/tokens                       model.CreateTokenRequest {name 1..60 unique, scope,
//	                                         expires_in_days 0..365} -> 201 model.CreateTokenResponse
//	                                         (secret shown once; 400 invalid token, 409 duplicate name)
//	DELETE /api/tokens/{id}                  -> 204 (revoked immediately)
//
//	GET    /api/tests                        -> []model.Test (LastRun filled)
//	POST   /api/tests                        {name, yaml} -> 201 model.Test   (400 if yaml invalid: APIError.Details = validation errors)
//	GET    /api/tests/{id}                   -> model.Test
//	PUT    /api/tests/{id}                   {name, yaml} -> model.Test
//	DELETE /api/tests/{id}                   -> 204
//	PUT    /api/tests/{id}/files/{name}      raw body (CSV, max 50 MiB) -> 204
//	DELETE /api/tests/{id}/files/{name}      -> 204
//	POST   /api/validate                     model.ValidateRequest {yaml, test_id?} -> model.ValidateResult (always 200;
//	                                         warnings = {{var}} references no source defines; test_id lets the
//	                                         server read the uploaded data file's header for CSV columns)
//	POST   /api/tests/try                    model.TryRequest {yaml, test_id?} -> model.TryResult
//	                                         "Test request": runs ONE iteration (auth login + each step once, in
//	                                         order) through the same executors as runs and reports every step
//	                                         (rendered URL, redacted headers, status, duration, selected response
//	                                         headers, body snippet <= 8 KiB text, extracts, assertions) plus hints.
//	                                         Redirects are followed like in runs: a step's status/headers/body are
//	                                         those of the final response, `redirects` lists every followed hop
//	                                         {status, method, url, location, cookies_sent?, cookies_set?} and
//	                                         `final_url` the last request. `cookies_sent` / `cookies_set` name the
//	                                         cookies sent with / stored from the final exchange (names only, never
//	                                         values). `location` is set only for a final 3xx (not followed).
//	                                         Stops at the first failing step (later steps: not_run). Uses the first
//	                                         row of the test's data file (test_id; unsaved tests run without data,
//	                                         see data_note). Target allowlist enforced like runs (rejection is a
//	                                         hint, nothing is sent), also for every redirect hop to another host. Limits: 30 s total, scenario timeout per step,
//	                                         first 20 steps, think times / ws hold skipped, 4 concurrent tries
//	                                         server-wide (429 + Retry-After otherwise). 400 for invalid yaml,
//	                                         404 for an unknown test_id.
//
//	POST   /api/tests/{id}/runs              model.StartRunRequest -> 201 model.Run
//	                                         (optional "load": a model.LoadOverride applied to a copy of the
//	                                         scenario for this run only; 400 "invalid load override")
//	GET    /api/runs?test_id=&limit=         -> []model.Run (newest first)
//	GET    /api/runs/{id}                    -> model.Run
//	POST   /api/runs/{id}/stop               -> 202
//	GET    /api/runs/{id}/metrics            -> []model.MetricPoint
//	GET    /api/runs/{id}/errors             -> []model.ErrorSample
//	GET    /api/runs/{id}/error-groups       -> []model.ErrorGroup (final counts; live counts while running)
//	GET    /api/runs/{id}/stream             SSE: `event: metric|status|done|stats`, `data: <json>`.
//	                                         stats = model.LiveStats (cumulative per-step table + error groups), 1/s.
//	                                         For a finished run: one `done` event then close.
//	                                         Heartbeat comment `: ping` every 15s.
//
//	GET    /api/workers                      -> []model.Worker
//
//	Reporting (window = full|steady|custom; custom needs from=&to= seconds;
//	default full = whole run; tolerance default 0.10):
//	PATCH  /api/runs/{id}                    model.UpdateRunRequest -> model.Run
//	DELETE /api/runs/{id}                    -> 204 (409 while active)
//	GET    /api/runs/{id}/report?window=&from=&to=  -> model.RunReport (incl. latency histogram buckets)
//	GET    /api/runs/{id}/report.html?window=...    self-contained printable HTML report (download)
//	GET    /api/reports/capacity?from=&to=      model.CapacityReport: finished runs started in the
//	                                         range (YYYY-MM-DD or RFC 3339; default last 30 days, at
//	                                         most 366) with host, peak VUs, peak RPS, summary incl.
//	                                         by_step; newest first, at most 1000 (truncated)
//	POST   /api/runs/{id}/notify             {channel_id} -> 204: send a finished run to an enabled
//	                                         notification channel now (Slack app channels get the
//	                                         HTML report as a file); 409 unfinished run or disabled
//	                                         channel, 502 delivery failed. Scope run.
//	GET    /api/notify-targets               -> [{id, name, kind}] enabled channels (no secrets; scope read)
//	GET    /api/runs/{id}/export.csv         per-second metric points (CSV)
//	GET    /api/runs/{id}/export.json        {run, metrics, errors} (JSON download)
//	GET    /api/compare?runs=a,b[,..6]&window=&tolerance=  -> model.CompareResult
//	GET    /api/tests/{id}/trend?limit=30&window=   -> []model.TrendPoint (oldest first, finished runs)
//	PUT    /api/tests/{id}/baseline          {"run_id": "..."} (a passed run; or "" to clear) -> model.Test
//	GET    /api/reports/overview?days=30     -> model.Overview
//
//	Schedules (internal/scheduler; 503 when the server has no scheduler):
//	GET    /api/schedules?test_id=           -> []model.Schedule (oldest first; test_name / suite_name filled)
//	POST   /api/schedules                    model.ScheduleRequest -> 201 model.Schedule
//	                                         (a schedule targets exactly one of test_id and suite_id; a
//	                                         suite schedule starts a suite run per occurrence and must not
//	                                         set load or workers; last_run_id is then a suite run ID)
//	                                         (400 "invalid schedule", Details = "field: message"; enabled
//	                                         defaults to true; next_run_at computed from the definition)
//	GET    /api/schedules/{id}               -> model.Schedule
//	PUT    /api/schedules/{id}               model.ScheduleRequest -> model.Schedule (next run recomputed
//	                                         from now; last_* kept)
//	DELETE /api/schedules/{id}               -> 204 (runs it started keep schedule_id)
//	POST   /api/schedules/{id}/run-now       -> 201 model.Run (starts now with the schedule's overrides,
//	                                         ignoring timing, enabled and overlap; next_run_at unchanged);
//	                                         for a suite schedule 201 {"suite_run": model.SuiteRun}
//	                                         (409 when the suite is already running)
//	POST   /api/schedules/preview            model.SchedulePreviewRequest {kind, at|cron, timezone, count}
//	                                         -> model.SchedulePreview (always 200; next count fire times,
//	                                         default 5, max 50, or errors)
//
//	GET    /api/suites                       -> []model.Suite (name order; item test_name filled, "" =
//	                                         deleted test; last_run filled)
//	POST   /api/suites                       model.SuiteRequest -> 201 model.Suite (400 invalid suite,
//	                                         409 duplicate name)
//	GET    /api/suites/{id}                  -> model.Suite
//	PUT    /api/suites/{id}                  model.SuiteRequest -> model.Suite
//	DELETE /api/suites/{id}                  -> 204 (deletes its suite runs; 409 while running)
//	POST   /api/suites/{id}/runs             model.StartSuiteRequest (optional) -> 201 model.SuiteRun
//	                                         (409 already running)
//	GET    /api/suites/{id}/runs?limit=      -> []model.SuiteRun (newest first)
//	GET    /api/suite-runs?suite_id=&limit=  -> []model.SuiteRun (newest first)
//	GET    /api/suite-runs/{id}              -> model.SuiteRun (poll while running)
//	POST   /api/suite-runs/{id}/stop         -> 202 (409 not active)
//
//	Notifications (channels live in the store's store.NotificationStore; 503 when the store does not
//	implement it). A channel URL is a secret: responses carry only "url_masked"
//	(scheme://host/…last4) and never "url"; URLs are never logged:
//	GET    /api/notifications                -> []model.NotificationView (oldest first)
//	POST   /api/notifications                model.NotificationRequest -> 201 model.NotificationView
//	                                         (400 "invalid notification channel", Details = "field: message":
//	                                         name required <=100, kind slack|webhook, url required and https
//	                                         (http only for localhost/127.0.0.1/::1), events non-empty subset of
//	                                         run_finished|suite_finished; enabled defaults to true)
//	PUT    /api/notifications/{id}           model.NotificationRequest -> model.NotificationView (empty url
//	                                         keeps the stored one; enabled omitted keeps the stored value)
//	DELETE /api/notifications/{id}           -> 204
//	POST   /api/notifications/{id}/test      -> 200 {"ok": true} or {"ok": false, "error": "..."} after a
//	                                         synchronous test message (503 without a Notifier)
//
//	GET    /*                              embedded UI (web/dist), SPA fallback to index.html
//
// Scenario validation for POST/PUT/validate uses scenario.Parse; the data
// file referenced by `data.file` need not be uploaded yet at save time,
// but must exist when a run starts.
package api
