// Charts of the Reports 2 dashboard. Line charts reuse TimeSeriesChart
// (it already supports a right axis); only the error bars and the error
// donut need their own recharts components. Colours come from usePalette().
import { useMemo, type ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import { Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis, type TooltipProps } from 'recharts';
import { ChartCard, TimeSeriesChart, usePalette, yMs, type Palette, type Series } from '../charts';
import { fmtClock, fmtCompact, fmtInt, fmtMs, fmtPct, fmtRps } from '../../lib/format';
import type { ErrorSlice, SeriesRow } from '../../lib/reports2';
import { trailingMean } from '../../lib/smooth';

/** A chart row: SeriesRow plus `elapsed` (the x key TimeSeriesChart uses). */
export type ChartRow = SeriesRow & { elapsed: number };

type TSData = ComponentProps<typeof TimeSeriesChart>['data'];
const asData = (rows: ChartRow[]) => rows as unknown as TSData;

export function toChartRows(rows: SeriesRow[]): ChartRow[] {
  return rows.map((r) => ({ ...r, elapsed: r.t }));
}

/** RPS on the left axis, concurrent virtual users on the right, shared time axis. */
export function RpsVusChart({ rows, height = 240 }: { rows: ChartRow[]; height?: number }) {
  const { t } = useTranslation('reports');
  const pal = usePalette();
  const series: Series[] = useMemo(
    () => [
      { key: 'rps', label: t('charts.rpsRaw'), color: pal['--series-gray-1'] },
      { key: 'rps_avg', label: t('charts.rpsAvg'), color: pal['--series-1'] },
      { key: 'vus', label: t('charts.vus'), color: pal['--series-3'], axis: 'right' },
    ],
    [pal, t],
  );
  const data = useMemo(() => {
    const avg = trailingMean(rows.map((r) => r.rps));
    return rows.map((r, i) => ({ ...r, rps_avg: avg[i] }));
  }, [rows]);
  return (
    <ChartCard title={t('r2.cards.rpsVus.title')} series={series}>
      <TimeSeriesChart
        data={asData(data as unknown as ChartRow[])}
        series={series}
        fmt={fmtRps}
        yFmtRight={fmtCompact}
        height={height}
        emptyText={t('charts.noMetrics')}
      />
      <div className="r2-axis-note">
        <span>{t('charts.axisLeft')}</span>
        <span>{t('charts.axisRight')}</span>
      </div>
    </ChartCard>
  );
}

/** P50 / P90 / P95 / P99 per second. P90 is omitted when the run has none. */
export function LatencyPercentilesChart({ rows, hasP90, height = 240 }: { rows: ChartRow[]; hasP90: boolean; height?: number }) {
  const { t } = useTranslation('reports');
  const pal = usePalette();
  const series: Series[] = useMemo(() => {
    const s: Series[] = [{ key: 'p50', label: 'P50', color: pal['--series-gray-2'] }];
    if (hasP90) s.push({ key: 'p90', label: 'P90', color: pal['--series-4'] });
    s.push({ key: 'p95', label: 'P95', color: pal['--series-1'] }, { key: 'p99', label: 'P99', color: pal['--series-red'] });
    return s;
  }, [pal, hasP90]);
  return (
    <ChartCard title={t('r2.cards.latency.title')} series={series}>
      <TimeSeriesChart data={asData(rows)} series={series} fmt={fmtMs} yFmt={yMs} height={height} emptyText={t('charts.noMetrics')} />
      {!hasP90 && rows.length > 0 && <div className="hint r2-chart-note">{t('charts.p90Note')}</div>}
    </ChartCard>
  );
}

/** Concurrent virtual users against the load profile's target. */
export function VuProfileChart({ rows, targetUnit, height = 220 }: { rows: ChartRow[]; targetUnit: string; height?: number }) {
  const { t } = useTranslation('reports');
  const pal = usePalette();
  const series: Series[] = useMemo(
    () => [
      { key: 'vus', label: t('charts.vus'), color: pal['--series-3'] },
      { key: 'target', label: t('charts.target', { unit: targetUnit }), color: pal['--series-muted'], dashed: true },
    ],
    [pal, targetUnit, t],
  );
  return (
    <ChartCard title={t('r2.cards.vuProfile.title')} series={series}>
      <TimeSeriesChart data={asData(rows)} series={series} fmt={fmtRps} integerY height={height} emptyText={t('charts.noMetrics')} />
    </ChartCard>
  );
}

function ErrorBarTooltip({ active, payload }: TooltipProps<number, string>) {
  const { t } = useTranslation('reports');
  if (!active || !payload || payload.length === 0) return null;
  const row = payload[0]?.payload as ChartRow | undefined;
  if (!row) return null;
  return (
    <div className="chart-tooltip">
      <div className="tt-head">t = {fmtClock(row.elapsed)}</div>
      <div className="tt-row">
        <span className="text-2">{t('charts.errors')}</span>
        <span className="tt-v">{fmtInt(row.errors)}</span>
      </div>
      <div className="tt-row">
        <span className="text-2">{t('metric.errorRate')}</span>
        <span className="tt-v">{fmtPct(row.errorRate)}</span>
      </div>
    </div>
  );
}

/** Errors per second as bars. */
export function ErrorTrendChart({ rows, height = 220, totalErrors }: { rows: ChartRow[]; height?: number; totalErrors?: number }) {
  const { t } = useTranslation('reports');
  const pal = usePalette();
  // The run total (summary) includes the last partial second the chart drops.
  const total = totalErrors ?? rows.reduce((a, r) => a + r.errors, 0);
  const series: Series[] = [{ key: 'errors', label: t('charts.errorsPerSec'), color: pal['--series-red'] }];
  return (
    <ChartCard
      title={t('r2.cards.errorTrend.title')}
      series={series}
      extra={
        <span className="muted num" style={{ fontSize: 12 }}>
          {t('charts.errorCount', { count: total, n: fmtInt(total) })}
        </span>
      }
    >
      {rows.length === 0 ? (
        <div style={{ height }}>
          <div className="chart-empty">{t('charts.noMetrics')}</div>
        </div>
      ) : total === 0 ? (
        <div style={{ height }}>
          <div className="chart-empty">{t('charts.noErrors')}</div>
        </div>
      ) : (
        <div style={{ height }}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={rows} margin={{ top: 6, right: 12, bottom: 0, left: 4 }} barCategoryGap={0}>
              <CartesianGrid stroke={pal['--grid']} vertical={false} />
              <XAxis
                dataKey="elapsed"
                type="category"
                tickFormatter={(v: number) => fmtClock(v)}
                stroke={pal['--border-strong']}
                tick={{ fill: pal['--text-3'], fontSize: 11 }}
                tickLine={false}
                minTickGap={40}
                interval="preserveStartEnd"
              />
              <YAxis
                width={52}
                allowDecimals={false}
                tickFormatter={(v: number) => fmtCompact(v)}
                tick={{ fill: pal['--text-3'], fontSize: 11 }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip isAnimationActive={false} cursor={{ fill: pal['--grid'], fillOpacity: 0.6 }} content={<ErrorBarTooltip />} />
              <Bar dataKey="errors" fill={pal['--series-red']} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </ChartCard>
  );
}

/** One colour per donut slice; the merged "Other" slice is muted. */
export function sliceColor(pal: Palette, s: ErrorSlice, i: number): string {
  if (s.category === 'other') return pal['--series-muted'];
  const list = [pal['--series-red'], pal['--series-1'], pal['--series-3'], pal['--series-5'], pal['--series-4'], pal['--series-6']];
  return list[i % list.length];
}

/** Error donut with the total in the centre. Clicking a slice selects it. */
export function ErrorDonut({
  slices,
  total,
  selected,
  onSelect,
  size = 190,
}: {
  slices: ErrorSlice[];
  total: number;
  selected: string | null;
  onSelect: (key: string | null) => void;
  size?: number;
}) {
  const { t } = useTranslation('reports');
  const pal = usePalette();
  return (
    <div className="r2-donut" style={{ width: size, height: size }}>
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie
            data={slices}
            dataKey="count"
            nameKey="label"
            innerRadius="62%"
            outerRadius="96%"
            paddingAngle={slices.length > 1 ? 1.5 : 0}
            stroke={pal['--surface']}
            strokeWidth={2}
            isAnimationActive={false}
            onClick={(_: unknown, i: number) => {
              const k = slices[i]?.key ?? null;
              onSelect(k === selected ? null : k);
            }}
            style={{ cursor: 'pointer' }}
          >
            {slices.map((s, i) => (
              <Cell key={s.key} fill={sliceColor(pal, s, i)} fillOpacity={selected && selected !== s.key ? 0.35 : 1} />
            ))}
          </Pie>
        </PieChart>
      </ResponsiveContainer>
      <div className="r2-donut-center" aria-hidden="true">
        <div className="r2-donut-total num" style={{ fontSize: total >= 10_000 ? 18 : undefined }}>
          {total >= 1_000_000 ? fmtCompact(total) : fmtInt(total)}
        </div>
        <div className="r2-donut-label">{t('charts.donutLabel')}</div>
      </div>
    </div>
  );
}
