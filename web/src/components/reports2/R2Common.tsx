// Shared model and small building blocks of the Reports 2 dashboard.
import type { ReactNode } from 'react';
import type { TFunction } from 'i18next';
import { t } from '../../i18n/index.ts';
import { dateLocale, localDecimal } from '../../i18n/lang.ts';
import type { ErrorGroup, MetricPoint, Run, RunReport, Summary } from '../../api/types';
import { fmtMs, fmtPct, fmtRps } from '../../lib/format';
import type {
  Anomaly,
  BaselineDiff,
  EndpointRow,
  ErrorSlice,
  Kpis,
  LoadGeneratorResources,
  Recommendation,
  ReferenceSource,
  SloRow,
} from '../../lib/reports2';
import { ownCard } from '../../lib/sharedCards';
import type { CardMeta, CardSpan } from '../../lib/pageLayout';
import { Icon } from '../ui';
import type { ChartRow } from './R2Charts';

export type R2CardKey =
  | 'kpis'
  | 'rpsVus'
  | 'latency'
  | 'slo'
  | 'result'
  | 'errors'
  | 'errorsDetail'
  | 'resources'
  | 'topEndpoints'
  | 'endpoints'
  | 'errorTrend'
  | 'vuProfile'
  | 'baseline'
  | 'recs'
  | 'recent'
  | 'distribution'
  | 'slowest'
  | 'mostErrors'
  | 'anomalies';

/** A catalog card of the run report; its title and description come from `r2.cards.<key>`. */
export function r2Card(t: TFunction<'reports'>, id: string, key: R2CardKey, spans: CardSpan[], defaultSpan: CardSpan): CardMeta {
  return ownCard(id, t(`r2.cards.${key}.title`), t(`r2.cards.${key}.desc`), spans, defaultSpan);
}

/** Everything the tabs render, computed once by the page. */
export interface R2Model {
  run: Run;
  report: RunReport | undefined;
  summary: Summary;
  points: MetricPoint[];
  rows: ChartRow[];
  hasP90: boolean;
  kpis: Kpis;
  endpoints: EndpointRow[];
  errors: { slices: ErrorSlice[]; total: number };
  groups: ErrorGroup[];
  groupsLoading: boolean;
  slo: SloRow[];
  anomalies: Anomaly[];
  resources: LoadGeneratorResources;
  reference: R2Reference;
  recommendations: Recommendation[];
  /** Recent finished runs of the same test, newest first (incl. this run). */
  sameTest: Run[];
  targetUnit: string;
}

export type R2Reference =
  | { state: 'loading' }
  | { state: 'none' }
  | { state: 'error'; error: unknown }
  | { state: 'ready'; source: ReferenceSource; run: Run; summary: Summary; diff: BaselineDiff };

/** Card with a head (title, optional sub text and extra) and a body. */
export function R2Card({
  title,
  icon,
  sub,
  extra,
  children,
  className = '',
  bodyClass = 'card-body',
  id,
}: {
  title: ReactNode;
  icon?: string;
  sub?: ReactNode;
  extra?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClass?: string;
  id?: string;
}) {
  return (
    <section id={id} className={`card r2-card ${className}`}>
      <div className="card-head">
        {icon && (
          <span className="r2-card-icon">
            <Icon name={icon} size={14} />
          </span>
        )}
        <h2>{title}</h2>
        {sub && <span className="muted r2-card-sub">{sub}</span>}
        <span className="spacer" />
        {extra}
      </div>
      <div className={bodyClass}>{children}</div>
    </section>
  );
}

export function R2Empty({ title, children }: { title?: string; children?: ReactNode }) {
  return (
    <div className="empty r2-empty">
      {title && <strong>{title}</strong>}
      {children}
    </div>
  );
}

/** Horizontal bar 0..1 with a tone. */
export function Meter({ value, tone, label }: { value: number; tone: 'good' | 'warn' | 'bad' | 'info' | 'accent'; label?: string }) {
  const v = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
  return (
    <div
      className="r2-meter"
      role="meter"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(v * 100)}
      aria-label={label}
    >
      <div className={`r2-meter-fill ${tone}`} style={{ width: `${v * 100}%` }} />
    </div>
  );
}

/** Formats an SLO target / actual by its metric name. */
export function fmtSloValue(metric: string, v: number): string {
  const m = metric.replace(/ vs baseline$/, '').toLowerCase();
  if (m.includes('error') || m.includes('success') || m.includes('rate')) return fmtPct(v);
  if (m.includes('rps') || m.includes('throughput')) return `${fmtRps(v)} ${t('reports:unit.reqPerSec')}`;
  return fmtMs(v);
}

/** Signed percent change of a fraction ("+12.3%", "+%12,3" in Turkish); "—" for null. */
export function fmtSignedPct(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return '—';
  const p = v * 100;
  const value = localDecimal(Math.abs(p).toFixed(Math.abs(p) >= 10 ? 1 : 2));
  return `${p > 0 ? '+' : p < 0 ? '−' : ''}${t('reports:fmt.pct', { value })}`;
}

/** A whole-number percentage of a fraction (0.5 -> "50%", "%50" in Turkish). */
export function fmtWholePct(fraction: number): string {
  return t('reports:fmt.pct', { value: Math.round(fraction * 100) });
}

/** Signed percentage points of a fraction ("+0.31 p.p."). */
export function fmtSignedPP(v: number): string {
  if (!Number.isFinite(v)) return '—';
  const p = v * 100;
  return `${p > 0 ? '+' : p < 0 ? '−' : ''}${localDecimal(Math.abs(p).toFixed(2))} ${t('reports:unit.pp')}`;
}

export function MethodBadge({ method }: { method: string }) {
  if (!method) return <span className="muted">—</span>;
  return <span className={`method r2-method ${method.toUpperCase()}`}>{method.toUpperCase()}</span>;
}

/** "14:00:05 – 14:10:07" of a run (end = finished_at, else start + duration). */
export function fmtTimeRange(run: Run, durationSec: number): string {
  const a = Date.parse(run.started_at);
  if (!Number.isFinite(a)) return '—';
  const b = run.finished_at ? Date.parse(run.finished_at) : a + Math.max(0, durationSec) * 1000;
  const clock = (ms: number) => new Date(ms).toLocaleTimeString(dateLocale());
  return `${clock(a)} – ${Number.isFinite(b) ? clock(b) : '…'}`;
}
