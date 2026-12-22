// Time series widgets of the dashboard: RPS + VUs and latency percentiles of
// the focus run (the live run, else the newest finished run in the period).
import { useId, useMemo, useState, type ReactNode } from 'react';
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  type TooltipProps,
} from 'recharts';
import { t } from '../../../i18n/index.ts';
import { dateLocale, getLang, localDecimal, numberLocale } from '../../../i18n/lang.ts';
import { fmtClock, fmtCompact, fmtInt, fmtMs, fmtRps, niceAxis } from '../../../lib/format';
import { trimPartialTail } from '../../../lib/metrics';
import { toSeries, type SeriesRow } from '../../../lib/reports2';
import { DashCard, DashEmpty, useDashPalette } from '../DashCommon';
import type { WidgetProps } from '../types';
import { gateBody } from './core-common';

interface LegendItem {
  key: string;
  label: string;
  color: string;
  dashed?: boolean;
}

function ToggleLegend({
  items,
  hidden,
  onToggle,
  dots = false,
}: {
  items: LegendItem[];
  hidden: ReadonlySet<string>;
  onToggle: (key: string) => void;
  /** Plain coloured dots instead of bordered pills. */
  dots?: boolean;
}) {
  return (
    <div className={`core-legend ${dots ? 'dots' : ''}`} role="group" aria-label={t('dashboard:chart.seriesLabel')}>
      {items.map((it) => {
        const off = hidden.has(it.key);
        return (
          <button
            key={it.key}
            type="button"
            className={`core-legend-item ${off ? 'off' : ''}`}
            aria-pressed={!off}
            onClick={() => onToggle(it.key)}
          >
            <i className={it.dashed ? 'dashed' : ''} style={{ background: it.color, color: it.color }} />
            {it.label}
          </button>
        );
      })}
    </div>
  );
}

function useHidden() {
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = (key: string) =>
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  return { hidden, toggle };
}

interface TipSeries {
  key: keyof SeriesRow;
  label: string;
  color: string;
  fmt: (v: number) => string;
}

function SeriesTooltip({ active, payload, series }: TooltipProps<number, string> & { series: TipSeries[] }) {
  if (!active || !payload || payload.length === 0) return null;
  const row = payload[0]?.payload as SeriesRow | undefined;
  if (!row) return null;
  return (
    <div className="core-tip">
      <div className="core-tip-head">t = {fmtClock(row.t)}</div>
      {series.map((s) => {
        const v = row[s.key];
        return (
          <div className="core-tip-row" key={s.key}>
            <i style={{ background: s.color }} />
            <span>{s.label}</span>
            <b>{typeof v === 'number' && Number.isFinite(v) ? s.fmt(v) : '—'}</b>
          </div>
        );
      })}
    </div>
  );
}

/** Rows of the focus run's chart (a finished run drops its trailing partial second). */
function useFocusRows(props: WidgetProps) {
  const focus = props.model.raw?.focus ?? null;
  const points = focus?.points;
  const live = focus?.live ?? false;
  const rows = useMemo(() => toSeries(points ? (live ? points : trimPartialTail(points)) : []), [points, live]);
  return { focus, rows };
}

function FocusBadge({ live }: { live: boolean }) {
  return <span className={`dash-status ${live ? 'info' : ''}`}>{live ? t('dashboard:chart.live') : t('dashboard:chart.finished')}</span>;
}

/** Empty body shared by both charts. */
function noPoints(hasFocus: boolean, live: boolean): ReactNode {
  if (!hasFocus) {
    return <DashEmpty title={t('dashboard:kit.noRunToShow')}>{t('dashboard:chart.startOrPick')}</DashEmpty>;
  }
  return live ? (
    <DashEmpty title={t('dashboard:chart.waiting')} />
  ) : (
    <DashEmpty title={t('dashboard:chart.noPerSecond')}>{t('dashboard:chart.noSeries')}</DashEmpty>
  );
}

export function RpsVusWidget(props: WidgetProps) {
  const { model } = props;
  const pal = useDashPalette();
  const gid = `core-rps-${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const { focus, rows } = useFocusRows(props);
  const { hidden, toggle } = useHidden();
  const title = t('dashboard:cards.rps-vus.title');
  const gate = gateBody(model, 6);
  if (gate) {
    return (
      <DashCard title={title} icon="activity">
        {gate}
      </DashCard>
    );
  }
  const items: LegendItem[] = [
    { key: 'rps', label: 'RPS', color: pal.accent },
    { key: 'vus', label: t('dashboard:chart.virtualUsers'), color: pal.blue },
  ];
  const tipAll: TipSeries[] = [
    { key: 'rps', label: 'RPS', color: pal.accent, fmt: fmtRps },
    { key: 'vus', label: t('dashboard:chart.virtualUsers'), color: pal.blue, fmt: fmtInt },
  ];
  const tip = tipAll.filter((s) => !hidden.has(s.key));
  const axisTick = { fill: pal.text2, fontSize: 11 };
  return (
    <DashCard
      title={title}
      icon="activity"
      sub={focus?.run.test_name}
      extra={focus ? <FocusBadge live={focus.live} /> : undefined}
    >
      {!focus || rows.length === 0 ? (
        noPoints(!!focus, focus?.live ?? false)
      ) : (
        <div className="core-chart-body">
          <ToggleLegend items={items} hidden={hidden} onToggle={toggle} />
          <div className="core-chart-area">
            <ResponsiveContainer width="100%" height="100%" minHeight={180}>
              <ComposedChart data={rows} margin={{ top: 6, right: 4, bottom: 0, left: 0 }}>
                <defs>
                  <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={pal.accent} stopOpacity={0.3} />
                    <stop offset="100%" stopColor={pal.accent} stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke={pal.grid} vertical={false} />
                <XAxis
                  dataKey="t"
                  type="number"
                  domain={[0, 'dataMax']}
                  tickFormatter={(v: number) => fmtClock(v)}
                  stroke={pal.border}
                  tick={axisTick}
                  tickLine={false}
                  minTickGap={40}
                  allowDecimals={false}
                />
                <YAxis
                  yAxisId="left"
                  width={48}
                  domain={[0, 'auto']}
                  tickFormatter={(v: number) => fmtCompact(v)}
                  tick={axisTick}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  yAxisId="right"
                  orientation="right"
                  width={44}
                  domain={[0, 'auto']}
                  tickFormatter={(v: number) => fmtCompact(v)}
                  tick={axisTick}
                  axisLine={false}
                  tickLine={false}
                  allowDecimals={false}
                />
                <Tooltip
                  isAnimationActive={false}
                  cursor={{ stroke: pal.text2, strokeWidth: 1, strokeDasharray: '3 3' }}
                  content={<SeriesTooltip series={tip} />}
                />
                <Area
                  yAxisId="left"
                  dataKey="rps"
                  name="RPS"
                  type="linear"
                  stroke={pal.accent}
                  strokeWidth={2}
                  fill={`url(#${gid})`}
                  hide={hidden.has('rps')}
                  dot={false}
                  activeDot={{ r: 4, strokeWidth: 2, stroke: pal.surface }}
                  isAnimationActive={false}
                />
                <Line
                  yAxisId="right"
                  dataKey="vus"
                  name={t('dashboard:chart.virtualUsers')}
                  type="stepAfter"
                  stroke={pal.blue}
                  strokeWidth={2}
                  hide={hidden.has('vus')}
                  dot={false}
                  activeDot={{ r: 4, strokeWidth: 2, stroke: pal.surface }}
                  isAnimationActive={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}
    </DashCard>
  );
}

/** Latency limit (ms) of a P95 / P99 threshold of the focus run, from its SLO rows. */
const LATENCY_METRIC_RE = /^(?:latency\.)?(p95|p99)(?:_ms)?$/;

export function LatencyWidget(props: WidgetProps) {
  const { model } = props;
  const pal = useDashPalette();
  const { focus, rows } = useFocusRows(props);
  const { hidden, toggle } = useHidden();
  const title = t('dashboard:cards.latency.title');
  const gate = gateBody(model, 6);
  if (gate) {
    return (
      <DashCard title={title} icon="clock">
        {gate}
      </DashCard>
    );
  }
  const hasP90 = rows.some((r) => r.p90 !== null);
  const items: LegendItem[] = [
    { key: 'p50', label: 'P50', color: pal.gray },
    ...(hasP90 ? [{ key: 'p90', label: 'P90', color: pal.blue }] : []),
    { key: 'p95', label: 'P95', color: pal.accent },
    { key: 'p99', label: 'P99', color: pal.red },
  ];
  const tip: TipSeries[] = items
    .filter((s) => !hidden.has(s.key))
    .map((s) => ({ key: s.key as keyof SeriesRow, label: s.label, color: s.color, fmt: fmtMs }));
  const limits = model.slo.flatMap((r) => {
    const m = LATENCY_METRIC_RE.exec(r.metric);
    if (!m || r.regression || (r.op !== 'lt' && r.op !== 'lte') || !(r.target > 0)) return [];
    const key = m[1];
    if (hidden.has(key)) return [];
    const label = t('dashboard:chart.limit', { metric: key.toUpperCase() });
    return [{ key, label, y: r.target, color: key === 'p95' ? pal.accent : pal.red }];
  });
  const axisTick = { fill: pal.text2, fontSize: 11 };
  return (
    <DashCard
      title={title}
      icon="clock"
      sub={focus?.run.test_name}
      extra={focus ? <FocusBadge live={focus.live} /> : undefined}
    >
      {!focus || rows.length === 0 ? (
        noPoints(!!focus, focus?.live ?? false)
      ) : (
        <div className="core-chart-body">
          <ToggleLegend items={items} hidden={hidden} onToggle={toggle} />
          <div className="core-chart-area">
            <ResponsiveContainer width="100%" height="100%" minHeight={180}>
              <LineChart data={rows} margin={{ top: 6, right: 12, bottom: 0, left: 0 }}>
                <CartesianGrid stroke={pal.grid} vertical={false} />
                <XAxis
                  dataKey="t"
                  type="number"
                  domain={[0, 'dataMax']}
                  tickFormatter={(v: number) => fmtClock(v)}
                  stroke={pal.border}
                  tick={axisTick}
                  tickLine={false}
                  minTickGap={40}
                  allowDecimals={false}
                />
                <YAxis
                  width={52}
                  domain={[0, 'auto']}
                  tickFormatter={(v: number) =>
                    v >= 1000 ? `${localDecimal(String(+(v / 1000).toFixed(2)))}s` : localDecimal(String(+v.toFixed(1)))
                  }
                  tick={axisTick}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  isAnimationActive={false}
                  cursor={{ stroke: pal.text2, strokeWidth: 1, strokeDasharray: '3 3' }}
                  content={<SeriesTooltip series={tip} />}
                />
                {limits.map((l) => (
                  <ReferenceLine
                    key={l.key}
                    y={l.y}
                    stroke={l.color}
                    strokeDasharray="5 4"
                    strokeOpacity={0.8}
                    ifOverflow="extendDomain"
                    label={{ value: `${l.label} ${fmtMs(l.y)}`, position: 'insideTopRight', fill: l.color, fontSize: 10.5 }}
                  />
                ))}
                {items.map((s) => (
                  <Line
                    key={s.key}
                    dataKey={s.key}
                    name={s.label}
                    type="linear"
                    stroke={s.color}
                    strokeWidth={s.key === 'p95' ? 2 : 1.5}
                    hide={hidden.has(s.key)}
                    dot={false}
                    connectNulls
                    activeDot={{ r: 4, strokeWidth: 2, stroke: pal.surface }}
                    isAnimationActive={false}
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
          <div className="core-note">{hasP90 ? t('dashboard:chart.perSecond') : t('dashboard:chart.perSecondNoP90')}</div>
        </div>
      )}
    </DashCard>
  );
}

// ---------- performance overview ----------

interface OverviewRow {
  /** Epoch ms of the sample (x axis). */
  x: number;
  rps: number;
  p95: number | null;
  p99: number | null;
  /** Percent, 0..100. */
  errPct: number;
}

/** HH:mm (24 h) of an epoch ms. */
function hhmm(ms: number): string {
  return new Date(ms).toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
}

function hhmmss(ms: number): string {
  return new Date(ms).toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
}

function OverviewTooltip({ active, payload, series, fmtHead }: TooltipProps<number, string> & { fmtHead: (ms: number) => string; series: { key: keyof OverviewRow; label: string; color: string; fmt: (v: number) => string }[] }) {
  if (!active || !payload || payload.length === 0) return null;
  const row = payload[0]?.payload as OverviewRow | undefined;
  if (!row) return null;
  return (
    <div className="core-tip po-tip">
      <div className="core-tip-head">{fmtHead(row.x)}</div>
      {series.map((s) => {
        const v = row[s.key];
        return (
          <div className="core-tip-row" key={s.key}>
            <i style={{ background: s.color, borderRadius: '50%' }} />
            <span>{s.label}</span>
            <b>{typeof v === 'number' && Number.isFinite(v) ? s.fmt(v) : '—'}</b>
          </div>
        );
      })}
    </div>
  );
}

const fmtErrPct = (v: number) => (getLang() === 'tr' ? `%${localDecimal(v.toFixed(1))}` : `${v.toFixed(1)}%`);
const fmtRpsInt = (v: number) => Math.round(v).toLocaleString(numberLocale());
const fmtMsInt = (v: number) => `${Math.round(v).toLocaleString(numberLocale())} ms`;

/** Throughput, P95, P99 and error rate of the focus run on one time axis. */
export function PerformanceOverviewWidget(props: WidgetProps) {
  const { model } = props;
  const pal = useDashPalette();
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const { focus, rows } = useFocusRows(props);
  const { hidden, toggle } = useHidden();
  const title = t('dashboard:cards.performance-overview.title');
  const sub = t('dashboard:chart.overviewSub');
  const gate = gateBody(model, 6);
  if (gate) {
    return (
      <DashCard title={title} icon="activity" sub={sub}>
        {gate}
      </DashCard>
    );
  }
  const data: OverviewRow[] = rows.map((r) => ({
    x: Date.parse(r.time),
    rps: r.rps,
    p95: r.p95,
    p99: r.p99,
    errPct: r.errorRate * 100,
  }));
  // Short runs need seconds on the axis, otherwise every tick reads the same minute.
  const spanMs = data.length > 1 ? data[data.length - 1].x - data[0].x : 0;
  const fmtX = spanMs < 20 * 60_000 ? hhmmss : hhmm;
  const axisL = niceAxis(Math.max(0, ...data.map((d) => d.rps)));
  const axisR = niceAxis(Math.max(0, ...data.map((d) => Math.max(d.p95 ?? 0, d.p99 ?? 0))));
  const colors = { rps: pal.accent, p95: pal.purple, p99: pal.blue, err: pal.red };
  const items: LegendItem[] = [
    { key: 'rps', label: 'RPS', color: colors.rps },
    { key: 'p95', label: 'P95', color: colors.p95 },
    { key: 'p99', label: 'P99', color: colors.p99 },
    { key: 'errPct', label: t('dashboard:chart.errorRate'), color: colors.err },
  ];
  const tip = [
    { key: 'rps' as const, label: 'RPS', color: colors.rps, fmt: fmtRpsInt },
    { key: 'p95' as const, label: 'P95', color: colors.p95, fmt: fmtMsInt },
    { key: 'p99' as const, label: 'P99', color: colors.p99, fmt: fmtMsInt },
    { key: 'errPct' as const, label: t('dashboard:chart.errorRate'), color: colors.err, fmt: fmtErrPct },
  ].filter((s) => !hidden.has(s.key));
  const axisTick = { fill: pal.text2, fontSize: 11 };
  const area = (key: 'rps' | 'p95' | 'p99' | 'errPct', color: string, axis: 'left' | 'ms' | 'err', name: string) => (
    <Area
      yAxisId={axis}
      dataKey={key}
      name={name}
      type="monotone"
      stroke={color}
      strokeWidth={2}
      fill={`url(#po-${uid}-${key})`}
      connectNulls
      hide={hidden.has(key)}
      dot={false}
      activeDot={{ r: 5, fill: pal.surface, stroke: color, strokeWidth: 2 }}
      isAnimationActive={false}
    />
  );
  return (
    <DashCard
      title={title}
      icon="runs"
      stacked
      sub={focus ? `${sub} · ${focus.run.test_name}` : sub}
      extra={<ToggleLegend items={items} hidden={hidden} onToggle={toggle} dots />}
    >
      {!focus || data.length === 0 ? (
        noPoints(!!focus, focus?.live ?? false)
      ) : (
        <div className="core-chart-area po-chart">
          <ResponsiveContainer width="100%" height="100%" minHeight={240}>
            <ComposedChart data={data} margin={{ top: 8, right: 4, bottom: 0, left: 0 }}>
              <defs>
                {(
                  [
                    ['rps', colors.rps, 0.35],
                    ['p95', colors.p95, 0.3],
                    ['p99', colors.p99, 0.3],
                    ['errPct', colors.err, 0.3],
                  ] as const
                ).map(([k, c, o]) => (
                  <linearGradient key={k} id={`po-${uid}-${k}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={c} stopOpacity={o} />
                    <stop offset="100%" stopColor={c} stopOpacity={0.02} />
                  </linearGradient>
                ))}
              </defs>
              <CartesianGrid stroke={pal.grid} vertical={false} />
              <XAxis
                dataKey="x"
                type="number"
                domain={['dataMin', 'dataMax']}
                scale="time"
                tickFormatter={(v: number) => fmtX(v)}
                stroke={pal.border}
                tick={axisTick}
                tickLine={false}
                minTickGap={48}
              />
              <YAxis
                yAxisId="left"
                width={48}
                domain={[0, axisL.max]}
                ticks={axisL.ticks}
                tickFormatter={(v: number) => v.toLocaleString(numberLocale())}
                tick={axisTick}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                yAxisId="ms"
                orientation="right"
                width={52}
                domain={[0, axisR.max]}
                ticks={axisR.ticks}
                tickFormatter={(v: number) => fmtMs(v)}
                tick={axisTick}
                axisLine={false}
                tickLine={false}
              />
              {/* Error rate has its own hidden scale (0 to its maximum); the tooltip gives the value. */}
              <YAxis yAxisId="err" hide domain={[0, (max: number) => Math.max(1, Math.ceil(max))]} />
              <Tooltip
                isAnimationActive={false}
                cursor={{ stroke: pal.text2, strokeWidth: 1, strokeDasharray: '4 4' }}
                content={<OverviewTooltip series={tip} fmtHead={fmtX} />}
              />
              {area('p99', colors.p99, 'ms', 'P99')}
              {area('p95', colors.p95, 'ms', 'P95')}
              {area('rps', colors.rps, 'left', 'RPS')}
              {area('errPct', colors.err, 'err', t('dashboard:chart.errorRate'))}
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      )}
    </DashCard>
  );
}
