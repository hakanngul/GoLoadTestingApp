import { useEffect, useMemo, useState } from 'react';
import type { TFunction } from 'i18next';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { CartesianGrid, ReferenceLine, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis, type TooltipProps } from 'recharts';
import { api, saveBlob } from '../api/client';
import type { CapacityReport, CapacityRun } from '../api/types';
import { ChartCard, TrendChart, usePalette, yMs, yPct, type Series, type TrendRow } from '../components/charts';
import { CardPage } from '../components/cards/CardPage';
import { EmptyState, ErrorAlert, Icon, Kpi, Loading, StatusBadge } from '../components/ui';
import { dateLocale } from '../i18n/lang.ts';
import {
  capacityCsv,
  capacityQueryString,
  capacityRange,
  capacitySummary,
  domainOf,
  domainOptions,
  domainRows,
  endpointRows,
  filterRuns,
  meetsCriterion,
  parseCapacityQuery,
  scatterPoints,
  sortRuns,
  testOptions,
  trendByDay,
  type CapacityFilters,
  type CapacityQuery,
  type CapacityStatus,
  type CapacitySummary,
  type RunSortKey,
  type ScatterPoint,
} from '../lib/capacity';
import { fmtDateTime, fmtInt, fmtMs, fmtNum, fmtPct, fmtRps } from '../lib/format';
import { useAsync } from '../lib/hooks';
import type { CardMeta } from '../lib/pageLayout';
import { fmtShortDate } from '../lib/report';
import { ownCard, pageCatalog } from '../lib/sharedCards';
import './capacity.css';

const PERIODS = ['7', '30', '90'] as const;
const STATUSES: CapacityStatus[] = ['finished', 'passed', 'failed'];
const ENDPOINTS_TOP = 15;
const RUNS_PER_PAGE = 20;

/** The card catalog. Built when the page renders (not at module load) so the text follows the language. */
function buildCatalog(t: TFunction<'reports'>): CardMeta[] {
  return pageCatalog([
    ownCard('cap-kpis', t('capacity.cards.kpis.title'), t('capacity.cards.kpis.desc'), [12], 12),
    ownCard('cap-curve', t('capacity.cards.curve.title'), t('capacity.cards.curve.desc'), [6, 8, 12], 6),
    ownCard('cap-trend', t('capacity.cards.trend.title'), t('capacity.cards.trend.desc'), [6, 8, 12], 6),
    ownCard('cap-domains', t('capacity.cards.domains.title'), t('capacity.cards.domains.desc'), [8, 12], 12),
    ownCard('cap-endpoints', t('capacity.cards.endpoints.title'), t('capacity.cards.endpoints.desc'), [8, 12], 12),
    ownCard('cap-runs', t('capacity.cards.runs.title'), t('capacity.cards.runs.desc'), [8, 12], 12),
  ]);
}

/** "Nov 18, 2026" in the UI language. */
function fmtDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(dateLocale(), { year: 'numeric', month: 'short', day: 'numeric' });
}

/** The error limit as the percent the input shows (0.01 -> 1). */
const toPercent = (fraction: number) => +(fraction * 100).toFixed(4);

export function CapacityPage() {
  const { t } = useTranslation('reports');
  const catalog = useMemo(() => buildCatalog(t), [t]);
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const query = useMemo(() => parseCapacityQuery(params), [params]);
  const patch = (p: Partial<CapacityQuery>) => setParams(capacityQueryString({ ...query, ...p }), { replace: true });

  const filters: CapacityFilters = useMemo(
    () => ({
      domains: query.domains,
      mergeWww: query.mergeWww,
      testId: query.testId,
      status: query.status,
      p95LimitMs: query.p95LimitMs,
      errorLimit: query.errorLimit,
    }),
    [query],
  );

  // The period changes the request; domain, test, status and criterion filter in the browser.
  const range = useMemo(() => capacityRange(query), [query.period, query.from, query.to]); // eslint-disable-line react-hooks/exhaustive-deps
  const key = `${range.from}|${range.to}`;
  const rep = useAsync(() => api.capacity(range.from, range.to).then((report): { key: string; report: CapacityReport } => ({ key, report })), [key]);
  const stale = !!rep.data && rep.data.key !== key;
  const raw = useMemo(() => rep.data?.report.runs ?? [], [rep.data]);

  const runs = useMemo(() => filterRuns(raw, filters), [raw, filters]);
  const summary = useMemo(() => capacitySummary(runs, filters), [runs, filters]);
  // The pickers list what the status filter leaves, so counts match the cards.
  const byStatus = useMemo(() => filterRuns(raw, { ...filters, domains: [], testId: '' }), [raw, filters]);
  const emptyReason: EmptyReason | null =
    runs.length > 0
      ? null
      : raw.length === 0
        ? 'range'
        : query.domains.length > 0 && filterRuns(raw, { ...filters, domains: [] }).length > 0
          ? 'domain'
          : 'filters';

  const days = query.period === 'custom' ? 30 : Number(query.period);
  const download = () =>
    saveBlob(new Blob([capacityCsv(runs, filters)], { type: 'text/csv;charset=utf-8' }), `goload-capacity-${range.from}-${range.to}.csv`);

  const open = (id: string) => nav(`/run-report/${id}`);

  return (
    <>
      <div className="page-head">
        <div style={{ minWidth: 0 }}>
          <div className="breadcrumb">
            <Link to="/reports">{t('capacity.crumbReports')}</Link> / {t('capacity.crumb')}
          </div>
          <h1>{t('capacity.title')}</h1>
          <div className="page-sub">{t('capacity.subtitle')}</div>
        </div>
        <span className="spacer" />
        <button className="btn no-print" onClick={download} disabled={runs.length === 0}>
          <Icon name="download" size={14} /> {t('capacity.downloadCsv')}
        </button>
      </div>

      <FilterBar query={query} patch={patch} raw={raw} byStatus={byStatus} updating={stale && !rep.error} />

      {rep.data?.report.truncated && (
        <div className="alert info" role="status" style={{ marginBottom: 12 }}>
          {t('capacity.truncated')}
        </div>
      )}
      {rep.error ? <ErrorAlert error={rep.error} title={t('capacity.loadFailed')} /> : null}
      {!rep.data ? (
        rep.loading ? <Loading /> : null
      ) : (
        <CardPage
          pageId="reports.capacity"
          days={days}
          catalog={catalog}
          own={{
            'cap-kpis': () => <KpiCards summary={summary} filters={filters} />,
            'cap-curve': () =>
              emptyReason ? (
                <CardEmpty title={t('capacity.cards.curve.title')} reason={emptyReason} />
              ) : (
                <CurveCard points={scatterPoints(runs, filters)} limitMs={filters.p95LimitMs} onOpen={open} />
              ),
            'cap-trend': () =>
              emptyReason ? <CardEmpty title={t('capacity.cards.trend.title')} reason={emptyReason} /> : <TrendCard runs={runs} />,
            'cap-domains': () =>
              emptyReason ? (
                <CardEmpty title={t('capacity.cards.domains.title')} reason={emptyReason} />
              ) : (
                <DomainsCard runs={runs} filters={filters} />
              ),
            'cap-endpoints': () =>
              emptyReason ? (
                <CardEmpty title={t('capacity.cards.endpoints.title')} reason={emptyReason} />
              ) : (
                <EndpointsCard runs={runs} mergeWww={filters.mergeWww} />
              ),
            'cap-runs': () =>
              emptyReason ? (
                <CardEmpty title={t('capacity.cards.runs.title')} reason={emptyReason} />
              ) : (
                <RunsCard runs={runs} filters={filters} onOpen={open} />
              ),
          }}
        />
      )}
    </>
  );
}

// ---------- filter bar ----------

/** A number input that keeps what the user types and reports valid values only. */
function NumInput({
  value,
  min,
  max,
  step,
  label,
  onCommit,
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  label: string;
  onCommit: (v: number) => void;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => {
    setText((cur) => (Number(cur) === value ? cur : String(value)));
  }, [value]);
  return (
    <input
      className="input num cap-num"
      type="number"
      inputMode="decimal"
      min={min}
      max={max}
      step={step}
      value={text}
      aria-label={label}
      onChange={(e) => {
        setText(e.target.value);
        const v = Number(e.target.value);
        if (e.target.value.trim() !== '' && Number.isFinite(v) && v >= min && v <= max) onCommit(v);
      }}
      onBlur={() => setText(String(value))}
    />
  );
}

function FilterBar({
  query,
  patch,
  raw,
  byStatus,
  updating,
}: {
  query: CapacityQuery;
  patch: (p: Partial<CapacityQuery>) => void;
  raw: CapacityRun[];
  byStatus: CapacityRun[];
  updating: boolean;
}) {
  const { t } = useTranslation('reports');
  const options = useMemo(() => domainOptions(byStatus, query.mergeWww), [byStatus, query.mergeWww]);
  const tests = useMemo(() => testOptions(filterRuns(raw, { ...query, domains: [], testId: '' })), [raw, query]);
  const addable = options.filter((o) => !query.domains.includes(o.domain));
  const badRange = query.period === 'custom' && !!query.from && !!query.to && query.from > query.to;

  const setMerge = (merge: boolean) => {
    // Selected domains follow the switch: merging drops the www. prefix.
    const domains = merge ? [...new Set(query.domains.map((d) => domainOf(d, true)))] : query.domains;
    patch({ mergeWww: merge, domains });
  };
  const pickPeriod = (p: (typeof PERIODS)[number]) => patch({ period: p });
  const pickCustom = () => {
    const r = capacityRange(query);
    patch({ period: 'custom', from: query.from || r.from, to: query.to || r.to });
  };
  const statusLabel = (s: CapacityStatus) =>
    s === 'finished' ? t('capacity.filters.statusFinished') : s === 'passed' ? t('capacity.filters.statusPassed') : t('capacity.filters.statusFailed');

  return (
    <div className="card cap-filters no-print">
      <div className="cap-row">
        <div className="field grow">
          <span className="label">{t('capacity.filters.domains')}</span>
          <div className="cap-chips">
            {query.domains.length === 0 && <span className="muted">{t('capacity.filters.allDomains')}</span>}
            {query.domains.map((d) => (
              <span className="cap-chip" key={d}>
                {d}
                <button
                  type="button"
                  aria-label={t('capacity.filters.removeDomain', { domain: d })}
                  onClick={() => patch({ domains: query.domains.filter((x) => x !== d) })}
                >
                  ×
                </button>
              </span>
            ))}
            {addable.length > 0 && (
              <select
                className="input cap-add"
                value=""
                aria-label={t('capacity.filters.addDomain')}
                onChange={(e) => e.target.value && patch({ domains: [...query.domains, e.target.value] })}
              >
                <option value="">{t('capacity.filters.addDomain')}</option>
                {addable.map((o) => (
                  <option key={o.domain} value={o.domain}>
                    {o.domain} ({fmtInt(o.runs)})
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>
        <label className="checkbox" title={t('capacity.filters.mergeWwwTitle')} style={{ height: 30 }}>
          <input type="checkbox" checked={query.mergeWww} onChange={(e) => setMerge(e.target.checked)} />
          {t('capacity.filters.mergeWww')}
        </label>
      </div>

      <div className="cap-row">
        <div className="field">
          <span className="label">{t('capacity.filters.period')}</span>
          <div className="cap-period">
            <div className="segmented" role="group" aria-label={t('capacity.filters.period')}>
              {PERIODS.map((p) => (
                <button key={p} className={query.period === p ? 'on' : ''} onClick={() => pickPeriod(p)}>
                  {t('capacity.filters.days', { n: p })}
                </button>
              ))}
              <button className={query.period === 'custom' ? 'on' : ''} onClick={pickCustom}>
                {t('capacity.filters.custom')}
              </button>
            </div>
            {query.period === 'custom' && (
              <>
                <input
                  className={`input cap-date ${badRange ? 'invalid' : ''}`}
                  type="date"
                  value={query.from}
                  aria-label={t('capacity.filters.from')}
                  onChange={(e) => patch({ from: e.target.value })}
                />
                <input
                  className={`input cap-date ${badRange ? 'invalid' : ''}`}
                  type="date"
                  value={query.to}
                  aria-label={t('capacity.filters.to')}
                  onChange={(e) => patch({ to: e.target.value })}
                />
              </>
            )}
            {updating && <span className="cap-updating">{t('capacity.updating')}</span>}
          </div>
          {badRange && <span className="hint">{t('capacity.filters.badRange')}</span>}
        </div>
        <div className="field">
          <label htmlFor="cap-test">{t('capacity.filters.test')}</label>
          <select id="cap-test" className="input cap-select" value={query.testId} onChange={(e) => patch({ testId: e.target.value })}>
            <option value="">{t('capacity.filters.allTests')}</option>
            {query.testId && !tests.some((x) => x.id === query.testId) && <option value={query.testId}>{query.testId}</option>}
            {tests.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="cap-status">{t('capacity.filters.status')}</label>
          <select id="cap-status" className="input cap-select" value={query.status} onChange={(e) => patch({ status: e.target.value as CapacityStatus })}>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {statusLabel(s)}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <span className="label">{t('capacity.filters.criterion')}</span>
          <div className="cap-criterion">
            <Trans
              t={t}
              i18nKey="capacity.filters.okWhen"
              components={{
                ms: (
                  <NumInput
                    value={query.p95LimitMs}
                    min={1}
                    max={600_000}
                    step={50}
                    label={t('capacity.filters.p95Aria')}
                    onCommit={(v) => patch({ p95LimitMs: v })}
                  />
                ),
                pct: (
                  <NumInput
                    value={toPercent(query.errorLimit)}
                    min={0}
                    max={100}
                    step={0.1}
                    label={t('capacity.filters.errorAria')}
                    onCommit={(v) => patch({ errorLimit: v / 100 })}
                  />
                ),
              }}
            />
          </div>
        </div>
      </div>
      <p className="hint cap-note">{t('capacity.filters.criterionHint')}</p>
    </div>
  );
}

// ---------- empty states ----------

type EmptyReason = 'range' | 'domain' | 'filters';

/** A data card with nothing to show: why, and what to do. */
function CardEmpty({ title, reason }: { title: string; reason: EmptyReason }) {
  const { t } = useTranslation('reports');
  return (
    <div className="card">
      <div className="card-head">
        <h2>{title}</h2>
      </div>
      <EmptyState title={t(`capacity.empty.${reason}Title`)}>
        <Trans t={t} i18nKey={`capacity.empty.${reason}Body`} components={{ a: <Link to="/tests" /> }} />
      </EmptyState>
    </div>
  );
}

// ---------- 1. summary ----------

function KpiCards({ summary: s, filters }: { summary: CapacitySummary; filters: CapacityFilters }) {
  const { t } = useTranslation('reports');
  const runLine = (r: CapacityRun | null) => (r ? t('capacity.kpi.runSub', { test: r.test_name, date: fmtDay(r.started_at) }) : '');
  const sub = (text: string, cls = '') => (
    <span className={`cap-sub ${cls}`} title={text}>
      {text}
    </span>
  );
  const b = s.firstBreach;
  const breach = b?.summary
    ? b.summary.p95_ms > filters.p95LimitMs
      ? t('capacity.kpi.breachP95', { vus: fmtInt(b.peak_vus), p95: fmtMs(b.summary.p95_ms) })
      : t('capacity.kpi.breachErrors', { vus: fmtInt(b.peak_vus), rate: fmtPct(b.summary.error_rate) })
    : '';
  return (
    <div className="kpis">
      <Kpi
        label={t('capacity.kpi.maxConcurrency')}
        value={s.safeMax ? fmtInt(s.safeMax.peak_vus) : '—'}
        unit={s.safeMax ? 'VU' : undefined}
        sub={
          s.runs === 0 ? undefined : (
            <>
              {sub(s.safeMax ? runLine(s.safeMax) : t('capacity.kpi.noRunMet'))}
              {breach && sub(breach, 'bad')}
            </>
          )
        }
      />
      <Kpi
        label={t('capacity.kpi.maxRps')}
        value={s.maxRps ? fmtRps(s.maxRps.peak_rps) : '—'}
        unit={s.maxRps ? 'RPS' : undefined}
        sub={s.maxRps ? sub(runLine(s.maxRps)) : undefined}
      />
      <Kpi
        label={t('capacity.kpi.bestP95')}
        value={s.bestP95?.summary ? fmtMs(s.bestP95.summary.p95_ms) : '—'}
        sub={s.bestP95 ? sub(runLine(s.bestP95)) : undefined}
      />
      <Kpi label={t('capacity.kpi.medianP95')} value={fmtMs(s.medianP95Ms)} />
      <Kpi
        label={t('capacity.kpi.errorRate')}
        value={fmtPct(s.errorRate)}
        tone={s.errorRate !== null && s.errorRate > filters.errorLimit ? 'bad' : undefined}
        sub={s.errorRate !== null ? sub(t('capacity.kpi.errorRateSub')) : undefined}
      />
      <Kpi label={t('capacity.kpi.runs')} value={fmtInt(s.runs)} sub={sub(t('capacity.kpi.runsSub', { count: s.tests }))} />
    </div>
  );
}

// ---------- 2. capacity curve ----------

function PointTip({ active, payload }: TooltipProps<number, string>) {
  const { t } = useTranslation('reports');
  const p = active ? (payload?.[0]?.payload as ScatterPoint | undefined) : undefined;
  if (!p) return null;
  const row = (label: string, value: string) => (
    <div className="tt-row">
      <span className="text-2">{label}</span>
      <span className="tt-v">{value}</span>
    </div>
  );
  return (
    <div className="chart-tooltip">
      <div className="tt-head">{p.test}</div>
      {row(t('capacity.curve.date'), fmtDateTime(p.started))}
      {row(t('capacity.curve.concurrency'), `${fmtInt(p.vus)} VU`)}
      {row('p95', fmtMs(p.p95))}
      {row(t('capacity.curve.rps'), fmtRps(p.rps))}
    </div>
  );
}

function CurveCard({ points, limitMs, onOpen }: { points: ScatterPoint[]; limitMs: number; onOpen: (id: string) => void }) {
  const { t } = useTranslation('reports');
  const pal = usePalette();
  const ok = points.filter((p) => p.ok);
  const missed = points.filter((p) => !p.ok);
  const series: Series[] = [
    { key: 'ok', label: t('capacity.curve.met'), color: pal['--series-green'] },
    { key: 'missed', label: t('capacity.curve.missed'), color: pal['--series-red'] },
    { key: 'limit', label: `${t('capacity.curve.limit')} ${fmtMs(limitMs)}`, color: pal['--text-3'], dashed: true },
  ];
  const click = (d: { payload?: ScatterPoint } | undefined) => {
    if (d?.payload?.id) onOpen(d.payload.id);
  };
  const axis = { fill: pal['--text-3'], fontSize: 11 };
  return (
    <ChartCard title={t('capacity.cards.curve.title')} series={series}>
      <div className="cap-scatter" style={{ height: 290 }}>
        <ResponsiveContainer width="100%" height="100%">
          <ScatterChart margin={{ top: 10, right: 20, bottom: 18, left: 4 }}>
            <CartesianGrid stroke={pal['--grid']} />
            <XAxis
              type="number"
              dataKey="vus"
              name="VU"
              domain={[0, 'auto']}
              allowDecimals={false}
              tickFormatter={(v: number) => fmtInt(v)}
              stroke={pal['--border-strong']}
              tick={axis}
              tickLine={false}
              label={{ value: t('capacity.curve.xAxis'), position: 'insideBottom', offset: -10, fill: pal['--text-3'], fontSize: 11 }}
            />
            <YAxis
              type="number"
              dataKey="p95"
              name="p95"
              width={52}
              domain={[0, 'auto']}
              tickFormatter={(v: number) => yMs(v)}
              tick={axis}
              axisLine={false}
              tickLine={false}
            />
            <ReferenceLine y={limitMs} stroke={pal['--text-3']} strokeDasharray="5 4" ifOverflow="extendDomain" />
            <Tooltip isAnimationActive={false} cursor={{ stroke: pal['--text-3'], strokeDasharray: '3 3' }} content={<PointTip />} />
            <Scatter data={ok} fill={pal['--series-green']} fillOpacity={0.8} isAnimationActive={false} onClick={click} />
            <Scatter data={missed} fill={pal['--series-red']} fillOpacity={0.8} isAnimationActive={false} onClick={click} />
          </ScatterChart>
        </ResponsiveContainer>
      </div>
      <div className="cap-hint">{t('capacity.curve.hint')}</div>
    </ChartCard>
  );
}

// ---------- 3. domains ----------

function DomainsCard({ runs, filters }: { runs: CapacityRun[]; filters: CapacityFilters }) {
  const { t } = useTranslation('reports');
  const rows = useMemo(() => domainRows(runs, filters), [runs, filters]);
  return (
    <div className="card">
      <div className="card-head">
        <h2>{t('capacity.cards.domains.title')}</h2>
      </div>
      <div className="table-wrap">
        <table className="t">
          <thead>
            <tr>
              <th>{t('capacity.domains.domain')}</th>
              <th className="num">{t('capacity.domains.runs')}</th>
              <th className="num" title={t('capacity.domains.maxOkTitle')}>
                {t('capacity.domains.maxOk')}
              </th>
              <th className="num">{t('capacity.domains.maxTested')}</th>
              <th className="num">{t('capacity.domains.maxRps')}</th>
              <th className="num">{t('capacity.domains.medianP95')}</th>
              <th className="num">{t('capacity.domains.errorRate')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.domain}>
                <td className="name-cell">{r.domain}</td>
                <td className="num">{fmtInt(r.runs)}</td>
                <td className="num">
                  {r.safeMaxVUs !== null ? (
                    <span className="good">{fmtInt(r.safeMaxVUs)} ✓</span>
                  ) : (
                    <span className="muted">—</span>
                  )}
                </td>
                <td className="num">{fmtInt(r.maxVUs)}</td>
                <td className="num">{fmtRps(r.maxRps)}</td>
                <td className={`num ${r.medianP95Ms !== null && r.medianP95Ms > filters.p95LimitMs ? 'bad' : ''}`}>{fmtMs(r.medianP95Ms)}</td>
                <td className={`num ${r.errorRate !== null && r.errorRate > filters.errorLimit ? 'bad' : ''}`}>{fmtPct(r.errorRate)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ---------- 4. over time ----------

function TrendCard({ runs }: { runs: CapacityRun[] }) {
  const { t } = useTranslation('reports');
  const pal = usePalette();
  const rows: TrendRow[] = useMemo(
    () =>
      trendByDay(runs).map((d, i) => {
        const date = fmtShortDate(`${d.day}T12:00:00Z`);
        return {
          idx: i,
          name: date,
          title: t('capacity.trend.runsOnDay', { date, count: d.runs }),
          p95: d.medianP95Ms,
          rps: d.maxRps,
          err: d.errorRate,
        };
      }),
    [runs, t],
  );
  const p95: Series[] = [{ key: 'p95', label: t('capacity.trend.medianP95'), color: pal['--series-1'] }];
  const rps: Series[] = [{ key: 'rps', label: t('capacity.trend.maxRps'), color: pal['--series-2'] }];
  const err: Series[] = [{ key: 'err', label: t('capacity.trend.errorRate'), color: pal['--series-red'] }];
  return (
    <div className="card chart-card">
      <div className="card-head">
        <h2>{t('capacity.cards.trend.title')}</h2>
      </div>
      <div className="card-body">
        <div className="cap-mini-title">{t('capacity.trend.medianP95')}</div>
        <TrendChart data={rows} series={p95} fmt={fmtMs} yFmt={yMs} height={100} />
        <div className="cap-mini-title">{t('capacity.trend.maxRps')}</div>
        <TrendChart data={rows} series={rps} fmt={fmtRps} height={100} />
        <div className="cap-mini-title">{t('capacity.trend.errorRate')}</div>
        <TrendChart data={rows} series={err} fmt={(v) => fmtPct(v)} yFmt={yPct} height={100} />
      </div>
    </div>
  );
}

// ---------- 5. endpoints ----------

function EndpointsCard({ runs, mergeWww }: { runs: CapacityRun[]; mergeWww: boolean }) {
  const { t } = useTranslation('reports');
  const [all, setAll] = useState(false);
  const rows = useMemo(() => endpointRows(runs, mergeWww), [runs, mergeWww]);
  const shown = all ? rows : rows.slice(0, ENDPOINTS_TOP);
  return (
    <div className="card">
      <div className="card-head">
        <h2>{t('capacity.cards.endpoints.title')}</h2>
        <span className="muted" style={{ fontSize: 12 }}>
          {t('capacity.endpoints.sub')}
        </span>
      </div>
      {rows.length === 0 ? (
        <div className="empty">{t('capacity.endpoints.empty')}</div>
      ) : (
        <>
          <div className="table-wrap">
            <table className="t">
              <thead>
                <tr>
                  <th>{t('capacity.endpoints.endpoint')}</th>
                  <th>{t('capacity.endpoints.domain')}</th>
                  <th className="num">{t('capacity.endpoints.runs')}</th>
                  <th className="num">{t('capacity.endpoints.requests')}</th>
                  <th className="num">{t('capacity.endpoints.p95')}</th>
                  <th className="num">{t('capacity.endpoints.p99')}</th>
                  <th className="num">{t('capacity.endpoints.errorRate')}</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={`${r.domain}\u0000${r.step}`}>
                    <td className="name-cell">{r.step}</td>
                    <td>{r.domain}</td>
                    <td className="num">{fmtInt(r.runs)}</td>
                    <td className="num">{fmtInt(r.requests)}</td>
                    <td className="num">{fmtMs(r.p95Ms)}</td>
                    <td className="num">{fmtMs(r.p99Ms)}</td>
                    <td className={`num ${r.errorRate !== null && r.errorRate > 0.01 ? 'bad' : ''}`}>{fmtPct(r.errorRate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length > ENDPOINTS_TOP && (
            <div className="cap-more">
              <button className="btn sm ghost" onClick={() => setAll(!all)}>
                {all ? t('capacity.endpoints.showTop', { count: ENDPOINTS_TOP }) : t('capacity.endpoints.showAll', { count: rows.length })}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ---------- 6. runs ----------

function RunsCard({ runs, filters, onOpen }: { runs: CapacityRun[]; filters: CapacityFilters; onOpen: (id: string) => void }) {
  const { t } = useTranslation('reports');
  const [sort, setSort] = useState<{ key: RunSortKey; dir: 'asc' | 'desc' }>({ key: 'date', dir: 'desc' });
  const [page, setPage] = useState(0);
  const sorted = useMemo(() => sortRuns(runs, sort.key, sort.dir), [runs, sort]);
  const pages = Math.max(1, Math.ceil(sorted.length / RUNS_PER_PAGE));
  const at = Math.min(page, pages - 1);
  const slice = sorted.slice(at * RUNS_PER_PAGE, (at + 1) * RUNS_PER_PAGE);

  const sortBy = (key: RunSortKey) => {
    setSort((s) => (s.key === key ? { key, dir: s.dir === 'desc' ? 'asc' : 'desc' } : { key, dir: 'desc' }));
    setPage(0);
  };
  const head = (key: RunSortKey, label: string, num = false) => (
    <th className={num ? 'num' : ''} aria-sort={sort.key === key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button className={`cap-sort ${sort.key === key ? 'on' : ''}`} title={t('capacity.runs.sortBy', { column: label })} onClick={() => sortBy(key)}>
        {label}
        {sort.key === key && <Icon name={sort.dir === 'asc' ? 'up' : 'down'} size={11} />}
      </button>
    </th>
  );

  return (
    <div className="card">
      <div className="card-head">
        <h2>{t('capacity.cards.runs.title')}</h2>
      </div>
      <div className="table-wrap">
        <table className="t">
          <thead>
            <tr>
              {head('date', t('capacity.runs.date'))}
              <th>{t('capacity.runs.test')}</th>
              <th>{t('capacity.runs.domain')}</th>
              {head('vus', t('capacity.runs.peakVus'), true)}
              <th className="num">{t('capacity.runs.peakRps')}</th>
              <th className="num">p50</th>
              {head('p95', 'p95', true)}
              <th className="num">p99</th>
              <th className="num">{t('capacity.runs.errorRate')}</th>
              <th>{t('capacity.runs.status')}</th>
              <th>{t('capacity.runs.ok')}</th>
            </tr>
          </thead>
          <tbody>
            {slice.map((r) => {
              const s = r.summary && r.summary.requests > 0 ? r.summary : undefined;
              const ok = meetsCriterion(r, filters);
              return (
                <tr key={r.id} className="cap-click" onClick={() => onOpen(r.id)}>
                  <td>
                    <Link to={`/run-report/${r.id}`} onClick={(e) => e.stopPropagation()}>
                      {fmtDateTime(r.started_at)}
                    </Link>
                  </td>
                  <td className="name-cell">{r.test_name}</td>
                  <td>{domainOf(r.host, filters.mergeWww) || '—'}</td>
                  <td className="num">{fmtInt(r.peak_vus)}</td>
                  <td className="num">{fmtRps(r.peak_rps)}</td>
                  <td className="num">{fmtMs(s?.p50_ms)}</td>
                  <td className={`num ${s && s.p95_ms > filters.p95LimitMs ? 'bad' : ''}`}>{fmtMs(s?.p95_ms)}</td>
                  <td className="num">{fmtMs(s?.p99_ms)}</td>
                  <td className={`num ${s && s.error_rate > filters.errorLimit ? 'bad' : ''}`}>{fmtPct(s?.error_rate)}</td>
                  <td>
                    <StatusBadge status={r.status} />
                  </td>
                  <td>
                    {!s ? (
                      <span className="muted" title={t('capacity.runs.okNa')}>
                        —
                      </span>
                    ) : ok ? (
                      <span className="cap-ok good" title={t('capacity.runs.okYes')} aria-label={t('capacity.runs.okYes')}>
                        ✓
                      </span>
                    ) : (
                      <span className="cap-ok bad" title={t('capacity.runs.okNo')} aria-label={t('capacity.runs.okNo')}>
                        ✗
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="cap-pager">
        <span className="num">
          {t('capacity.runs.range', { from: fmtInt(at * RUNS_PER_PAGE + 1), to: fmtInt(at * RUNS_PER_PAGE + slice.length), total: fmtInt(sorted.length) })}
        </span>
        <span className="spacer" />
        {pages > 1 && (
          <>
            <span className="num">{t('capacity.runs.page', { page: fmtNum(at + 1, 0), pages: fmtNum(pages, 0) })}</span>
            <button className="btn sm" disabled={at === 0} onClick={() => setPage(at - 1)}>
              {t('capacity.runs.prev')}
            </button>
            <button className="btn sm" disabled={at >= pages - 1} onClick={() => setPage(at + 1)}>
              {t('capacity.runs.next')}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
