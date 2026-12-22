// Mirrors internal/model/model.go (CONTRACT). Durations are milliseconds,
// timestamps are RFC 3339 strings.

export interface FileInfo {
  name: string;
  size: number;
}

export interface Test {
  id: string;
  name: string;
  yaml: string;
  files: FileInfo[] | null;
  created_at: string;
  updated_at: string;
  /** Filled by GET /api/tests only (summary may be absent). */
  last_run?: Run;
  /** Reference run new runs are compared against (absent/empty = none). */
  baseline_run_id?: string;
}

export type RunStatus = 'queued' | 'running' | 'passed' | 'failed' | 'stopped' | 'error';

export const FINISHED_STATUSES: readonly RunStatus[] = ['passed', 'failed', 'stopped', 'error'];

export function isFinished(s: RunStatus): boolean {
  return FINISHED_STATUSES.includes(s);
}

export interface Run {
  id: string;
  test_id: string;
  test_name: string;
  status: RunStatus;
  /** Scenario frozen at start. */
  yaml: string;
  workers: number;
  started_at: string;
  finished_at?: string;
  summary?: Summary;
  thresholds: ThresholdResult[] | null;
  /** 0..1, highest load-generator CPU seen. */
  peak_cpu: number;
  warnings: string[] | null;
  error?: string;
  /** Short tag, e.g. "v1.4.2" (<= 100 chars). */
  label: string;
  /** Free text (<= 10k chars). */
  notes: string;
  /** Schedule that started the run (absent = started by hand). */
  schedule_id?: string;
  /** Protected from retention pruning (absent = not pinned). */
  pinned?: boolean;
  /** "admin", "token:<name>", "schedule:<name>" or empty. */
  started_by?: string;
  /** Environment the run was started in (absent or "" for runs from before environments). */
  environment?: string;
}

export interface Summary {
  requests: number;
  errors: number;
  dropped: number;
  /** Fraction 0..1. */
  error_rate: number;
  rps: number;
  mean_ms: number;
  p50_ms: number;
  p90_ms: number;
  p95_ms: number;
  p99_ms: number;
  max_ms: number;
  by_step?: Record<string, Summary>;
  /** Only on stress ("find the limit") runs. */
  breakpoint?: Breakpoint;
}

/** How a stress run ended. */
export type BreakpointVerdict = 'broke' | 'not_reached' | 'generator_limited' | 'stopped';
/** What broke: error rate, p95 latency, no responses at all, or iterations that could not start. */
export type BreakpointReason = 'errors' | 'latency' | 'stalled' | 'dropped';

/** Result of a stress run (Summary.breakpoint). */
export interface Breakpoint {
  verdict: BreakpointVerdict;
  reason?: BreakpointReason;
  /** Second at which the degradation began. */
  at_s?: number;
  /** Load at the last healthy second before the break; may be fractional. */
  level: number;
  unit: 'vus' | 'its';
  /** Measured at that second. */
  rps: number;
  p95_ms: number;
  /** Best RPS of a healthy second in the run. */
  peak_rps: number;
  /** p95 of the warm-up. */
  baseline_p95_ms?: number;
  /** Fraction 0..1 at the break. */
  error_rate?: number;
  breach_p95_ms?: number;
  /** Load generator CPU, 0..1. */
  generator_cpu?: number;
  ceiling: number;
  /** English text for clients that cannot localize; the UI builds its own wording. */
  message: string;
}

/** One row of GET /api/reports/capacity. */
export interface CapacityRun {
  id: string;
  test_id: string;
  test_name: string;
  status: RunStatus;
  label?: string;
  started_at: string;
  finished_at?: string;
  duration_s: number;
  workers: number;
  /** Lower-case host of target.base_url ('' if the scenario does not parse). */
  host: string;
  load_model: string;
  /** Most concurrent VUs (closed) / in-flight iterations (open) in any second. */
  peak_vus: number;
  /** Highest requests per second in a full second. */
  peak_rps: number;
  summary?: Summary;
}

export interface CapacityReport {
  from: string;
  to: string;
  runs: CapacityRun[];
  /** More runs matched than were returned (the oldest were left out). */
  truncated?: boolean;
}

export interface ThresholdResult {
  metric: string;
  op: string;
  value: number;
  actual: number;
  passed: boolean;
  /** Baseline run's value; set on regression rows (metric "<name> vs baseline"). */
  baseline?: number;
}

/** One second of a run (live stream and stored time series). */
export interface MetricPoint {
  t: string;
  /** Seconds since run start. */
  elapsed: number;
  /** Target rps (open) or VUs (closed). */
  target: number;
  active: number;
  requests: number;
  errors: number;
  dropped: number;
  rps: number;
  error_rate: number;
  mean_ms: number;
  p50_ms: number;
  /** Absent in runs recorded before the per-second P90 was stored. */
  p90_ms?: number;
  p95_ms: number;
  p99_ms: number;
  max_ms: number;
  /** 0..1, max across workers. */
  cpu: number;
  workers: number;
}

export interface ErrorSample {
  t: string;
  step: string;
  status: number;
  message: string;
}

/** Failed requests with the same step, status and message (GET /api/runs/{id}/error-groups). */
export interface ErrorGroup {
  step: string;
  /** 0 = transport error / timeout. */
  status: number;
  /**
   * Normalized message: request-specific parts replaced by placeholders
   * ({n}, {uuid}, {id}, {v}, {ts}, {dur}, {port}).
   */
  message: string;
  /** First raw message seen for the group (may equal `message`; absent in older runs). */
  sample?: string;
  count: number;
  /** RFC 3339. */
  first: string;
  last: string;
}

/** Max distinct error groups tracked per run (model.MaxErrorGroups). */
export const MAX_ERROR_GROUPS = 100;
/** Message of the overflow group (model.ErrorGroupOther). */
export const ERROR_GROUP_OTHER = '(other errors)';

/** SSE `event: stats`, once per second while a run is active (model.LiveStats). */
export interface LiveStats {
  /** Seconds since run start. */
  elapsed: number;
  /** Cumulative since start, by_step filled. */
  total: Summary;
  /** Last one-second interval, by_step filled. */
  current: Summary;
  /** Most frequent first, at most MAX_ERROR_GROUPS (+ overflow group). */
  errors: ErrorGroup[] | null;
}

export type WorkerState = 'idle' | 'busy' | 'lost';

export interface Worker {
  id: string;
  addr: string;
  state: WorkerState | string;
  run_id?: string;
  cpu: number;
  last_seen: string;
  version: string;
}

export interface ValidateResult {
  valid: boolean;
  /** "path: message" */
  errors: string[] | null;
  model?: string;
  duration_s?: number;
  steps?: number;
  /** Non-blocking problems, e.g. {{var}} references no source defines ("path: message"). */
  warnings?: string[] | null;
}

// ---------- test request (POST /api/tests/try) ----------

export type TryState = 'passed' | 'failed' | 'not_run';

export interface TryHeader {
  name: string;
  value: string;
}

export interface TryExtract {
  var: string;
  source: string;
  expr: string;
  /** Truncated / masked. */
  value?: string;
  ok: boolean;
  error?: string;
}

export interface TryAssertion {
  assertion: string;
  passed: boolean;
  message?: string;
}

export interface TryMessage {
  name: string;
  duration_ms: number;
  error?: string;
}

/** One followed redirect of a trial step (cookie names only, never values). */
export interface TryRedirect {
  status: number;
  method: string;
  url: string;
  /** Resolved target: the URL of the next request. */
  location: string;
  cookies_sent?: string[];
  cookies_set?: string[];
}

export interface TryStep {
  name: string;
  kind: 'http' | 'ws' | 'login';
  /** Position in scenario steps; -1 = auth:login. */
  index: number;
  state: TryState;
  method?: string;
  url?: string;
  request_headers: TryHeader[];
  request_body?: string;
  status: number;
  duration_ms: number;
  bytes: number;
  response_headers: TryHeader[];
  body?: string;
  body_truncated?: boolean;
  body_binary?: boolean;
  /** Resolved target of a final 3xx (a redirect that was not followed). */
  location?: string;
  /** Redirects followed before the final response; url is the first request. */
  redirects?: TryRedirect[];
  /** URL that produced the final response, when redirects were followed. */
  final_url?: string;
  /** Names of the cookies sent with the (final) request / stored from its response. */
  cookies_sent?: string[];
  cookies_set?: string[];
  extracted: TryExtract[];
  assertions: TryAssertion[];
  messages?: TryMessage[];
  error?: string;
}

export interface TryFix {
  /** base_url: set target.base_url; step_path: set steps[step].path (auth.login for -1). */
  kind: 'base_url' | 'step_path';
  step: number;
  value: string;
  label: string;
}

export interface TryHint {
  level: 'error' | 'warning' | 'info';
  step?: string;
  message: string;
  fix?: TryFix;
}

export interface TryResult {
  ok: boolean;
  duration_ms: number;
  data: Record<string, string>;
  data_note?: string;
  steps: TryStep[];
  hints: TryHint[];
}

export interface StartRunRequest {
  /** 0 => 1 (local). */
  workers: number;
  label?: string;
  notes?: string;
  /** Load for this run only, applied to a copy of the scenario; the saved test is not changed. */
  load?: LoadOverride;
  /** Environment name; "" or missing = the default one. */
  environment?: string;
}

/** Body of PATCH /api/runs/{id}; omitted = unchanged. */
export interface UpdateRunRequest {
  label?: string;
  notes?: string;
  pinned?: boolean;
}

// ---------- Reporting ----------

/** full = whole run, steady = without ramp-up/down, custom = [from, to) seconds. */
export type WindowKind = 'full' | 'steady' | 'custom';

/** A resolved time range of a run, in seconds since start. */
export interface Window {
  kind: WindowKind;
  from: number;
  to: number;
}

/** A run aggregated over a window. GET /api/runs/{id}/report. */
export interface RunReport {
  run: Run;
  window: Window;
  /** Over `window` (incl. by_step). */
  summary: Summary;
  /** Re-evaluated over `window`. */
  thresholds: ThresholdResult[] | null;
  /** vs the test's baseline run, same window kind. */
  baseline?: Comparison;
  /** Latency distribution of `window` (all steps), log-spaced buckets; absent without snapshots. */
  histogram?: HistBucket[];
}

/** `count` requests took [from_ms, to_ms) milliseconds. */
export interface HistBucket {
  from_ms: number;
  to_ms: number;
  count: number;
}

export type Verdict = 'better' | 'same' | 'worse' | 'n/a';

export type DeltaMetric = 'p50_ms' | 'p90_ms' | 'p95_ms' | 'p99_ms' | 'max_ms' | 'mean_ms' | 'rps' | 'error_rate';

/**
 * One metric of a comparison. `delta` is relative ((cand-ref)/ref) except for
 * error_rate where it is absolute (percentage points as a fraction).
 */
export interface MetricDelta {
  metric: DeltaMetric | string;
  reference: number;
  candidate: number;
  delta: number;
  verdict: Verdict;
}

export interface Comparison {
  reference_run_id: string;
  candidate_run_id: string;
  /** Relative, default 0.10; error_rate uses tolerance/10 absolute. */
  tolerance: number;
  metrics: MetricDelta[] | null;
  /** Any metric worse. */
  regression: boolean;
  /** Steps present in both runs. */
  by_step?: Record<string, MetricDelta[]>;
}

/** GET /api/compare. runs[0] is the reference; comparisons[i] compares runs[i+1] to it. */
export interface CompareResult {
  runs: RunReport[];
  comparisons: Comparison[];
}

/** One finished run of a test. GET /api/tests/{id}/trend (oldest first). */
export interface TrendPoint {
  run_id: string;
  started_at: string;
  label: string;
  status: RunStatus;
  workers: number;
  /** Without by_step. */
  summary: Summary;
  is_baseline: boolean;
}

/** GET /api/reports/overview: the reporting dashboard. */
export interface Overview {
  /** ?days= window start. */
  since: string;
  runs: number;
  passed: number;
  failed: number;
  /** error + stopped */
  errored: number;
  requests: number;
  tests: TestHealth[] | null;
  /** Newest first, max 10, summaries without by_step. */
  recent_runs: Run[] | null;
  runs_per_day: DayCount[] | null;
}

/** One row of the overview: a test's latest run vs baseline. */
export interface TestHealth {
  test_id: string;
  test_name: string;
  latest_run?: Run;
  /** Latest vs baseline (steady window). */
  baseline?: Comparison;
  /** passed / finished runs in the period. */
  pass_rate: number;
  run_count: number;
}

/** Runs started on one UTC day, by outcome. */
export interface DayCount {
  /** YYYY-MM-DD */
  day: string;
  passed: number;
  failed: number;
  other: number;
}

export interface APIErrorBody {
  error: string;
  details?: string[];
}

export interface Health {
  status: string;
  version: string;
  /** serve -retention in seconds; 0 (or absent on older servers) = runs are kept forever. */
  retention_seconds?: number;
  /** Email/password accounts are available (auth enabled, store keeps users). */
  accounts?: boolean;
  /** Self sign-up is open (GOLOAD_REGISTER_DOMAINS); absent on older servers = open. */
  registration?: boolean;
}

// ---------- schedules ----------

export type ScheduleKind = 'once' | 'recurring';
export type OverlapPolicy = 'skip' | 'queue';
export type ScheduleStatus = 'started' | 'queued' | 'skipped' | 'missed' | 'error';

/** What counts as "the target broke" in a stress run; an omitted key means the default. */
export interface StressSpec {
  /** Fraction 0..1 (default 0.05). */
  error_rate?: number;
  /** p95 multiple of the warm-up p95, >= 1 (default 5). */
  p95_factor?: number;
  /** Absolute p95 limit in ms (0 = unused). */
  p95_ms?: number;
  /** Consecutive unhealthy seconds that make a break, 1..600 (default 10). */
  sustain_s?: number;
  /** Warm-up seconds, 0..3600 (default 30). */
  warmup_s?: number;
  /** true = keep running after the break (default false: the run stops). */
  continue?: boolean;
}

/** Load override of a run or schedule (exactly one of users / rate). */
export interface LoadOverride {
  /**
   * scale: keep the stage shape, scale the peak; profile: ramp-up, hold, ramp-down;
   * stress: rise from `from` to the ceiling over `window_ms` until the target breaks
   * (single runs only; users / rate is the ceiling).
   */
  mode: 'scale' | 'profile' | 'stress';
  users?: number;
  rate?: number;
  ramp_up_ms?: number;
  hold_ms?: number;
  ramp_down_ms?: number;
  /** stress: starting level (default 1, below the ceiling). */
  from?: number;
  /** stress: time over which the load rises from `from` to the ceiling. */
  window_ms?: number;
  stress?: StressSpec;
}

export interface ScheduleSpec {
  /** The test to run. Exactly one of test_id / suite_id is set. */
  test_id?: string;
  /** The test suite to run (a suite schedule has no load override and no workers). */
  suite_id?: string;
  name: string;
  kind: ScheduleKind;
  /** once: local wall time "YYYY-MM-DDTHH:MM" in timezone. */
  at?: string;
  /** recurring: 5-field cron expression evaluated in timezone. */
  cron?: string;
  /** IANA zone, e.g. Europe/Istanbul. */
  timezone: string;
  load?: LoadOverride;
  workers: number;
  label: string;
  notes: string;
  overlap: OverlapPolicy;
  queue_timeout_ms?: number;
}

export interface Schedule extends ScheduleSpec {
  id: string;
  /** "" for a suite schedule. */
  test_name: string;
  /** Suite schedules only. */
  suite_name?: string;
  enabled: boolean;
  created_at: string;
  updated_at: string;
  next_run_at?: string;
  last_run_at?: string;
  /** A run ID, or a suite run ID for a suite schedule. */
  last_run_id?: string;
  last_status?: ScheduleStatus;
  last_message?: string;
}

export interface ScheduleRequest extends ScheduleSpec {
  enabled?: boolean;
}

/** Response of POST /api/schedules/{id}/run-now for a suite schedule. */
export interface ScheduleSuiteRunResponse {
  suite_run: SuiteRun;
}

export interface SchedulePreviewRequest {
  kind: ScheduleKind;
  at?: string;
  cron?: string;
  timezone: string;
  count?: number;
}

export interface SchedulePreview {
  valid: boolean;
  errors: string[];
  times: string[];
}

// ---------- test suites ----------

export type SuiteMode = 'sequential' | 'parallel';

/** Item status: pending, skipped or the run's status. */
export type SuiteItemStatus = 'pending' | 'skipped' | RunStatus;

export interface SuiteItem {
  test_id: string;
  /** Empty when the test has been deleted (the item is skipped). */
  test_name: string;
  /** 0 = 1 (local). */
  workers: number;
  /** Load override for this item (absent = the test's own load). */
  load?: LoadOverride;
}

export interface Suite {
  id: string;
  name: string;
  description: string;
  mode: SuiteMode;
  /** Sequential only: a test that does not pass skips the rest. */
  stop_on_failure: boolean;
  /** Sequential only: pause between two tests. */
  gap_ms: number;
  items: SuiteItem[];
  created_at: string;
  updated_at: string;
  /** Filled by GET /api/suites. */
  last_run?: SuiteRun;
}

export interface SuiteRequest {
  name: string;
  description: string;
  mode: SuiteMode;
  stop_on_failure: boolean;
  gap_ms: number;
  items: { test_id: string; workers: number; load?: LoadOverride }[];
}

export interface StartSuiteRequest {
  label?: string;
}

export interface SuiteRunItem {
  test_id: string;
  test_name: string;
  workers: number;
  /** Load override (absent = the test's own load). */
  load?: LoadOverride;
  run_id?: string;
  status: SuiteItemStatus;
  error?: string;
  started_at?: string;
  finished_at?: string;
  /** Copied from the run when it finishes (no by_step). */
  summary?: Summary;
}

export interface SuiteRun {
  id: string;
  suite_id: string;
  suite_name: string;
  status: RunStatus;
  mode: SuiteMode;
  stop_on_failure: boolean;
  gap_ms: number;
  label: string;
  started_at: string;
  finished_at?: string;
  items: SuiteRunItem[];
  error?: string;
  /** "admin", "token:<name>", "schedule:<name>" or empty. */
  started_by?: string;
}

// ---------- notifications ----------

export type NotificationKind = 'slack' | 'slack_app' | 'webhook';
export type NotificationEvent = 'run_finished' | 'suite_finished';

/**
 * A notification channel as returned by the API. The webhook URL is a
 * secret and is never sent back: only a masked form is available.
 */
export interface NotificationChannel {
  id: string;
  name: string;
  kind: NotificationKind;
  /** e.g. `https://hooks.slack.com/…a1b2`, or `xoxb-…a1b2` for a Slack app. */
  url_masked: string;
  /** Slack channel id of a slack_app channel. */
  slack_channel?: string;
  events: NotificationEvent[];
  only_failures: boolean;
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface NotificationRequest {
  name: string;
  kind: NotificationKind;
  /** Empty on update keeps the stored URL. Not used by slack_app. */
  url: string;
  /** slack_app: channel id (C…) and bot token (xoxb-…; empty on update keeps it). */
  slack_channel?: string;
  slack_token?: string;
  events: NotificationEvent[];
  only_failures: boolean;
  enabled: boolean;
}

/** A channel a finished run can be sent to (GET /api/notify-targets). */
export interface NotifyTarget {
  id: string;
  name: string;
  kind: NotificationKind;
}

/** Result of POST /api/notifications/{id}/test. */
export interface NotificationTestResult {
  ok: boolean;
  error?: string;
}

// ---------- application settings ----------

/** GET/PUT /api/settings (superadmin): effective values and the choices. */
export interface Settings {
  palette: string;
  palettes: string[];
  /** "90d", "36h0m0s", ... or "" when runs are kept forever. */
  retention: string;
  /** Base URL of links in notifications ("" = none). */
  public_url: string;
  /** Hosts, wildcards and CIDRs runs may target. */
  allowlist: string[];
  /** Where each effective value comes from: saved here ("ui") or the flag / environment the server started with. */
  sources: Record<'palette' | 'retention' | 'public_url' | 'allowlist', 'ui' | 'startup'>;
  /** False when this server cannot change the General settings while running. */
  runtime_available: boolean;
  updated_at?: string;
  updated_by?: string;
}

export interface UpdateSettingsRequest {
  palette?: string;
  retention?: string;
  public_url?: string;
  allowlist?: string[];
  /** Required to save an allowlist that contains "*" (load to any host). */
  confirm_allow_all?: boolean;
}

/** GET /api/settings/retention-preview: what a retention would delete now. */
export interface RetentionPreview {
  retention: string;
  count: number;
  oldest: { id: string; test_name: string; status: string; started_at: string }[];
}

/** One entry of the audit log (GET /api/audit). */
export interface AuditEntry {
  id: string;
  at: string;
  actor: string;
  action: string;
  target: string;
  detail: string;
}

/** GET /api/appearance (any signed-in caller). */
export interface Appearance {
  palette: string;
}

// ---------- identity & API tokens ----------

export type TokenScope = 'read' | 'run' | 'write' | 'admin';

/** GET /api/me. kind "none" = auth disabled (scope admin). */
export interface Me {
  kind: 'none' | 'master' | 'token' | 'user';
  /** Token name, or the user's email. */
  name: string;
  scope: TokenScope;
  /** The signed-in account (kind "user"). */
  user?: User;
  owner_id?: string;
}

export type UserRole = 'superadmin' | 'member';

export interface User {
  id: string;
  full_name: string;
  email: string;
  role: UserRole;
  /** "" = no security question set. */
  security_question: string;
  created_at: string;
  updated_at: string;
}

export interface RegisterRequest {
  full_name: string;
  email: string;
  password: string;
  security_question: string;
  security_answer: string;
}

/** Answer of register / login: a bearer session token ("gls_…"). */
export interface SessionResponse {
  token: string;
  expires_at: string;
  user: User;
}

export interface UpdateProfileRequest {
  current_password: string;
  full_name?: string;
  new_password?: string;
  security_question?: string;
  security_answer?: string;
}

export interface CreateUserRequest {
  full_name: string;
  email: string;
  password: string;
  role: UserRole;
}

export interface UpdateUserRequest {
  full_name: string;
  email: string;
  role: UserRole;
}

export interface APIToken {
  id: string;
  name: string;
  scope: TokenScope;
  /** First characters of the secret, e.g. "glt_abcd". */
  prefix: string;
  created_at: string;
  last_used_at?: string;
  expires_at?: string;
  /** The user who created it (none for master-token tokens). */
  owner_id?: string;
  owner_email?: string;
}

export interface CreateTokenRequest {
  name: string;
  scope: TokenScope;
  /** 0 / omitted = never, max 365. */
  expires_in_days?: number;
}

/** The secret is returned only once, by the create call. */
export interface CreateTokenResponse {
  token: APIToken;
  secret: string;
}

// ---------- data cleanup (superadmin, docs/cleanup-api.md) ----------

/** One of the largest tests in GET /api/admin/cleanup/summary. */
export interface CleanupTopTest {
  test_id: string;
  name: string;
  runs: number;
  run_seconds: number;
  /** Estimate: run-seconds x 4096 bytes. */
  est_bytes: number;
}

/** GET /api/admin/cleanup/summary. */
export interface CleanupSummary {
  /** sqlite | postgres | sqlserver | memory */
  store: string;
  /** Database size; null when the store cannot tell. */
  db_bytes: number | null;
  runs: number;
  active_runs: number;
  pinned_runs: number;
  baseline_runs: number;
  /** Runs matched by runs.filter.problem. */
  problem_runs: number;
  tests: number;
  suites: number;
  suite_runs: number;
  active_suite_runs: number;
  schedules: number;
  files: number;
  files_bytes: number;
  unused_files: number;
  unused_files_bytes: number;
  tokens: number;
  expired_tokens: number;
  /** serve -retention in seconds (0 = keep forever). */
  retention_seconds: number;
  /** The server started with GOLOAD_ALLOW_RESET=1. */
  reset_allowed: boolean;
  top_tests: CleanupTopTest[] | null;
}

export interface CleanupRunFilter {
  test_id?: string;
  statuses?: RunStatus[];
  /** started_at >= from (YYYY-MM-DD or RFC 3339). */
  from?: string;
  /** started_at <= end of that day. */
  to?: string;
  /** base_url host, www. ignored on both sides. */
  host?: string;
  /** Status error, or 0 requests, or error_rate >= 0.999. */
  problem?: boolean;
}

export interface CleanupFileItem {
  test_id: string;
  name: string;
}

/** POST /api/admin/cleanup: every section is optional, at least one must select something. */
export interface CleanupRequest {
  dry_run?: boolean;
  runs?: {
    ids?: string[];
    filter?: CleanupRunFilter;
    include_pinned?: boolean;
    include_baselines?: boolean;
  };
  tests?: { ids: string[] };
  suites?: { ids: string[] };
  suite_runs?: { ids?: string[]; suite_id?: string; all_finished?: boolean };
  schedules?: { ids: string[] };
  files?: { unused?: boolean; items?: CleanupFileItem[] };
  tokens?: { expired?: boolean; ids?: string[] };
  reset?: boolean;
}

export interface CleanupCounts {
  runs: number;
  tests: number;
  suites: number;
  suite_runs: number;
  schedules: number;
  files: number;
  tokens: number;
}

export interface CleanupSkipped {
  active: number;
  pinned: number;
  baselines: number;
}

export interface CleanupResult {
  dry_run: boolean;
  deleted: CleanupCounts;
  skipped: CleanupSkipped;
  /** Up to 200, newest first. */
  runs?: { id: string; test_name: string; started_at: string; status: RunStatus }[] | null;
  tests?: { id: string; name: string }[] | null;
  suites?: { id: string; name: string }[] | null;
  schedules?: { id: string; name: string }[] | null;
  files?: { test_id: string; test_name: string; name: string }[] | null;
  tokens?: { id: string; name: string }[] | null;
  /** Disk space was reclaimed after the cleanup. */
  reclaimed: boolean;
}

// ---------- auth profiles (internal/model/authprofiles.go) ----------

export type AuthExtractFrom = 'json' | 'header' | 'regex';

export interface AuthExtract {
  var: string;
  from: AuthExtractFrom;
  expr: string;
}

export interface AuthProfileLogin {
  /** Default POST. */
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
  extract: AuthExtract[];
  /** 0 = any status below 400. */
  expect_status: number;
}

export interface AuthAccount {
  username: string;
  /** "***" in API responses: a stored secret. Sent back unchanged it keeps the stored value. */
  password: string;
}

export interface AuthFailurePolicy {
  permanent_status: number[];
  permanent_body: string[];
  retries: number;
  between_accounts_ms: number;
  /** Seconds an account is skipped after a permanent failure (0 or missing = 900). */
  skip_seconds?: number;
}

/**
 * The part of a profile that belongs to one environment other than the base
 * one: its own login address, accounts and secret values (nothing is
 * inherited from the base environment).
 */
export interface AuthProfileEnv {
  /** Empty = the profile's top-level login URL (translated for this environment). */
  url?: string;
  /** At least one. Passwords are "***" in API responses. */
  accounts: AuthAccount[];
  /** Values are "***" in API responses. */
  secret_vars: Record<string, string>;
}

export interface AuthProfile {
  id: string;
  name: string;
  description: string;
  /** login.url, accounts and secret_vars belong to the base environment. */
  login: AuthProfileLogin;
  accounts: AuthAccount[];
  /** Values are "***" in API responses. */
  secret_vars: Record<string, string>;
  /** Environment name -> its variant; absent when the profile has none. */
  environments?: Record<string, AuthProfileEnv>;
  failure: AuthFailurePolicy;
  /** 0 = until a step answers 401. */
  ttl_seconds: number;
  created_at: string;
  updated_at: string;
}

/** Body of POST / PUT /api/auth-profiles (the server sets id and timestamps). */
export type AuthProfileRequest = Omit<AuthProfile, 'id' | 'created_at' | 'updated_at'>;

/** The master's cache state of a profile. */
export interface AuthProfileStatus {
  cached: boolean;
  account?: string;
  obtained_at?: string;
  expires_at?: string;
  /** Login requests sent since the server started. */
  logins: number;
  last_error?: string;
  last_error_at?: string;
}

/** What the API returns: the profile with secrets masked, plus its cache status. */
export interface AuthProfileView extends AuthProfile {
  /** Cache state of the base environment. */
  status: AuthProfileStatus;
  /** Cache state of the other environments (only those with a state or a variant). */
  env_status?: Record<string, AuthProfileStatus>;
}

/** Result of POST /api/auth-profiles/{id}/test. */
export interface AuthProfileTryResult {
  ok: boolean;
  /** The environment that was tried; absent for the base one. */
  environment?: string;
  account?: string;
  error?: string;
  status: AuthProfileStatus;
}

// ---------- environments (GET: read scope, PUT: admin) ----------
// Layout (version 2): variables are the rows of the table, environments its
// columns; each environment holds its own value of every variable. Tests use
// a value as {{env.KEY}} (docs/environments-plan.md, internal/environ).

/** Base environment address → this environment's address (derived by the server on read). */
export interface HostMapping {
  from: string;
  to: string;
}

/** Base environment auth profile → this environment's (derived by the server on read). */
export interface ProfileMapping {
  from: string;
  to: string;
}

/** url = origin only (scheme://host[:port]), profile = auth profile name, text = any string. */
export type EnvVarType = 'url' | 'profile' | 'text';

export interface EnvVar {
  /** ^[A-Za-z][A-Za-z0-9_-]{0,59}$, unique; used in tests as {{env.KEY}}. */
  key: string;
  type: EnvVarType;
  description?: string;
}

export interface Environment {
  /** ^[a-z0-9][a-z0-9-]{0,39}$ */
  name: string;
  label?: string;
  description?: string;
  enabled: boolean;
  /** The environment the tests are written for: exactly one, never disabled. */
  base?: boolean;
  /** Value of each variable by key; '' or missing = not available in this environment. */
  values: Record<string, string>;
  /** Derived by the server on read; ignored on write (the client sends none). */
  hosts: HostMapping[];
  profiles: ProfileMapping[];
}

export interface EnvironmentConfig {
  /** EnvironmentConfigVersion (2); send back what GET returned. */
  version: number;
  /** Preselected in the UI and used by runs that name no environment. */
  default: string;
  variables: EnvVar[];
  environments: Environment[];
  updated_at?: string;
  updated_by?: string;
  /** False while the built-in defaults are in use (nothing saved yet). */
  stored: boolean;
}

/** An environment as sent in PUT /api/environments (no derived fields). */
export type EnvironmentPut = Omit<Environment, 'hosts' | 'profiles'>;

/** Body of PUT /api/environments. */
export interface EnvironmentConfigPut {
  version: number;
  default: string;
  variables: EnvVar[];
  environments: EnvironmentPut[];
}

// ---------- import (POST /api/admin/import) ----------

/** What an import does (or would do) with one item. */
export type ImportAction = 'create' | 'overwrite' | 'skip' | 'error';

export interface ImportTestItem {
  name: string;
  action: ImportAction;
  files: number;
  warnings?: string[];
  error?: string;
}

export interface ImportAuthProfileItem {
  name: string;
  action: ImportAction;
  /** 'missing' = the ZIP carries no passwords for this profile. */
  secrets: 'included' | 'missing';
  error?: string;
}

export interface ImportSuiteItem {
  name: string;
  action: ImportAction;
  missing_tests?: string[];
  error?: string;
}

export interface ImportScheduleItem {
  name: string;
  test: string;
  action: 'create' | 'skip' | 'error';
  error?: string;
}

export interface ImportEnvironmentsItem {
  action: 'set' | 'skip' | 'error';
  reason?: string;
  error?: string;
}

export interface ImportSummary {
  create: number;
  overwrite: number;
  skip: number;
  error: number;
}

export interface ImportReport {
  /** False for a preview (nothing was written), true after mode=apply. */
  applied: boolean;
  source_version?: string;
  exported_at?: string;
  summary: ImportSummary;
  tests: ImportTestItem[];
  auth_profiles: ImportAuthProfileItem[];
  suites: ImportSuiteItem[];
  schedules: ImportScheduleItem[];
  environments: ImportEnvironmentsItem;
  warnings: string[];
}

export type ImportMode = 'preview' | 'apply';
export type ImportConflict = 'skip' | 'overwrite';

export interface ImportOptions {
  passphrase?: string;
  mode: ImportMode;
  onConflict: ImportConflict;
}
