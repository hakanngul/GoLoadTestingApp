// Reports 2 > Diagnostics: endpoint table, slowest / most errors, error
// breakdown with drill-down, anomalies and resource utilization.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { usePalette } from '../charts';
import { CardPage } from '../cards/CardPage';
import type { CardSpan } from '../../lib/pageLayout';
import { pageCatalog } from '../../lib/sharedCards';
import { FailuresTable, fmtOffsetCell } from '../livestats';
import { Icon } from '../ui';
import { fmtClock, fmtInt, fmtMs, fmtPct, fmtRps } from '../../lib/format';
import { mostErrorEndpoints, slowestEndpoints, type Anomaly, type EndpointRow } from '../../lib/reports2';
import { ErrorDonut, sliceColor } from './R2Charts';
import { fmtWholePct, MethodBadge, r2Card, type R2CardKey, Meter, R2Card, R2Empty, type R2Model } from './R2Common';

/** URL parameter that hands an error slice over to the Diagnostics tab. */
export const SLICE_PARAM = 'slice';

/** The card catalog; built when the tab renders so the text follows the language. */
function buildCatalog(t: TFunction<'reports'>) {
  const c = (id: string, key: R2CardKey, spans: CardSpan[], span: CardSpan) => r2Card(t, id, key, spans, span);
  return pageCatalog([
    c('r2-endpoints', 'endpoints', [8, 12], 12),
    c('r2-slowest', 'slowest', [4, 6, 12], 6),
    c('r2-most-errors', 'mostErrors', [4, 6, 12], 6),
    c('r2-errors', 'errorsDetail', [6, 8, 12], 12),
    c('r2-anomalies', 'anomalies', [6, 8, 12], 12),
    c('r2-resources', 'resources', [4, 6, 12], 12),
  ]);
}

export function DiagnosticsTab({ m }: { m: R2Model }) {
  const { t } = useTranslation('reports');
  const catalog = useMemo(() => buildCatalog(t), [t]);
  const [params] = useSearchParams();
  const initialSlice = params.get(SLICE_PARAM);
  return (
    <CardPage
      pageId="reports2.diagnostics"
      catalog={catalog}
      own={{
        'r2-endpoints': () => <EndpointTable rows={m.endpoints} />,
        'r2-slowest': () => <SlowestList rows={m.endpoints} />,
        'r2-most-errors': () => <MostErrorsList rows={m.endpoints} />,
        'r2-errors': () => <ErrorBreakdownCard m={m} initialSlice={initialSlice} />,
        'r2-anomalies': () => <AnomaliesCard items={m.anomalies} />,
        'r2-resources': () => <ResourcesCard m={m} />,
      }}
    />
  );
}

// ---------- endpoint table ----------

type SortKey = 'idx' | 'name' | 'requests' | 'rps' | 'successRate' | 'p50Ms' | 'p90Ms' | 'p95Ms' | 'p99Ms' | 'errors';
interface Sort {
  key: SortKey;
  dir: 'asc' | 'desc';
}

function columns(t: TFunction<'reports'>): { key: SortKey; label: string; num?: boolean }[] {
  return [
    { key: 'idx', label: '#', num: true },
    { key: 'name', label: t('r2.endpoints.cols.endpoint') },
    { key: 'requests', label: t('r2.endpoints.cols.requests'), num: true },
    { key: 'rps', label: t('r2.endpoints.cols.avgRps'), num: true },
    { key: 'successRate', label: t('r2.endpoints.cols.success'), num: true },
    { key: 'p50Ms', label: 'P50', num: true },
    { key: 'p90Ms', label: 'P90', num: true },
    { key: 'p95Ms', label: 'P95', num: true },
    { key: 'p99Ms', label: 'P99', num: true },
    { key: 'errors', label: t('r2.endpoints.cols.errors'), num: true },
  ];
}

const endpointName = (r: EndpointRow) => r.path || r.step;

/**
 * The endpoint table. With `limit` it is the compact Overview variant: the
 * top `limit` endpoints by requests, plus an optional "View all" link.
 */
export function EndpointTable({ rows, limit, viewAllTo }: { rows: EndpointRow[]; limit?: number; viewAllTo?: string }) {
  const { t } = useTranslation('reports');
  const [sort, setSort] = useState<Sort>({ key: 'idx', dir: 'asc' });
  const compact = limit !== undefined;
  const shown = useMemo(
    () => (compact ? [...rows].sort((a, b) => b.requests - a.requests).slice(0, Math.max(0, limit ?? 0)) : rows),
    [rows, compact, limit],
  );
  const indexed = useMemo(() => shown.map((r, i) => ({ r, idx: i + 1 })), [shown]);
  const slowestStep = useMemo(() => {
    let best: EndpointRow | undefined;
    for (const r of rows) if (r.requests > 0 && (!best || r.p95Ms > best.p95Ms)) best = r;
    return rows.length > 1 ? best?.step : undefined;
  }, [rows]);
  const sorted = useMemo(() => {
    const val = (x: { r: EndpointRow; idx: number }): number | string =>
      sort.key === 'idx' ? x.idx : sort.key === 'name' ? endpointName(x.r).toLowerCase() : x.r[sort.key];
    const out = [...indexed].sort((a, b) => {
      const va = val(a);
      const vb = val(b);
      const c = typeof va === 'string' && typeof vb === 'string' ? va.localeCompare(vb) : Number(va) - Number(vb);
      return sort.dir === 'asc' ? c : -c;
    });
    return out;
  }, [indexed, sort]);
  const toggle = (key: SortKey) =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'idx' || key === 'name' ? 'asc' : 'desc' }));

  return (
    <R2Card
      title={compact ? t('r2.endpoints.topTitle') : t('r2.cards.endpoints.title')}
      icon="server"
      sub={
        compact ? (rows.length > 0 ? t('r2.endpoints.topSub', { shown: shown.length, total: rows.length }) : undefined) : t('r2.endpoints.sub')
      }
      extra={
        compact && viewAllTo && rows.length > 0 ? (
          <Link className="btn ghost sm" to={viewAllTo} replace>
            {t('r2.endpoints.viewAll')}
          </Link>
        ) : undefined
      }
      className={compact ? 'r2-endpoints-card compact' : ''}
      bodyClass=""
    >
      {rows.length === 0 ? (
        <R2Empty>{t('r2.endpoints.none')}</R2Empty>
      ) : (
        <div className="table-wrap">
          <table className="t compact r2-endpoints">
            <thead>
              <tr>
                {columns(t).map((c) => (
                  <th
                    key={c.key}
                    className={c.num ? 'num' : ''}
                    aria-sort={sort.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                  >
                    <button className={`r2-sort ${sort.key === c.key ? 'on' : ''}`} onClick={() => toggle(c.key)}>
                      {c.label}
                      {sort.key === c.key && <Icon name={sort.dir === 'asc' ? 'up' : 'down'} size={11} />}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sorted.map(({ r, idx }) => {
                const slow = r.step === slowestStep;
                return (
                  <tr key={r.step} className={slow ? 'r2-row-slow' : ''}>
                    <td className="num muted">{idx}</td>
                    <td className="r2-ep-cell">
                      <div className="r2-ep">
                        <MethodBadge method={r.method} />
                        <span className="r2-ep-name mono" title={endpointName(r)}>
                          {endpointName(r)}
                        </span>
                        {slow && <span className="badge plain warn">{t('r2.endpoints.slowest')}</span>}
                      </div>
                      {r.path && <div className="r2-ep-step">{r.step}</div>}
                    </td>
                    <td className="num">{fmtInt(r.requests)}</td>
                    <td className="num">{fmtRps(r.rps)}</td>
                    <td className={`num ${r.successRate < 0.99 ? 'bad' : ''}`}>{r.requests ? fmtPct(r.successRate) : '—'}</td>
                    <td className="num">{fmtMs(r.p50Ms)}</td>
                    <td className="num">{fmtMs(r.p90Ms)}</td>
                    <td className="num" style={{ fontWeight: 600 }}>
                      {fmtMs(r.p95Ms)}
                    </td>
                    <td className="num">{fmtMs(r.p99Ms)}</td>
                    <td className={`num ${r.errors > 0 ? 'bad' : 'muted'}`}>{fmtInt(r.errors)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </R2Card>
  );
}

// ---------- mini lists ----------

function BarList({ items }: { items: { key: string; method: string; name: string; value: number; text: string; tone: 'warn' | 'bad' }[] }) {
  const max = Math.max(0, ...items.map((i) => i.value));
  return (
    <ol className="r2-barlist">
      {items.map((it) => (
        <li key={it.key}>
          <div className="r2-barlist-top">
            <MethodBadge method={it.method} />
            <span className="r2-barlist-name mono" title={it.name}>
              {it.name}
            </span>
            <span className="num r2-barlist-v">{it.text}</span>
          </div>
          <Meter value={max > 0 ? it.value / max : 0} tone={it.tone} label={`${it.name}: ${it.text}`} />
        </li>
      ))}
    </ol>
  );
}

export function SlowestList({ rows }: { rows: EndpointRow[] }) {
  const { t } = useTranslation('reports');
  const items = slowestEndpoints(rows).map((r) => ({
    key: r.step,
    method: r.method,
    name: endpointName(r),
    value: r.p95Ms,
    text: `P95 ${fmtMs(r.p95Ms)}`,
    tone: 'warn' as const,
  }));
  return (
    <R2Card title={t('r2.cards.slowest.title')} icon="clock" sub={t('r2.slowest.sub')}>
      {items.length === 0 ? <R2Empty>{t('r2.slowest.none')}</R2Empty> : <BarList items={items} />}
    </R2Card>
  );
}

export function MostErrorsList({ rows }: { rows: EndpointRow[] }) {
  const { t } = useTranslation('reports');
  const items = mostErrorEndpoints(rows).map((r) => ({
    key: r.step,
    method: r.method,
    name: endpointName(r),
    value: r.errors,
    text: `${fmtInt(r.errors)} · ${fmtPct(r.errorRate)}`,
    tone: 'bad' as const,
  }));
  return (
    <R2Card title={t('r2.cards.mostErrors.title')} icon="alert" sub={t('r2.mostErrors.sub')}>
      {items.length === 0 ? <R2Empty>{t('r2.mostErrors.none')}</R2Empty> : <BarList items={items} />}
    </R2Card>
  );
}

// ---------- error breakdown ----------

/**
 * Error donut + legend. In Diagnostics a slice selects its drill-down
 * (`initialSlice` preselects one). With `onPick` it is the compact Overview
 * variant: no drill-down, picking a slice calls `onPick(key)` instead.
 */
export function ErrorBreakdownCard({
  m,
  initialSlice = null,
  onPick,
}: {
  m: R2Model;
  initialSlice?: string | null;
  onPick?: (key: string) => void;
}) {
  const { t } = useTranslation('reports');
  const pal = usePalette();
  const compact = !!onPick;
  const [selected, setSelected] = useState<string | null>(compact ? null : initialSlice);
  const { slices, total } = m.errors;
  const sel = slices.find((s) => s.key === selected) ?? null;
  const pick = (key: string | null) => {
    if (onPick) {
      if (key) onPick(key);
    } else setSelected(key);
  };

  // Bring a slice handed over from the Overview into view once it is loaded.
  const scrolled = useRef(false);
  const handedOver = !compact && !!initialSlice && !!sel && sel.key === initialSlice;
  useEffect(() => {
    if (!handedOver || scrolled.current) return;
    scrolled.current = true;
    document.getElementById(BREAKDOWN_ID)?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  }, [handedOver]);

  const body =
    m.groupsLoading && slices.length === 0 ? (
      <div className="loading">
        <span className="spinner" /> {t('r2.breakdown.loading')}
      </div>
    ) : total === 0 ? (
      <R2Empty title={t('r2.breakdown.noneTitle')}>{t('r2.breakdown.noneBody')}</R2Empty>
    ) : (
      <>
        <div className={`r2-breakdown ${compact ? 'compact' : ''}`}>
          <ErrorDonut slices={slices} total={total} selected={selected} onSelect={pick} size={compact ? 132 : 190} />
          <ul className="r2-legend" aria-label={t('r2.breakdown.types')}>
            {slices.map((s, i) => (
              <li key={s.key}>
                <button
                  className={`r2-legend-row ${selected === s.key ? 'on' : ''} ${selected && selected !== s.key ? 'dim' : ''}`}
                  aria-pressed={compact ? undefined : selected === s.key}
                  title={compact ? t('r2.breakdown.open', { label: s.label }) : undefined}
                  onClick={() => pick(selected === s.key ? null : s.key)}
                >
                  <i style={{ background: sliceColor(pal, s, i) }} />
                  <span className="r2-legend-label">{s.label}</span>
                  <span className="num r2-legend-count">{fmtInt(s.count)}</span>
                  <span className="num muted r2-legend-share">{fmtPct(s.share, 1)}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
        {compact ? (
          <div className="hint r2-drill-hint">{t('r2.breakdown.hintCompact')}</div>
        ) : sel ? (
          <div className="r2-drill">
            <div className="r2-drill-head">
              <strong>{sel.label}</strong>
              <span className="muted num">
                {t('r2.breakdown.errorsInGroups', {
                  errors: t('charts.errorCount', { count: sel.count, n: fmtInt(sel.count) }),
                  groups: t('r2.breakdown.groups', { count: sel.groups.length }),
                })}
              </span>
              <span className="spacer" />
              <button className="btn ghost sm" onClick={() => setSelected(null)}>
                <Icon name="x" size={12} /> {t('r2.breakdown.clear')}
              </button>
            </div>
            <FailuresTable groups={sel.groups} fmtTime={(iso) => fmtOffsetCell(iso, m.run.started_at)} maxHeight={360} />
          </div>
        ) : (
          <div className="hint r2-drill-hint">{t('r2.breakdown.hint')}</div>
        )}
      </>
    );

  return (
    <R2Card
      id={compact ? undefined : BREAKDOWN_ID}
      title={t('r2.cards.errors.title')}
      icon="alert"
      sub={compact ? t('r2.breakdown.subCompact') : t('r2.breakdown.sub')}
      className={compact ? 'compact' : ''}
    >
      {body}
    </R2Card>
  );
}

const BREAKDOWN_ID = 'r2-error-breakdown';

// ---------- anomalies ----------

const ANOMALY_ICON: Record<Anomaly['kind'], string> = { latency_spike: 'activity', error_burst: 'alert' };

export function AnomaliesCard({ items }: { items: Anomaly[] }) {
  const { t } = useTranslation('reports');
  return (
    <R2Card title={t('r2.cards.anomalies.title')} icon="activity" sub={t('r2.anomalies.sub')}>
      {items.length === 0 ? (
        <R2Empty title={t('r2.anomalies.noneTitle')}>{t('r2.anomalies.noneBody')}</R2Empty>
      ) : (
        <ul className="r2-anomalies">
          {items.map((a, i) => {
            return (
              <li key={i} className="r2-anomaly">
                <span className={`r2-anomaly-icon ${a.kind === 'error_burst' ? 'bad' : 'warn'}`}>
                  <Icon name={ANOMALY_ICON[a.kind]} size={13} />
                </span>
                <div className="r2-anomaly-main">
                  <div className="r2-anomaly-top">
                    <strong>{t(`r2.anomalies.kind.${a.kind}`)}</strong>
                    <span className="muted num">
                      {fmtClock(a.startSec)} – {fmtClock(a.endSec)}
                    </span>
                  </div>
                  <div className="text-2">{a.message}</div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </R2Card>
  );
}

// ---------- resources ----------

function cpuTone(v: number): 'good' | 'warn' | 'bad' {
  return v > 0.85 ? 'bad' : v > 0.7 ? 'warn' : 'good';
}

/** Load generator CPU and workers. `compact` is the Overview variant. */
export function ResourcesCard({ m, compact = false }: { m: R2Model; compact?: boolean }) {
  const { t } = useTranslation('reports');
  const r = m.resources;
  const inProcess = r.workers <= 1;
  return (
    <R2Card title={t('r2.cards.resources.title')} icon="cpu" className={compact ? 'compact' : ''}>
      <div className={`r2-resources ${compact ? 'compact' : ''}`}>
        <section className="r2-res-panel" aria-label={t('r2.cards.resources.title')}>
          <div className="r2-res-head">
            <span className="spacer" />
            <span className="badge plain">
              {inProcess ? t('r2.resources.inProcess') : t('r2.resources.workersCount', { count: r.workers })}
            </span>
          </div>
          <div className="r2-res-metric">
            <div className="r2-res-top">
              <span>{t('r2.resources.cpuAvg')}</span>
              <span className="num">{fmtWholePct(r.cpuAvg)}</span>
            </div>
            <Meter value={r.cpuAvg} tone={cpuTone(r.cpuAvg)} label={t('r2.resources.cpuAvgAria')} />
          </div>
          <div className="r2-res-metric">
            <div className="r2-res-top">
              <span>{t('r2.resources.cpuPeak')}</span>
              <span className={`num ${r.cpuPeak > 0.85 ? 'bad' : ''}`}>{fmtWholePct(r.cpuPeak)}</span>
            </div>
            <Meter value={r.cpuPeak} tone={cpuTone(r.cpuPeak)} label={t('r2.resources.cpuPeakAria')} />
          </div>
          <div className="r2-res-metric">
            <div className="r2-res-top">
              <span>{t('r2.resources.workers')}</span>
              <span className="num">{inProcess ? t('r2.resources.master') : fmtInt(r.workers)}</span>
            </div>
          </div>
          {r.cpuPeak > 0.85 && (
            <div className="alert warn r2-res-alert">{t('r2.resources.saturated')}</div>
          )}
          {!compact && <div className="hint">{t('r2.resources.cpuNote')}</div>}
        </section>
      </div>
    </R2Card>
  );
}
