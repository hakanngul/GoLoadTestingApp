// Core (P0) dashboard widgets: KPI row, running tests, SLO, errors and recent
// runs. The time series widgets live in core-charts.tsx and are re-exported.
// Every widget handles loading, error, empty and missing values (N/A, never 0).
import { useMemo, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { Trans } from 'react-i18next';
import { Cell, Pie, PieChart, ResponsiveContainer } from 'recharts';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../../../api/client';
import type { Run } from '../../../api/types';
import { t } from '../../../i18n/index.ts';
import { fmtChange, fmtHms, recentRunRows, runsForSlice, type ActiveRow, type RecentRunRow } from '../../../lib/dashboard';
import { fmtCompact, fmtDateTime, fmtInt, fmtMs, fmtPct, fmtRps, timeAgo } from '../../../lib/format';
import { fmtSloActual, type ErrorCategory, type ErrorSlice } from '../../../lib/reports2';
import { ConfirmDialog, Icon } from '../../ui';
import { DashBar, DashCard, DashEmpty, NA, RunStatusBadge, useDashPalette, type DashPalette } from '../DashCommon';
import type { DashboardModel, WidgetProps } from '../types';
import { StartTestDialog } from '../StartTestDialog';
import { errorRateClass, gateBody, runEndIso } from './core-common';

export { LatencyWidget, PerformanceOverviewWidget, RpsVusWidget } from './core-charts';

// ---------- KPIs ----------

type Tone = '' | 'good' | 'bad' | 'neutral' | 'accent';

/** Arrow + signed percentage of a relative change; muted "—" when unknown. */
function Change({ value, tone }: { value: number | null; tone: Tone }) {
  if (value === null || !Number.isFinite(value)) return <span className="core-change neutral">—</span>;
  return (
    <span className={`core-change ${tone}`}>
      {value > 0 && <Icon name="up" size={12} />}
      {value < 0 && <Icon name="down" size={12} />}
      {fmtChange(value)}
    </span>
  );
}

function KpiCard({
  icon,
  label,
  value,
  valueClass = '',
  sub,
  scope,
  idle,
  hint,
}: {
  icon: string;
  label: string;
  value: ReactNode;
  valueClass?: string;
  sub?: ReactNode;
  /** Small text under the label row (e.g. the test the value belongs to). */
  scope?: ReactNode;
  /** Replaces the value with a "No active test" state. */
  idle?: ReactNode;
  /** Tooltip of the label (what the number covers). */
  hint?: string;
}) {
  return (
    <div className="core-kpi">
      <div className="core-kpi-head">
        <span className="core-kpi-icon" aria-hidden="true">
          <Icon name={icon} size={16} />
        </span>
        <span className="core-kpi-label" title={hint}>
          {label}
        </span>
      </div>
      {idle ? (
        <>
          <div className="core-kpi-idle">{t('dashboard:kpi.noActiveTest')}</div>
          <div className="core-kpi-sub">{idle}</div>
        </>
      ) : (
        <>
          <div className={`core-kpi-value ${valueClass}`}>{value}</div>
          <div className="core-kpi-sub">{sub}</div>
          {scope && (
            <div className="core-kpi-scope" title={typeof scope === 'string' ? scope : undefined}>
              {scope}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function lastRunLine(lastRun: Run | null, now: number): ReactNode {
  if (!lastRun) return null;
  return <>{t('dashboard:kpi.lastRun', { test: lastRun.test_name, ago: timeAgo(runEndIso(lastRun), now) })}</>;
}

export function KpisWidget({ model }: WidgetProps) {
  const gate = model.kpis ? null : gateBody(model, 2);
  const k = model.kpis;
  let body: ReactNode;
  if (!k) {
    body = gate ?? <DashEmpty title={t('dashboard:kpi.noData')} />;
  } else {
    const live = k.activeTests.count > 0;
    const idle = live ? undefined : (lastRunLine(k.lastRun, model.now) ?? <>&nbsp;</>);
    const waiting = <span>{t('dashboard:kpi.waiting')}</span>;
    const p95Delta =
      k.p95.value !== null && k.p95.previous !== null && k.p95.previous > 0
        ? (k.p95.value - k.p95.previous) / k.p95.previous
        : null;
    const reqChange = k.totalRequests.change;
    // With an active run the live value of that run; without one the period value.
    const er = k.errorRate;
    const errValue = live ? er.value : er.period.value;
    let errSub: ReactNode;
    if (live) {
      errSub =
        er.value === null ? (
          waiting
        ) : (
          <Trans
            t={t}
            i18nKey="dashboard:kpi.totalErrors"
            components={{ value: <>{er.errors === null ? <NA /> : t('dashboard:kpi.errorCount', { n: fmtInt(er.errors) })}</> }}
          />
        );
    } else if (er.period.value === null) {
      errSub = <>{t('dashboard:kpi.periodNoRequests', { days: model.days })}</>;
    } else {
      errSub = (
        <Trans
          t={t}
          i18nKey="dashboard:kpi.periodErrors"
          values={{ days: model.days }}
          components={{
            errors: <>{er.period.errors === null ? <NA /> : fmtInt(er.period.errors)}</>,
            requests: <>{er.period.requests === null ? <NA /> : fmtInt(er.period.requests)}</>,
          }}
        />
      );
    }
    body = (
      <div className="core-kpis">
        <KpiCard
          icon="play"
          label={t('dashboard:kpi.activeTests')}
          value={fmtInt(k.activeTests.count)}
          sub={t('dashboard:kpi.totalTests', { n: fmtInt(k.activeTests.totalTests) })}
        />
        <KpiCard
          icon="activity"
          label={t('dashboard:kpi.totalRequests')}
          value={k.totalRequests.value === null ? <NA /> : fmtCompact(k.totalRequests.value)}
          sub={
            <>
              <Change value={reqChange} tone={reqChange !== null && reqChange > 0 ? 'accent' : 'neutral'} />{' '}
              {t('dashboard:kpi.lastDays', { days: model.days })}
            </>
          }
        />
        <KpiCard
          icon="gauge"
          label={t('dashboard:kpi.liveRps')}
          idle={idle}
          value={k.liveRps.value === null ? <NA /> : fmtRps(k.liveRps.value)}
          sub={
            k.liveRps.value === null ? (
              waiting
            ) : (
              <Trans
                t={t}
                i18nKey="dashboard:kpi.peak"
                components={{ value: <>{k.liveRps.peak === null ? <NA /> : `${fmtRps(k.liveRps.peak)} RPS`}</> }}
              />
            )
          }
        />
        <KpiCard
          icon="users"
          label={t('dashboard:kpi.activeVus')}
          idle={idle}
          value={k.activeVus.value === null ? <NA /> : fmtInt(k.activeVus.value)}
          sub={
            k.activeVus.value === null ? (
              waiting
            ) : (
              <Trans
                t={t}
                i18nKey="dashboard:kpi.target"
                components={{
                  value: <>{k.activeVus.target === null ? <NA title={t('dashboard:kpi.targetNa')} /> : fmtInt(k.activeVus.target)}</>,
                }}
              />
            )
          }
        />
        <KpiCard
          icon="clock"
          label={t('dashboard:kpi.p95')}
          hint={t('dashboard:kpi.p95Hint')}
          idle={idle}
          value={k.p95.value === null ? <NA /> : fmtMs(k.p95.value)}
          sub={
            k.p95.value === null ? (
              waiting
            ) : (
              <>
                <Trans
                  t={t}
                  i18nKey="dashboard:kpi.previous"
                  components={{ value: <>{k.p95.previous === null ? <NA /> : fmtMs(k.p95.previous)}</> }}
                />{' '}
                {p95Delta !== null && <Change value={p95Delta} tone={p95Delta > 0 ? 'bad' : p95Delta < 0 ? 'good' : 'neutral'} />}
              </>
            )
          }
          scope={k.p95.scope ? t('dashboard:kpi.wholeRun', { test: k.p95.scope }) : undefined}
        />
        <KpiCard
          icon="alert"
          label={t('dashboard:kpi.errorRate')}
          value={errValue === null ? <NA /> : fmtPct(errValue)}
          valueClass={errorRateClass(errValue)}
          sub={errSub}
          scope={
            live && k.errorRate.scope ? (
              t('dashboard:kpi.wholeRun', { test: k.errorRate.scope })
            ) : (
              <span className="core-kpi-tag">{t('dashboard:page.period')}</span>
            )
          }
        />
      </div>
    );
  }
  return (
    <DashCard title={t('dashboard:cards.kpis.title')} className="core-kpis-card">
      {body}
    </DashCard>
  );
}

// ---------- running tests ----------

function stopClick(e: MouseEvent) {
  e.stopPropagation();
}

export function ActiveTestsWidget({ model, span }: WidgetProps) {
  const navigate = useNavigate();
  const [stopRow, setStopRow] = useState<ActiveRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [stopErr, setStopErr] = useState<unknown>(null);
  const [startOpen, setStartOpen] = useState(false);
  const rows = model.activeRows;
  const title = t('dashboard:running.title', { n: model.raw ? rows.length : '…' });
  const extra = (
    <>
      {model.can.run && (
        <button type="button" className="btn sm" onClick={() => setStartOpen(true)}>
          {t('dashboard:running.startTest')}
        </button>
      )}
      <Link className="dash-link" to="/runs">
        {t('dashboard:kit.viewAll')}
      </Link>
    </>
  );
  const gate = gateBody(model, 4);
  if (gate) {
    return (
      <DashCard title={title} icon="play" extra={extra}>
        {gate}
      </DashCard>
    );
  }

  const stop = async () => {
    if (!stopRow) return;
    setBusy(true);
    setStopErr(null);
    try {
      await api.stopRun(stopRow.runId);
      setStopRow(null);
      model.refresh();
    } catch (e) {
      setStopErr(e);
    } finally {
      setBusy(false);
    }
  };

  const mid = span >= 8;
  const full = span >= 9;
  const open = (id: string) => navigate(`/runs/${encodeURIComponent(id)}`);
  const onKey = (e: KeyboardEvent, id: string) => {
    if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      open(id);
    }
  };

  return (
    <DashCard title={title} icon="play" extra={extra} flush>
      {rows.length === 0 ? (
        <div className="dash-idle">
          <span>{t('dashboard:running.none')}</span>
          {model.can.run && (
            <button type="button" className="btn primary sm" onClick={() => setStartOpen(true)}>
              {t('dashboard:running.startNew')}
            </button>
          )}
        </div>
      ) : (
        <div className="dash-scroll">
          <table className="dash-table core-table">
            <thead>
              <tr>
                <th>{t('dashboard:cols.test')}</th>
                {mid && <th>{t('dashboard:cols.env')}</th>}
                <th className="ctr">VUs</th>
                {mid && <th className="ctr">RPS</th>}
                {full && (
                  <th className="ctr" title={t('dashboard:running.p95Title')}>
                    {t('dashboard:running.p95Now')}
                  </th>
                )}
                {mid && <th>{t('dashboard:cols.errorRate')}</th>}
                <th>{t('dashboard:cols.progress')}</th>
                <th className="num">{t('dashboard:cols.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr
                  key={r.runId}
                  className="clickable"
                  tabIndex={0}
                  onClick={() => open(r.runId)}
                  onKeyDown={(e) => onKey(e, r.runId)}
                >
                  <td>
                    <Link className="core-test-link" to={`/tests/${encodeURIComponent(r.testId)}`} onClick={stopClick}>
                      {r.testName}
                    </Link>
                    {r.label && <div className="core-sub">{r.label}</div>}
                  </td>
                  {mid && <td>{r.env ? <span className="dash-env">{r.env}</span> : <span className="muted">—</span>}</td>}
                  <td className="ctr">{r.vus === null ? <NA /> : fmtInt(r.vus)}</td>
                  {mid && <td className="ctr">{r.rps === null ? <NA /> : fmtInt(Math.round(r.rps))}</td>}
                  {full && <td className="ctr">{r.p95Ms === null ? <NA /> : fmtMs(r.p95Ms)}</td>}
                  {mid && (
                    <td className={errorRateClass(r.errorRate)}>{r.errorRate === null ? <NA /> : fmtPct(r.errorRate)}</td>
                  )}
                  <td>
                    {r.status === 'queued' ? (
                      <RunStatusBadge status={r.status} />
                    ) : (
                      <div className="core-progress">
                        {r.runProgress !== null && (
                          <>
                            <DashBar
                              value={r.runProgress}
                              tone="accent"
                              label={t('dashboard:running.progressLabel', { pct: Math.round(r.runProgress * 100) })}
                            />
                            <span className="core-progress-pct">{Math.round(r.runProgress * 100)}%</span>
                          </>
                        )}
                        <span className="core-progress-time" title={t('dashboard:running.elapsed')}>
                          {fmtHms(r.elapsedSec)}
                        </span>
                      </div>
                    )}
                  </td>
                  <td className="num">
                    <div className="core-actions">
                      <Link
                        className="btn icon sm"
                        to={`/runs/${encodeURIComponent(r.runId)}`}
                        title={t('dashboard:running.openLive')}
                        aria-label={t('dashboard:running.openLiveOf', { test: r.testName })}
                        onClick={stopClick}
                      >
                        <Icon name="runs" size={14} />
                      </Link>
                      {model.can.run && (
                        <button
                          type="button"
                          className="btn icon sm"
                          title={t('dashboard:running.stopRun')}
                          aria-label={t('dashboard:running.stopRunOf', { test: r.testName })}
                          onClick={(e) => {
                            e.stopPropagation();
                            setStopErr(null);
                            setStopRow(r);
                          }}
                        >
                          <Icon name="stop" size={14} />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {startOpen && (
        <StartTestDialog
          tests={model.raw?.tests ?? []}
          onClose={() => setStartOpen(false)}
          onStarted={() => {
            setStartOpen(false);
            model.refresh();
          }}
        />
      )}
      {stopRow && (
        <ConfirmDialog
          title={t('dashboard:running.stopRun')}
          message={t('dashboard:running.stopConfirm', { test: stopRow.testName })}
          confirmLabel={t('dashboard:running.stopRun')}
          busy={busy}
          error={stopErr}
          onConfirm={stop}
          onCancel={() => setStopRow(null)}
        />
      )}
    </DashCard>
  );
}

// ---------- SLO ----------

function FocusScope({ model }: { model: DashboardModel }) {
  const f = model.raw?.focus;
  if (!f) return null;
  return <>{f.live ? t('dashboard:kit.live') : t('dashboard:kit.lastRun')}</>;
}

export function SloWidget({ model }: WidgetProps) {
  const title = t('dashboard:cards.slo.title');
  const gate = gateBody(model, 3);
  if (gate) {
    return (
      <DashCard title={title} icon="flag">
        {gate}
      </DashCard>
    );
  }
  const focus = model.raw?.focus ?? null;
  const met = model.slo.filter((r) => r.passed).length;
  const badge =
    model.slo.length > 0 ? (
      <span className={`dash-status ${met === model.slo.length ? 'good' : 'bad'}`}>
        {t('dashboard:slo.met', { met, total: model.slo.length })}
      </span>
    ) : undefined;
  return (
    <DashCard title={title} icon="flag" sub={focus ? <FocusScope model={model} /> : undefined} extra={badge}>
      {!focus ? (
        <DashEmpty title={t('dashboard:kit.noRunToShow')}>{t('dashboard:slo.runToSee')}</DashEmpty>
      ) : model.slo.length === 0 ? (
        <DashEmpty
          title={t('dashboard:slo.noneFor', { test: focus.run.test_name })}
          action={
            model.can.write ? (
              <Link className="btn sm" to={`/tests/${encodeURIComponent(focus.run.test_id)}`}>
                {t('dashboard:slo.addThresholds')}
              </Link>
            ) : undefined
          }
        >
          {t('dashboard:slo.addHint')}
        </DashEmpty>
      ) : (
        <>
          <ul className="core-slo">
            {model.slo.map((r) => (
              <li key={`${r.metric}-${r.op}-${r.target}`} className="core-slo-row">
                <span
                  className={`core-slo-icon ${r.passed ? 'good' : 'bad'}`}
                  title={r.passed ? t('dashboard:slo.metTitle') : t('dashboard:slo.notMetTitle')}
                >
                  <Icon name={r.passed ? 'check' : 'x'} size={14} />
                </span>
                <span className="core-slo-label">{r.label}</span>
                <DashBar
                  value={r.used}
                  tone={!r.passed ? 'bad' : r.used > 0.8 ? 'warn' : 'good'}
                  label={t('dashboard:slo.used', { label: r.label, pct: Math.round(r.used * 100) })}
                />
                <span className={`core-slo-actual ${r.passed ? '' : 'core-bad'}`}>{fmtSloActual(r)}</span>
              </li>
            ))}
          </ul>
          <div className="core-note">{focus.run.test_name}</div>
        </>
      )}
    </DashCard>
  );
}

// ---------- errors ----------

function categoryColor(c: ErrorCategory, pal: DashPalette): string {
  switch (c) {
    case 'http5xx':
      return pal.red;
    case 'http4xx':
      return pal.amber;
    case 'http3xx':
      return pal.blue;
    case 'timeout':
      return pal.purple;
    case 'connection':
      return pal.orange;
    default:
      return pal.gray;
  }
}

/** Colour and opacity per slice; slices of one category get decreasing opacity. */
function sliceStyles(slices: ErrorSlice[], pal: DashPalette): { color: string; opacity: number }[] {
  const seen = new Map<ErrorCategory, number>();
  return slices.map((s) => {
    const n = seen.get(s.category) ?? 0;
    seen.set(s.category, n + 1);
    return { color: categoryColor(s.category, pal), opacity: Math.max(0.45, 1 - n * 0.22) };
  });
}

type ErrorsScope = 'period' | 'lastRun';

/** localStorage key of the "Errors by type" scope choice. */
const ERRORS_SCOPE_KEY = 'goload.dashboard.errorsScope';

/** Most runs listed under the legend after a click on a slice. */
const MAX_SLICE_RUNS = 8;

function readErrorsScope(): ErrorsScope {
  try {
    return localStorage.getItem(ERRORS_SCOPE_KEY) === 'lastRun' ? 'lastRun' : 'period';
  } catch {
    return 'period';
  }
}

function diagnosticsPath(runId: string, sliceKey: string): string {
  return `/runs/${encodeURIComponent(runId)}?tab=diagnostics&slice=${encodeURIComponent(sliceKey)}`;
}

function runsWord(n: number): string {
  return t('dashboard:errors.runCount', { count: n, formatted: fmtInt(n) });
}

export function ErrorsWidget({ model }: WidgetProps) {
  const navigate = useNavigate();
  const pal = useDashPalette();
  const [scope, setScopeState] = useState<ErrorsScope>(readErrorsScope);
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const setScope = (next: ErrorsScope) => {
    setScopeState(next);
    setPickedKey(null);
    try {
      localStorage.setItem(ERRORS_SCOPE_KEY, next);
    } catch {
      // The choice is only a convenience; ignore storage failures.
    }
  };
  const title = t('dashboard:errors.title');
  const gate = gateBody(model, 4);
  if (gate) {
    return (
      <DashCard title={title} icon="alert">
        {gate}
      </DashCard>
    );
  }
  const focus = model.raw?.focus ?? null;
  const period = scope === 'period';
  const { slices, total } = period ? model.errors.period : model.errors.lastRun;
  const { periodRuns, periodFailed, lastRunFailed } = model.errors;
  const runId = focus?.run.id;
  const styles = sliceStyles(slices, pal);

  const go = (s: ErrorSlice) => {
    if (!period) {
      if (runId) navigate(diagnosticsPath(runId, s.key));
      return;
    }
    const runs = runsForSlice(periodRuns, s);
    if (runs.length === 1) navigate(diagnosticsPath(runs[0].runId, s.key));
    else if (runs.length > 1) setPickedKey((k) => (k === s.key ? null : s.key));
  };
  const picked = period && pickedKey ? (slices.find((s) => s.key === pickedKey) ?? null) : null;
  const pickedRuns = picked ? runsForSlice(periodRuns, picked) : [];

  const selector = (
    <div className="segmented core-seg" role="group" aria-label={t('dashboard:errors.periodLabel')}>
      <button type="button" className={period ? 'on' : ''} aria-pressed={period} onClick={() => setScope('period')}>
        {t('dashboard:page.period')}
      </button>
      <button type="button" className={period ? '' : 'on'} aria-pressed={!period} onClick={() => setScope('lastRun')}>
        {t('dashboard:kit.lastRun')}
      </button>
    </div>
  );
  const allErrors = period ? (
    <Link className="dash-link" to="/runs">
      {t('dashboard:errors.all')}
    </Link>
  ) : runId ? (
    <Link className="dash-link" to={`/runs/${encodeURIComponent(runId)}`}>
      {t('dashboard:errors.all')}
    </Link>
  ) : null;
  const extra = (
    <>
      {selector}
      {allErrors}
    </>
  );
  const sub = period ? (
    <>{t('dashboard:errors.periodSub', { days: model.days, runs: runsWord(periodRuns.length) })}</>
  ) : focus ? (
    <>
      {focus.run.test_name} · <FocusScope model={model} />
    </>
  ) : undefined;
  const retry = (
    <button type="button" className="btn sm" onClick={model.refresh}>
      {t('common:actions.retry')}
    </button>
  );

  let body: ReactNode;
  if (!period && !focus) {
    body = <DashEmpty title={t('dashboard:kit.noRunToShow')}>{t('dashboard:errors.runToSee')}</DashEmpty>;
  } else if (!period && lastRunFailed) {
    body = <DashEmpty title={t('dashboard:errors.lastRunFailed')} action={retry} />;
  } else if (total <= 0 || slices.length === 0) {
    body =
      period && periodFailed > 0 ? (
        <DashEmpty title={t('dashboard:errors.periodFailed', { runs: runsWord(periodFailed) })} action={retry} />
      ) : (
        <DashEmpty title={t('dashboard:errors.none')}>{t('dashboard:errors.zero')}</DashEmpty>
      );
  } else {
    body = (
      <div className="core-errors-body">
        <div className="core-errors">
          <div className="core-donut">
            <ResponsiveContainer width="100%" height="100%" minHeight={140}>
              <PieChart>
                <Pie
                  data={slices}
                  dataKey="count"
                  nameKey="label"
                  innerRadius="64%"
                  outerRadius="94%"
                  paddingAngle={1}
                  stroke={pal.surface}
                  strokeWidth={2}
                  isAnimationActive={false}
                  onClick={(_, i) => go(slices[i])}
                >
                  {slices.map((s, i) => (
                    <Cell key={s.key} fill={styles[i].color} fillOpacity={styles[i].opacity} style={{ cursor: 'pointer', outline: 'none' }} />
                  ))}
                </Pie>
              </PieChart>
            </ResponsiveContainer>
            <div className="core-donut-center" aria-hidden="true">
              <b>{total >= 1_000_000 ? fmtCompact(total) : fmtInt(total)}</b>
              <span>{t('dashboard:errors.unit')}</span>
            </div>
          </div>
          <div className="core-errors-side">
            <ul className="core-errors-legend">
              {slices.map((s, i) => (
                <li key={s.key}>
                  <button
                    type="button"
                    className={`core-errors-row ${picked?.key === s.key ? 'on' : ''}`}
                    onClick={() => go(s)}
                    title={period ? t('dashboard:errors.showRuns') : t('dashboard:errors.openDiagnostics')}
                  >
                    <i style={{ background: styles[i].color, opacity: styles[i].opacity }} />
                    <span className="core-errors-name">{s.label}</span>
                    <span className="core-errors-count">{fmtInt(s.count)}</span>
                    <span className="core-errors-share">{fmtPct(s.share, 1)}</span>
                  </button>
                </li>
              ))}
            </ul>
            {picked && (
              <ul className="core-errors-runs" aria-label={t('dashboard:errors.runsWith', { label: picked.label })}>
                {pickedRuns.slice(0, MAX_SLICE_RUNS).map((r) => (
                  <li key={r.runId}>
                    <Link to={diagnosticsPath(r.runId, picked.key)}>
                      {t('dashboard:errors.runLine', { test: r.testName, date: fmtDateTime(r.startedAt), n: fmtInt(r.count) })}
                    </Link>
                  </li>
                ))}
                {pickedRuns.length > MAX_SLICE_RUNS && (
                  <li className="core-note">{t('dashboard:errors.moreRuns', { n: pickedRuns.length - MAX_SLICE_RUNS })}</li>
                )}
              </ul>
            )}
          </div>
        </div>
        {period && periodFailed > 0 && (
          <div className="core-warn-note" role="status">
            <span>{t('dashboard:errors.periodFailed', { runs: runsWord(periodFailed) })}</span>
            {retry}
          </div>
        )}
      </div>
    );
  }

  return (
    <DashCard title={title} icon="alert" sub={sub} extra={extra}>
      {body}
    </DashCard>
  );
}

// ---------- recent runs ----------

type SortKey = 'testName' | 'status' | 'durationSec' | 'avgRps' | 'p95Ms' | 'errorRate' | 'startedAt';
type StatusFilter = 'all' | 'running' | 'passed' | 'failed' | 'stopped';

const FILTER_MATCH: Record<StatusFilter, (s: Run['status']) => boolean> = {
  all: () => true,
  running: (s) => s === 'running' || s === 'queued',
  passed: (s) => s === 'passed',
  failed: (s) => s === 'failed' || s === 'error',
  stopped: (s) => s === 'stopped',
};

const MAX_ROWS = 8;

function sortRows(rows: RecentRunRow[], key: SortKey, dir: 1 | -1): RecentRunRow[] {
  const val = (r: RecentRunRow): string | number | null => (key === 'startedAt' ? Date.parse(r.startedAt) : r[key]);
  return [...rows].sort((a, b) => {
    const x = val(a);
    const y = val(b);
    if (x === null || (typeof x === 'number' && !Number.isFinite(x))) return y === null ? 0 : 1;
    if (y === null || (typeof y === 'number' && !Number.isFinite(y))) return -1;
    const c = typeof x === 'string' ? x.localeCompare(String(y)) : x - Number(y);
    return c * dir;
  });
}

export function RecentRunsWidget({ model, span }: WidgetProps) {
  const navigate = useNavigate();
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'startedAt', dir: -1 });
  const raw = model.raw;
  const runs = raw?.runs;
  const { days, now } = model;
  const rows = useMemo(() => {
    if (!runs) return [];
    // Without a filter the 8 newest runs; with one, the 8 newest matching runs.
    const pool = recentRunRows(runs, days, now, filter === 'all' ? MAX_ROWS : runs.length);
    const picked = pool.filter((r) => FILTER_MATCH[filter](r.status)).slice(0, MAX_ROWS);
    return sort.key === 'startedAt' && sort.dir === -1 ? picked : sortRows(picked, sort.key, sort.dir);
  }, [runs, days, now, filter, sort]);

  const extra = (
    <>
      <select
        className="input core-filter"
        aria-label={t('dashboard:recent.filter')}
        value={filter}
        onChange={(e) => setFilter(e.target.value as StatusFilter)}
      >
        <option value="all">{t('common:misc.all')}</option>
        <option value="running">{t('dashboard:recent.running')}</option>
        <option value="passed">{t('dashboard:recent.passed')}</option>
        <option value="failed">{t('dashboard:recent.failed')}</option>
        <option value="stopped">{t('dashboard:recent.stopped')}</option>
      </select>
      <Link className="dash-link" to="/reports">
        {t('dashboard:recent.allReports')}
      </Link>
    </>
  );
  const gate = gateBody(model, 5);
  if (gate) {
    return (
      <DashCard title={t('dashboard:cards.recent-runs.title')} icon="runs" extra={extra}>
        {gate}
      </DashCard>
    );
  }

  const mid = span >= 6;
  const full = span >= 9;
  const th = (key: SortKey, label: string, num = false) => (
    <th className={num ? 'num' : undefined} aria-sort={sort.key === key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
      <button
        type="button"
        className="core-th"
        onClick={() => setSort((s) => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: key === 'testName' || key === 'status' ? 1 : -1 }))}
      >
        {label}
        {sort.key === key && <Icon name={sort.dir === 1 ? 'up' : 'down'} size={10} />}
      </button>
    </th>
  );

  return (
    <DashCard title={t('dashboard:cards.recent-runs.title')} icon="runs" extra={extra} flush>
      {rows.length === 0 ? (
        <DashEmpty title={filter === 'all' ? t('dashboard:recent.none', { days }) : t('dashboard:recent.noMatch')} />
      ) : (
        <div className="dash-scroll">
          <table className="dash-table core-table">
            <thead>
              <tr>
                {th('testName', t('dashboard:cols.test'))}
                {th('status', t('dashboard:cols.status'))}
                {mid && th('durationSec', t('dashboard:cols.duration'), true)}
                {full && th('avgRps', t('dashboard:cols.avgRps'), true)}
                {th('p95Ms', 'P95', true)}
                {th('errorRate', t('dashboard:cols.errorRate'), true)}
                {th('startedAt', t('dashboard:cols.started'), true)}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr
                  key={r.runId}
                  className="clickable"
                  tabIndex={0}
                  onClick={() => navigate(`/runs/${encodeURIComponent(r.runId)}`)}
                  onKeyDown={(e) => {
                    if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                      e.preventDefault();
                      navigate(`/runs/${encodeURIComponent(r.runId)}`);
                    }
                  }}
                >
                  <td>
                    <Link className="core-test-link" to={`/tests/${encodeURIComponent(r.testId)}`} onClick={stopClick}>
                      {r.testName}
                    </Link>
                  </td>
                  <td>
                    <RunStatusBadge status={r.status} />
                  </td>
                  {mid && <td className="num">{fmtHms(r.durationSec)}</td>}
                  {full && <td className="num">{r.avgRps === null ? <NA /> : fmtRps(r.avgRps)}</td>}
                  <td className="num">{r.p95Ms === null ? <NA /> : fmtMs(r.p95Ms)}</td>
                  <td className={`num ${errorRateClass(r.errorRate)}`}>{r.errorRate === null ? <NA /> : fmtPct(r.errorRate)}</td>
                  <td className="num">{timeAgo(r.startedAt, now)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </DashCard>
  );
}

