// Contract between the dashboard page, the widget grid and the widgets.
import type { ActiveRow, DashboardKpis, DashboardRaw, RunErrorGroups, TestHealth } from '../../lib/dashboard';
import type { EndpointRow, ErrorSlice, SloRow } from '../../lib/reports2';

/** Everything a widget may render, computed once per refresh by the page. */
export interface DashboardModel {
  /** null until the first successful load. */
  raw: DashboardRaw | null;
  loading: boolean;
  /** Error of the last refresh (data may still be the previous successful one). */
  error: unknown;
  /** The data is older than the last refresh attempt (that attempt failed). */
  stale: boolean;
  /** Epoch ms of the last successful refresh; null before the first. */
  lastSuccess: number | null;
  now: number;
  days: number;
  kpis: DashboardKpis | null;
  activeRows: ActiveRow[];
  /** SLO rows of the focus run ([] when it defines no thresholds). */
  slo: SloRow[];
  /** Endpoints of the focus run (reports2.endpointRows). */
  endpoints: EndpointRow[];
  /** Error breakdowns: merged over the period and for the focus run. */
  errors: {
    /** Merged over raw.periodErrors (mergeErrorGroups -> errorBreakdown). */
    period: { slices: ErrorSlice[]; total: number };
    /** The focus run (errorBreakdown of focus.errorGroups). */
    lastRun: { slices: ErrorSlice[]; total: number };
    /** For drill-down (runsForSlice). */
    periodRuns: RunErrorGroups[];
    /** Runs of the period whose error groups could not be loaded. */
    periodFailed: number;
    /** The focus run's error groups could not be loaded. */
    lastRunFailed: boolean;
  };
  health: TestHealth | null;
  /** Re-fetch now. */
  refresh: () => void;
  /** Whether the signed-in caller may start/stop runs (scope run) and edit tests (scope write). */
  can: { run: boolean; write: boolean };
}

export interface WidgetProps {
  model: DashboardModel;
  /** Current width in grid columns (out of 12), to adapt density. */
  span: number;
}
