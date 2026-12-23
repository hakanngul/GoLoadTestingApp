// "Performance trend" widget: avg RPS and P95 of the last finished runs.
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { pickFocusRun, trendIsMixed, trendRows, type TrendRow } from '../../../lib/dashboard';
import { fmtCompact, fmtDateTime, fmtMs, fmtPct, fmtRps } from '../../../lib/format';
import { dateLocale } from '../../../i18n/lang.ts';
import { Icon } from '../../ui';
import { DashCard, DashEmpty, useDashPalette } from '../DashCommon';
import type { WidgetProps } from '../types';
import { gateCard } from './ops-shared';

interface Point extends TrendRow {
  idx: number;
  label: string;
}

function dayLabel(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(dateLocale(), { day: '2-digit', month: 'short' });
}

function peakText(r: TrendRow): string {
  if (r.peakTarget === null || !Number.isFinite(r.peakTarget)) return 'N/A';
  const unit = r.model === 'open' ? 'it/s' : r.model === 'closed' ? 'VUs' : '';
  return `${fmtCompact(r.peakTarget)}${unit ? ` ${unit}` : ''}`;
}

function TrendTooltip({ active, payload, accent, gray }: { active?: boolean; payload?: { payload: Point }[]; accent: string; gray: string }) {
  const { t } = useTranslation('dashboard');
  const r = active ? payload?.[0]?.payload : undefined;
  if (!r) return null;
  return (
    <div className="chart-tooltip">
      <div className="tt-head" style={{ color: 'var(--text)', fontWeight: 600 }}>
        {r.testName || t('kit.unnamedTest')}
      </div>
      <div className="tt-head">{fmtDateTime(r.startedAt)}</div>
      <div className="tt-row">
        <i style={{ background: accent }} />
        {t('cols.avgRps')}<span className="tt-v">{fmtRps(r.avgRps)}</span>
      </div>
      <div className="tt-row">
        <i style={{ background: gray }} />
        P95<span className="tt-v">{fmtMs(r.p95Ms)}</span>
      </div>
      <div className="tt-row">
        {t('kpi.errorRate')}<span className="tt-v">{fmtPct(r.errorRate)}</span>
      </div>
      <div className="tt-row">
        {t('trend.peakTarget')}<span className="tt-v">{peakText(r)}</span>
      </div>
    </div>
  );
}

export function TrendWidget({ model, span }: WidgetProps) {
  const { t } = useTranslation('dashboard');
  const nav = useNavigate();
  const pal = useDashPalette();
  const runs = model.raw?.runs;
  // The live focus run, else the newest finished run of the period (no extra data needed).
  const focusRun = model.raw?.focus?.run ?? (runs ? pickFocusRun(runs, model.days, model.now, true) : undefined);
  const focusTestId = focusRun?.test_id;
  const rows = useMemo(() => (runs && focusTestId ? trendRows(runs, 7, focusTestId) : []), [runs, focusTestId]);
  const mixed = useMemo(() => trendIsMixed(rows), [rows]);
  const data = useMemo<Point[]>(() => rows.map((r, i) => ({ ...r, idx: i, label: dayLabel(r.startedAt) })), [rows]);

  const scope = focusRun ? t('trend.scope', { name: focusRun.test_name || t('trend.unnamed') }) : t('trend.scopeNoTest');
  const title = t('trend.title');
  const gate = gateCard(model, title, 'activity');
  if (gate) return <>{gate}</>;

  if (!focusRun) {
    return (
      <DashCard title={title} icon="activity">
        <DashEmpty title={t('trend.noRun')}>{t('trend.noRunBody')}</DashEmpty>
      </DashCard>
    );
  }
  if (data.length === 0) {
    return (
      <DashCard title={t('trend.titleScope', { scope })} icon="activity">
        <DashEmpty title={t('trend.noFinished')}>{t('trend.noFinishedBody')}</DashEmpty>
      </DashCard>
    );
  }

  const open = (id: string | undefined) => {
    if (id) nav(`/runs/${id}`);
  };
  const tick = { fill: pal.text2, fontSize: 11 };
  return (
    <DashCard
      title={span <= 4 ? t('cards.trend.title') : t('trend.titleScope', { scope })}
      icon="activity"
      sub={span <= 4 ? scope : undefined}
    >
      <div className="ops-trend">
        {mixed && (
          <div className="ops-warn" role="status">
            <Icon name="alert" size={14} />
            <span>{t('trend.mixed')}</span>
          </div>
        )}
        <div className="ops-legend">
          <span>
            <i style={{ background: pal.accent }} />
            {t('trend.legendRps')}
          </span>
          <span>
            <i style={{ background: pal.gray }} />
            {t('trend.legendP95')}
          </span>
        </div>
        <div className="ops-trend-chart" style={{ height: span <= 4 ? 170 : 200 }}>
          <ResponsiveContainer width="100%" height="100%">
            <LineChart
              data={data}
              margin={{ top: 8, right: 4, bottom: 0, left: 0 }}
              style={{ cursor: 'pointer' }}
              onClick={(s) => open((s?.activePayload?.[0]?.payload as Point | undefined)?.runId)}
            >
              <CartesianGrid stroke={pal.grid} vertical={false} />
              <XAxis
                dataKey="idx"
                type="category"
                tickFormatter={(v: number) => data[v]?.label ?? ''}
                stroke={pal.border}
                tick={tick}
                tickLine={false}
                interval="preserveStartEnd"
                minTickGap={12}
              />
              <YAxis yAxisId="rps" width={44} tickFormatter={(v: number) => fmtCompact(v)} tick={tick} axisLine={false} tickLine={false} />
              <YAxis
                yAxisId="p95"
                orientation="right"
                width={44}
                tickFormatter={(v: number) => fmtCompact(v)}
                tick={tick}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip
                isAnimationActive={false}
                cursor={{ stroke: pal.text2, strokeWidth: 1, strokeDasharray: '3 3' }}
                content={<TrendTooltip accent={pal.accent} gray={pal.gray} />}
              />
              <Line
                yAxisId="rps"
                dataKey="avgRps"
                name={t('cols.avgRps')}
                stroke={pal.accent}
                strokeWidth={2}
                isAnimationActive={false}
                dot={{ r: 3, fill: pal.accent, stroke: 'none' }}
                activeDot={{ r: 5, stroke: pal.surface, strokeWidth: 2 }}
              />
              <Line
                yAxisId="p95"
                dataKey="p95Ms"
                name="P95 (ms)"
                stroke={pal.gray}
                strokeWidth={2}
                isAnimationActive={false}
                dot={{ r: 3, fill: pal.gray, stroke: 'none' }}
                activeDot={{ r: 5, stroke: pal.surface, strokeWidth: 2 }}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
        <p className="ops-note">{t('trend.note')}</p>
      </div>
    </DashCard>
  );
}
