import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { CardGrid } from '../components/cards/CardGrid';
import SharedCard from '../components/cards/SharedCard';
import { useCardLayout } from '../components/cards/useCardLayout';
import { useDashboardModel } from '../components/dashboard/useDashboardModel';
import '../components/dashboard/page.css';
import { ErrorAlert, Icon } from '../components/ui';
import { dateLocale } from '../i18n/lang.ts';
import { WIDGETS } from '../lib/dashboardLayout';
import type { SharedCardId } from '../lib/sharedCards';
import { useCan } from '../lib/me';
const DAYS_KEY = 'goload.dashboard.days';
const REFRESH_KEY = 'goload.dashboard.refresh';
const PERIODS = [7, 30, 90] as const;
const INTERVALS = [5, 15, 30, 60] as const;
const DEFAULT_DAYS = 30;
const DEFAULT_INTERVAL = 30;

interface RefreshPref {
  on: boolean;
  sec: number;
}

function loadDays(): number {
  try {
    const v = Number(localStorage.getItem(DAYS_KEY));
    return (PERIODS as readonly number[]).includes(v) ? v : DEFAULT_DAYS;
  } catch {
    return DEFAULT_DAYS;
  }
}

function loadRefreshPref(): RefreshPref {
  const def = { on: true, sec: DEFAULT_INTERVAL };
  try {
    const o: unknown = JSON.parse(localStorage.getItem(REFRESH_KEY) ?? 'null');
    if (!o || typeof o !== 'object') return def;
    const { on, sec } = o as Partial<RefreshPref>;
    return {
      on: typeof on === 'boolean' ? on : def.on,
      sec: (INTERVALS as readonly number[]).includes(sec as number) ? (sec as number) : def.sec,
    };
  } catch {
    return def;
  }
}

function store(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage unavailable: the choice lasts for this session only */
  }
}

/** "12:45:30" */
function fmtClock(ms: number): string {
  return new Date(ms).toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
}

// ---------- page ----------

/** `/dashboard`: operational view of running tests, system health and the period summary. */
export function DashboardPage() {
  const { t } = useTranslation(['dashboard', 'common']);
  const nav = useNavigate();
  const canWrite = useCan('write');

  const [days, setDays] = useState(loadDays);
  const [pref, setPref] = useState(loadRefreshPref);
  const { layout, change, reset, editing, setEditing, needs } = useCardLayout('dashboard', WIDGETS);
  const { model, running, calcError } = useDashboardModel({ days, needs, autoRefresh: pref.on, intervalSec: pref.sec });
  const { raw, loading, error, stale, lastSuccess, refresh } = model;

  const pickDays = (d: number) => {
    setDays(d);
    store(DAYS_KEY, String(d));
  };
  const setRefreshPref = (next: RefreshPref) => {
    setPref(next);
    store(REFRESH_KEY, JSON.stringify(next));
  };

  const badge = raw
    ? running > 0
      ? t('page.testsRunning', { count: running })
      : t('page.noTestRunning')
    : loading
      ? t('common:misc.loading')
      : t('page.statusUnknown');

  return (
    <div className="dash">
      <div className="page-head dash-head">
        <div className="dash-title">
          <div className="breadcrumb">{t('page.breadcrumb')}</div>
          <h1>{t('page.title')}</h1>
          <div className="page-sub">{t('page.subtitle')}</div>
        </div>
        <div className="dash-controls">
          <span className={`dash-live ${running > 0 ? 'on' : ''}`} role="status">
            <span className="dash-live-dot" aria-hidden="true" />
            {badge}
          </span>

          <div className="segmented" role="group" aria-label={t('page.period')}>
            {PERIODS.map((d) => (
              <button key={d} type="button" className={d === days ? 'on' : ''} aria-pressed={d === days} onClick={() => pickDays(d)}>
                {t('page.days', { n: d })}
              </button>
            ))}
          </div>

          <div className="dash-refresh">
            <button
              type="button"
              role="switch"
              aria-checked={pref.on}
              className={`dash-switch ${pref.on ? 'on' : ''}`}
              onClick={() => setRefreshPref({ ...pref, on: !pref.on })}
            >
              <span className="dash-switch-track" aria-hidden="true">
                <span className="dash-switch-knob" />
              </span>
              {t('page.autoRefresh')}
            </button>
            <select
              className="input"
              aria-label={t('page.refreshInterval')}
              value={pref.sec}
              disabled={!pref.on}
              onChange={(e) => setRefreshPref({ ...pref, sec: Number(e.target.value) })}
            >
              {INTERVALS.map((s) => (
                <option key={s} value={s}>
                  {s} s
                </option>
              ))}
            </select>
          </div>

          <span className="dash-updated" title={t('page.updatedTitle')}>
            {lastSuccess ? t('page.updated', { time: fmtClock(lastSuccess) }) : loading ? t('page.updating') : t('page.notUpdated')}
          </span>

          <button type="button" className={`btn ${editing ? 'dash-on' : ''}`} aria-pressed={editing} onClick={() => setEditing((v) => !v)}>
            <Icon name={editing ? 'check' : 'settings'} /> {editing ? t('common:actions.done') : t('common:actions.customize')}
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!canWrite}
            title={canWrite ? undefined : t('page.readOnly')}
            onClick={() => nav('/tests/new')}
          >
            <Icon name="plus" /> {t('page.newTest')}
          </button>
        </div>
      </div>

      {stale && lastSuccess && (
        <div className="alert warn dash-stale" role="alert">
          <Icon name="alert" />
          <span>{t('page.stale', { time: fmtClock(lastSuccess) })}</span>
          <button type="button" className="btn sm" onClick={refresh}>
            {t('common:actions.retry')}
          </button>
        </div>
      )}
      {!raw && !!error && (
        <div className="dash-banner">
          <ErrorAlert error={error} title={t('page.loadFailed')} />
          <button type="button" className="btn sm" onClick={refresh}>
            {t('common:actions.retry')}
          </button>
        </div>
      )}
      {!!calcError && (
        <div className="dash-banner">
          <ErrorAlert error={calcError} title={t('page.calcFailed')} />
          <button type="button" className="btn sm" onClick={refresh}>
            {t('common:actions.retry')}
          </button>
        </div>
      )}

      {!calcError && (
        <CardGrid
          catalog={WIDGETS}
          layout={layout}
          onChange={change}
          editing={editing}
          onReset={reset}
          renderCard={(id, span) => <SharedCard id={id as SharedCardId} model={model} span={span} />}
        />
      )}
    </div>
  );
}
