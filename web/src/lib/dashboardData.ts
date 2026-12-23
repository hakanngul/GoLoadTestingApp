// Dashboard data: one refresh = the dashboard's raw inputs, fetched with the
// existing API (no dashboard-specific endpoint). The hook polls, never
// overlaps requests, ignores results of superseded requests and keeps the
// previous data (marked stale) when a refresh fails.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client';
import { t } from '../i18n/index.ts';
import { DEFAULT_WINDOW } from './report';
import { isFinished, type ErrorGroup, type MetricPoint, type Run } from '../api/types';
import { pickFocusRun, type DashboardRaw, type FocusRunData, type LiveRunData, type RunErrorGroups } from './dashboard';

/** Most active runs the dashboard follows in detail. */
const MAX_ACTIVE = 5;
/** Most finished runs of the period whose error groups are loaded. */
const MAX_PERIOD_ERROR_RUNS = 30;
/** Parallel error-group requests. */
const ERROR_FETCH_CONCURRENCY = 6;
/** Poll interval while a run is active. */
const LIVE_POLL_SEC = 5;
const DAY_MS = 86_400_000;

export interface DashboardDataOptions {
  days: number;
  /** Extra data the cards on the dashboard need (see layoutNeeds). */
  needs: { focusRun: boolean; errorGroups: boolean };
  autoRefresh: boolean;
  intervalSec: number;
  /** False: fetch nothing (a page whose cards need no dashboard data). Default true. */
  enabled?: boolean;
}

export interface DashboardData {
  /** Last successful data for the current period; null before the first load. */
  raw: DashboardRaw | null;
  /** A request is running and there is no data to show yet. */
  loading: boolean;
  /** Error of the last refresh (data may still be the previous successful one). */
  error: unknown;
  /** The last refresh failed and `raw` is older than that attempt. */
  stale: boolean;
  /** Epoch ms of the last successful refresh. */
  lastSuccess: number | null;
  refresh: () => void;
}

function isActive(r: Run): boolean {
  return r.status === 'queued' || r.status === 'running';
}

function byNewest(a: Run, b: Run): number {
  return Date.parse(b.started_at) - Date.parse(a.started_at);
}

/** Runs `fn` over `items` with at most `limit` calls in flight; results keep the input order. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

async function fetchDashboard(days: number, needs: DashboardDataOptions['needs']): Promise<DashboardRaw> {
  const [tests, runsRaw, overview, overviewPrev, workers, schedules] = await Promise.all([
    api.listTests(),
    api.listRuns({ limit: 200 }),
    api.overview(days),
    api.overview(Math.min(2 * days, 365)),
    api.listWorkers(),
    // Optional: the dashboard still works when the schedule list is unavailable.
    api.listSchedules().catch(() => null),
  ]);
  const runs = [...runsRaw].sort(byNewest);

  const metrics = new Map<string, MetricPoint[]>();
  const activeRuns = runs.filter(isActive).slice(0, MAX_ACTIVE);
  const active: LiveRunData[] = await Promise.all(
    activeRuns.map(async (run) => {
      const points = await api.runMetrics(run.id);
      metrics.set(run.id, points);
      return { run, points };
    }),
  );

  // Focus: the first active run; when a card asks for it, else the newest
  // finished run of the period.
  let focus: FocusRunData | null = null;
  const since = Date.now() - days * DAY_MS;
  const focusRun: Run | undefined = activeRuns[0] ?? pickFocusRun(runs, days, Date.now(), needs.focusRun);
  if (focusRun) {
    let errorGroupsFailed = false;
    const [points, report, errorGroups] = await Promise.all([
      metrics.get(focusRun.id) ?? api.runMetrics(focusRun.id),
      api.runReport(focusRun.id, DEFAULT_WINDOW).catch(() => null),
      needs.errorGroups
        ? api.runErrorGroups(focusRun.id).catch((): ErrorGroup[] => {
            errorGroupsFailed = true;
            return [];
          })
        : Promise.resolve([] as ErrorGroup[]),
    ]);
    focus = { run: focusRun, live: isActive(focusRun), points, report, errorGroups, errorGroupsFailed };
  }

  // Error groups of the finished runs of the period that had errors (newest
  // first); only when the error card is on the dashboard.
  const periodRuns = needs.errorGroups
    ? runs
        .filter((r) => isFinished(r.status) && Date.parse(r.started_at) >= since && (r.summary?.errors ?? 0) > 0)
        .slice(0, MAX_PERIOD_ERROR_RUNS)
    : [];
  let periodErrorsFailed = 0;
  const loaded = await mapLimit(periodRuns, ERROR_FETCH_CONCURRENCY, async (run): Promise<RunErrorGroups | null> => {
    try {
      return { run, groups: await api.runErrorGroups(run.id) };
    } catch {
      periodErrorsFailed++;
      return null;
    }
  });
  const periodErrors = loaded.filter((x): x is RunErrorGroups => x !== null);

  return {
    fetchedAt: Date.now(),
    days,
    tests,
    runs,
    overview,
    overviewPrev,
    workers,
    schedules,
    loadedNeeds: needs,
    active,
    focus,
    periodErrors,
    periodErrorsFailed,
  };
}

interface Loaded {
  raw: DashboardRaw | null;
  /** Set when the last refresh failed. */
  error: unknown;
}

export function useDashboardData(opts: DashboardDataOptions): DashboardData {
  const { days, autoRefresh, intervalSec, enabled = true } = opts;
  const { focusRun: needFocus, errorGroups: needErrors } = opts.needs;
  const [loaded, setLoaded] = useState<Loaded>({ raw: null, error: null });
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const inFlight = useRef(false);

  // A response that arrives after unmount or after a newer request is ignored.
  useEffect(
    () => () => {
      seq.current++;
    },
    [],
  );

  const load = useCallback(
    (force: boolean) => {
      if (!enabled || (inFlight.current && !force)) return;
      const mine = ++seq.current;
      inFlight.current = true;
      setBusy(true);
      fetchDashboard(days, { focusRun: needFocus, errorGroups: needErrors }).then(
        (raw) => {
          if (mine !== seq.current) return;
          inFlight.current = false;
          setBusy(false);
          setLoaded({ raw, error: null });
        },
        (err: unknown) => {
          if (mine !== seq.current) return;
          inFlight.current = false;
          setBusy(false);
          setLoaded((prev) => ({ raw: prev.raw, error: err ?? new Error(t('dashboard:data.refreshFailed')) }));
        },
      );
    },
    [days, needFocus, needErrors, enabled],
  );

  // First load, and a new request whenever the period changes.
  useEffect(() => {
    load(true);
  }, [load]);

  // Data of another period is never shown under the current filter.
  const raw = loaded.raw && loaded.raw.days === days ? loaded.raw : null;
  const hasActive = !!raw && raw.active.length > 0;

  useEffect(() => {
    if (!autoRefresh || !enabled) return;
    const tick = () => {
      if (!document.hidden) load(false);
    };
    const ms = (hasActive ? LIVE_POLL_SEC : Math.max(1, intervalSec)) * 1000;
    const h = window.setInterval(tick, ms);
    const onVisible = () => {
      if (!document.hidden) load(false);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(h);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [autoRefresh, enabled, intervalSec, hasActive, load]);

  const refresh = useCallback(() => load(false), [load]);

  return useMemo(
    () => ({
      raw,
      loading: busy && raw === null,
      error: loaded.error,
      stale: loaded.error != null && raw !== null,
      lastSuccess: raw ? raw.fetchedAt : null,
      refresh,
    }),
    [raw, busy, loaded.error, refresh],
  );
}
