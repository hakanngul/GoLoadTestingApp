// Dashboard cards that answer "did something get worse lately?": regression
// status against baselines, scheduled runs and failed runs of the period.
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { failedRuns, regressionSummary, scheduleSummary } from '../../../lib/dashboard';
import { fmtDateTime, timeAgo } from '../../../lib/format';
import { fmtRelative } from '../../../lib/schedule';
import { DashCard, DashEmpty, RunStatusBadge } from '../DashCommon';
import type { WidgetProps } from '../types';
import { gateCard } from './ops-shared';
import './overview.css';

// ---------- regression status ----------

export function RegressionWidget({ model }: WidgetProps) {
  const { t } = useTranslation(['dashboard', 'common']);
  const title = t('cards.regression.title');
  const gate = gateCard(model, title, 'compare');
  const tests = model.raw?.overview?.tests;
  const runs = model.raw?.runs;
  const sum = useMemo(() => regressionSummary(tests, runs), [tests, runs]);
  if (gate || !model.raw) return <>{gate}</>;
  const extra = (
    <Link className="dash-link" to="/reports">
      {t('regression.reports')}
    </Link>
  );
  if (!model.raw.overview) {
    return (
      <DashCard title={title} icon="compare" extra={extra}>
        <DashEmpty title={t('kit.notAvailable')}>{t('regression.notAvailableBody')}</DashEmpty>
      </DashCard>
    );
  }
  return (
    <DashCard title={title} icon="compare" sub={t('regression.subtitle')} extra={extra} flush>
      {sum.tests === 0 ? (
        <DashEmpty title={t('regression.noTests')}>{t('regression.noTestsBody')}</DashEmpty>
      ) : (
        <>
          <div className="ov-chips">
            <span className={`ov-chip ${sum.regressed.length > 0 ? 'bad' : ''}`}>
              <b>{sum.regressed.length}</b> {t('regression.regressed')}
            </span>
            <span className={`ov-chip ${sum.improved > 0 ? 'good' : ''}`}>
              <b>{sum.improved}</b> {t('regression.improved')}
            </span>
            <span className="ov-chip">
              <b>{sum.unchanged}</b> {t('regression.noChange')}
            </span>
            <span className="ov-chip" title={t('regression.noBaselineTitle')}>
              <b>{sum.noComparison}</b> {t('regression.noBaseline')}
            </span>
            {sum.badBaseline.length > 0 && (
              <span className="ov-chip warn" title={t('regression.badBaselineTitle')}>
                <b>{sum.badBaseline.length}</b> {t('regression.badBaseline')}
              </span>
            )}
          </div>
          {sum.badBaseline.length > 0 && (
            <ul className="ov-list">
              {sum.badBaseline.map((r) => (
                <li key={`bad-${r.testId}`}>
                  <Link className="ov-name" to={`/reports/tests/${encodeURIComponent(r.testId)}`}>
                    {r.testName}
                  </Link>
                  <span className="ov-reason warn">{t('regression.badBaselineReason', { reason: r.reason })}</span>
                  <Link className="dash-link" to={`/runs/${encodeURIComponent(r.runId)}`}>
                    {t('regression.baselineLink')}
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {sum.regressed.length > 0 ? (
            <ul className="ov-list">
              {sum.regressed.slice(0, 5).map((r) => (
                <li key={r.testId}>
                  <Link className="ov-name" to={`/reports/tests/${encodeURIComponent(r.testId)}`}>
                    {r.testName}
                  </Link>
                  <span className="ov-reason bad">{r.reason || t('regression.worse')}</span>
                  {r.runId && (
                    <Link className="dash-link" to={`/runs/${encodeURIComponent(r.runId)}`}>
                      {t('regression.runLink')}
                    </Link>
                  )}
                </li>
              ))}
              {sum.regressed.length > 5 && <li className="ov-more">{t('regression.moreInReports', { n: sum.regressed.length - 5 })}</li>}
            </ul>
          ) : sum.badBaseline.length > 0 ? null : sum.noComparison === sum.tests ? (
            <DashEmpty title={t('regression.noBaselines')}>{t('regression.noBaselinesBody')}</DashEmpty>
          ) : (
            <div className="ov-ok">{t('regression.allGood')}</div>
          )}
        </>
      )}
    </DashCard>
  );
}

// ---------- scheduled runs ----------

export function SchedulesWidget({ model }: WidgetProps) {
  const { t } = useTranslation(['dashboard', 'common']);
  const title = t('cards.schedules.title');
  const gate = gateCard(model, title, 'calendar');
  const list = model.raw?.schedules;
  const sum = useMemo(() => scheduleSummary(list), [list]);
  if (gate || !model.raw) return <>{gate}</>;
  const extra = (
    <Link className="dash-link" to="/schedules">
      {t('schedules.link')}
    </Link>
  );
  if (!list) {
    return (
      <DashCard title={title} icon="calendar" extra={extra}>
        <DashEmpty title={t('kit.notAvailable')}>{t('schedules.notAvailableBody')}</DashEmpty>
      </DashCard>
    );
  }
  const now = model.now;
  return (
    <DashCard
      title={title}
      icon="calendar"
      sub={sum.total > 0 ? t('schedules.enabled', { n: sum.enabled }) : undefined}
      extra={extra}
      flush
    >
      {sum.total === 0 ? (
        <DashEmpty title={t('schedules.none')}>{t('schedules.noneBody')}</DashEmpty>
      ) : (
        <ul className="ov-list">
          {sum.attention.map((s) => (
            <li key={`a-${s.id}`}>
              <span className="ov-name">{s.name}</span>
              <span className={`dash-status ${s.lastStatus === 'error' ? 'bad' : 'warn'}`} title={s.lastMessage || undefined}>
                {s.lastStatus === 'missed' ? t('schedules.missed') : t('common:status.error')}
              </span>
              <span className="ov-when" title={s.lastRunAt ? fmtDateTime(s.lastRunAt) : undefined}>
                {fmtRelative(s.lastRunAt ?? undefined, now)}
              </span>
            </li>
          ))}
          {sum.upcoming.length === 0 ? (
            <li className="ov-more">
              {sum.enabled === 0
                ? sum.total === 1
                  ? t('schedules.onlyDisabled')
                  : t('schedules.allDisabled', { total: sum.total })
                : t('schedules.nothingPlanned')}
            </li>
          ) : (
            sum.upcoming.map((s) => (
              <li key={`u-${s.id}`}>
                <span className="ov-name">{s.name}</span>
                {s.isSuite && <span className="ov-tag">{t('schedules.suite')}</span>}
                <span className="ov-when" title={s.nextRunAt ? fmtDateTime(s.nextRunAt) : undefined}>
                  {fmtRelative(s.nextRunAt ?? undefined, now)}
                </span>
              </li>
            ))
          )}
        </ul>
      )}
    </DashCard>
  );
}

// ---------- failed runs ----------

export function FailedRunsWidget({ model }: WidgetProps) {
  const { t } = useTranslation(['dashboard', 'common']);
  const title = t('cards.failed-runs.title');
  const gate = gateCard(model, title, 'alert');
  const runs = model.raw?.runs;
  const { days, now } = model;
  const f = useMemo(() => failedRuns(runs ?? [], days, now), [runs, days, now]);
  if (gate || !model.raw) return <>{gate}</>;
  return (
    <DashCard
      title={title}
      icon="alert"
      sub={t('failed.sub', { failed: f.failed, finished: f.finished, days })}
      extra={
        <Link className="dash-link" to="/runs">
          {t('failed.allRuns')}
        </Link>
      }
      flush
    >
      {f.rows.length === 0 ? (
        <DashEmpty title={t('failed.none')}>
          {f.finished === 0 ? t('failed.noFinished', { days }) : t('failed.allPassed', { days })}
        </DashEmpty>
      ) : (
        <ul className="ov-list">
          {f.rows.map((r) => (
            <li key={r.runId}>
              <RunStatusBadge status={r.status} />
              <Link className="ov-name" to={`/runs/${encodeURIComponent(r.runId)}`}>
                {r.testName}
              </Link>
              <span className="ov-reason" title={r.reason || undefined}>
                {r.reason}
              </span>
              <span className="ov-when" title={fmtDateTime(r.startedAt)}>
                {timeAgo(r.startedAt, now)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </DashCard>
  );
}
