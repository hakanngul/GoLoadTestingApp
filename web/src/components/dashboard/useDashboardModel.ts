// The model the shared cards render (DashboardModel): the dashboard's data
// plus everything derived from it. Used by the dashboard page and by every
// page that lets the user add shared cards.
import { useMemo } from 'react';
import {
  activeRows,
  computeDashboardKpis,
  mergeErrorGroups,
  testHealth,
  type ActiveRow,
  type DashboardKpis,
  type DashboardRaw,
  type TestHealth,
} from '../../lib/dashboard';
import { useDashboardData, type DashboardDataOptions } from '../../lib/dashboardData';
import { useNow } from '../../lib/hooks';
import { useCan } from '../../lib/me';
import { endpointRows, errorBreakdown, runDurationSec, sloRows } from '../../lib/reports2';
import type { EndpointRow, SloRow } from '../../lib/reports2';
import type { DashboardModel } from './types';

const DAY_MS = 86_400_000;

interface Parts {
  kpis: DashboardKpis | null;
  slo: SloRow[];
  endpoints: EndpointRow[];
  errors: DashboardModel['errors'];
  health: TestHealth | null;
}

const EMPTY_ERRORS: DashboardModel['errors'] = {
  period: { slices: [], total: 0 },
  lastRun: { slices: [], total: 0 },
  periodRuns: [],
  periodFailed: 0,
  lastRunFailed: false,
};

const EMPTY_PARTS: Parts = {
  kpis: null,
  slo: [],
  endpoints: [],
  errors: EMPTY_ERRORS,
  health: null,
};

/** Everything that follows the data (not the clock). May throw. */
function computeParts(raw: DashboardRaw): Parts {
  const focus = raw.focus;
  const kpis = computeDashboardKpis(raw);
  const slo = sloRows(focus?.report?.thresholds ?? focus?.run.thresholds);
  const summary = focus ? (focus.report?.summary ?? focus.run.summary) : undefined;
  const endpoints =
    focus && summary ? endpointRows(summary, focus.run.yaml, runDurationSec(focus.run, focus.points)) : [];
  const errors: DashboardModel['errors'] = {
    period: errorBreakdown(mergeErrorGroups(raw.periodErrors)),
    lastRun: focus ? errorBreakdown(focus.errorGroups) : EMPTY_ERRORS.lastRun,
    periodRuns: raw.periodErrors,
    periodFailed: raw.periodErrorsFailed,
    lastRunFailed: focus?.errorGroupsFailed ?? false,
  };
  const since = raw.fetchedAt - raw.days * DAY_MS;
  const periodRuns = raw.runs.filter((r) => Date.parse(r.started_at) >= since);
  const health = testHealth(focus, slo, raw.workers, periodRuns);
  return { kpis, slo, endpoints, errors, health };
}

export function useDashboardModel(opts: DashboardDataOptions) {
  const canRun = useCan('run');
  const canWrite = useCan('write');
  const data = useDashboardData(opts);
  const { raw, loading, error, stale, lastSuccess, refresh } = data;
  const days = opts.days;
  const running = raw ? raw.active.length : 0;
  const now = useNow(running > 0 ? 1000 : 30000);

  const parts = useMemo<{ parts: Parts; error: unknown }>(() => {
    if (!raw) return { parts: EMPTY_PARTS, error: null };
    try {
      return { parts: computeParts(raw), error: null };
    } catch (e) {
      return { parts: EMPTY_PARTS, error: e };
    }
  }, [raw]);

  const rows = useMemo<{ rows: ActiveRow[]; error: unknown }>(() => {
    if (!raw) return { rows: [], error: null };
    try {
      return { rows: activeRows(raw.active, now), error: null };
    } catch (e) {
      return { rows: [], error: e };
    }
  }, [raw, now]);

  const model = useMemo<DashboardModel>(
    () => ({
      raw,
      loading,
      error,
      stale,
      lastSuccess,
      now,
      days,
      ...parts.parts,
      activeRows: rows.rows,
      refresh,
      can: { run: canRun, write: canWrite },
    }),
    [raw, loading, error, stale, lastSuccess, now, days, parts.parts, rows.rows, refresh, canRun, canWrite],
  );

  return { model, running, calcError: parts.error ?? rows.error };
}
