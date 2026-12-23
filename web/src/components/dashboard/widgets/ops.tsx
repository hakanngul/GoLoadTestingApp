// Operational dashboard widgets (P1): workers, health, slowest
// endpoints, trend, alerts. Health and trend live in
// ops-health.tsx / ops-trend.tsx and are re-exported here.
import { Trans, useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import { i18n } from '../../../i18n/index.ts';
import { deriveAlerts, slowestEndpointsMin, workerRows, type AlertSeverity, type DashAlert, type WorkerRow } from '../../../lib/dashboard';
import { fmtDateTime, fmtInt, fmtMs, fmtPct, fmtTime, timeAgo } from '../../../lib/format';
import { Icon } from '../../ui';
import { DashCard, DashEmpty, MethodTag, NA } from '../DashCommon';
import type { WidgetProps } from '../types';
import { FocusScope, gateCard } from './ops-shared';
import './ops.css';

export { HealthWidget } from './ops-health';
export { TrendWidget } from './ops-trend';

// ---------- Worker health ----------

const WORKER_TONE: Record<WorkerRow['state'], string> = { active: 'good', busy: 'info', disconnected: 'bad' };

function workerState(state: WorkerRow['state']): { label: string; tone: string } {
  const label = {
    active: i18n.t('dashboard:workers.stateActive'),
    busy: i18n.t('dashboard:workers.stateBusy'),
    disconnected: i18n.t('dashboard:workers.stateDisconnected'),
  }[state];
  return { label, tone: WORKER_TONE[state] };
}

function heartbeat(sec: number): string {
  if (!Number.isFinite(sec)) return '—';
  const s = Math.max(0, Math.floor(sec));
  if (s < 60) return i18n.t('dashboard:workers.agoSec', { n: s });
  if (s < 3600) return i18n.t('dashboard:workers.agoMin', { n: Math.floor(s / 60) });
  if (s < 86400) return i18n.t('dashboard:workers.agoHour', { n: Math.floor(s / 3600) });
  return i18n.t('dashboard:workers.agoDay', { n: Math.floor(s / 86400) });
}

/** The master's own load generator (worker id "local", addr "in-process"). */
function isLocalWorker(r: WorkerRow): boolean {
  return r.id === 'local' || r.addr === 'in-process';
}

export function WorkersWidget({ model, span }: WidgetProps) {
  const { t } = useTranslation(['dashboard', 'common']);
  const nav = useNavigate();
  const title = t('cards.workers.title');
  const gate = gateCard(model, title, 'workers');
  if (gate || !model.raw) return <>{gate}</>;

  const all = workerRows(model.raw.workers, model.now);
  const remote = all.filter((r) => !isLocalWorker(r));
  const local = all.filter(isLocalWorker);
  const workersLink = (
    <Link className="dash-link" to="/settings?tab=workers">
      {t('workers.link')}
    </Link>
  );
  if (remote.length === 0) {
    const gen = local[0];
    if (!gen) {
      return (
        <DashCard title={title} icon="workers" extra={workersLink}>
          <DashEmpty title={t('workers.noneReported')}>
            <Trans t={t} i18nKey="workers.noneBody" components={{ code: <code /> }} />
          </DashEmpty>
        </DashCard>
      );
    }
    const st = workerState(gen.state);
    const idle = gen.cpu === 0 && gen.state === 'active';
    const cpu = Number.isFinite(gen.cpu) ? (idle ? t('common:workerState.idle') : `${Math.round(gen.cpu * 100)}%`) : null;
    return (
      <DashCard title={title} icon="workers" extra={workersLink}>
        <div className="ops-local">
          <div className="ops-local-head">
            <b>{t('workers.inProcess')}</b>
            <span className={`dash-status ${st.tone}`}>{st.label}</span>
          </div>
          <dl className="ops-local-stats">
            <div>
              <dt>CPU</dt>
              <dd>{cpu === null ? <NA /> : cpu}</dd>
            </div>
            <div>
              <dt>{t('cols.lastHeartbeat')}</dt>
              <dd title={gen.lastSeen}>{heartbeat(gen.heartbeatAgeSec)}</dd>
            </div>
          </dl>
          <p className="ops-note">
            <Trans t={t} i18nKey="workers.startRemote" components={{ code: <code /> }} />
          </p>
        </div>
      </DashCard>
    );
  }

  // Real remote workers first (disconnected ones on top), the local generator last.
  const rows = [...remote, ...local];
  const live = remote.filter((r) => r.state !== 'disconnected').length;
  const tone = live === remote.length ? 'good' : live === 0 ? 'bad' : 'warn';
  const badge = (
    <Link className={`dash-status ${tone}`} to="/settings?tab=workers" title={t('workers.openWorkers')} style={{ textTransform: 'none' }}>
      {t('workers.activeBadge', { live, total: remote.length })}
    </Link>
  );
  const compact = span <= 3;
  return (
    <DashCard title={title} icon="workers" extra={badge} flush>
      <div className="dash-scroll">
        <table className="dash-table">
          <thead>
            <tr>
              <th>{t('cols.worker')}</th>
              <th>{t('cols.status')}</th>
              <th className="num">CPU</th>
              {!compact && (
                <>
                  <th className="num">{t('cols.users')}</th>
                  <th className="num">RPS</th>
                </>
              )}
              <th className="num">{t('cols.lastHeartbeat')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const st = workerState(r.state);
              const lost = r.state === 'disconnected';
              return (
                <tr key={r.id} className={`clickable ${lost ? 'ops-row-lost' : ''}`} onClick={() => nav('/settings?tab=workers')}>
                  <td className="mono" title={r.addr || r.id}>
                    {lost && (
                      <span className="ops-lost-icon" title={t('workers.disconnected')} role="img" aria-label={t('workers.disconnected')}>
                        <Icon name="alert" size={13} />
                      </span>
                    )}
                    {r.id}
                  </td>
                  <td>
                    <span className={`dash-status ${st.tone}`}>{st.label}</span>
                  </td>
                  <td className="num" title={lost ? t('workers.lastReported') : undefined}>
                    {Number.isFinite(r.cpu) ? `${Math.round(r.cpu * 100)}%` : <NA />}
                  </td>
                  {!compact && (
                    <>
                      <td className="num">
                        <NA title={t('workers.noUsers')} />
                      </td>
                      <td className="num">
                        <NA title={t('workers.noRps')} />
                      </td>
                    </>
                  )}
                  <td className="num" title={r.lastSeen}>
                    {heartbeat(r.heartbeatAgeSec)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </DashCard>
  );
}

// ---------- Slowest endpoints ----------

export function SlowestEndpointsWidget({ model, span }: WidgetProps) {
  const { t } = useTranslation(['dashboard', 'common']);
  const nav = useNavigate();
  const title = t('slowest.title');
  const gate = gateCard(model, title, 'gauge');
  if (gate || !model.raw) return <>{gate}</>;

  const focus = model.raw.focus;
  if (!focus || model.endpoints.length === 0) {
    return (
      <DashCard title={title} icon="gauge">
        <DashEmpty title={t('slowest.none')}>{focus ? t('slowest.noResults') : t('slowest.noRun')}</DashEmpty>
      </DashCard>
    );
  }

  const busiest = model.endpoints.reduce((m, e) => Math.max(m, e.requests), 0);
  const minReq = Math.max(20, Math.ceil(busiest * 0.01));
  const rows = slowestEndpointsMin(model.endpoints, 5, minReq);
  const to = `/runs/${focus.run.id}?tab=diagnostics`;
  const link = (
    <Link className="dash-link" to={to}>
      {t('kit.viewAll')}
    </Link>
  );
  const showMethod = span > 3;
  const showReq = span > 4;
  return (
    <DashCard title={title} icon="gauge" extra={link}>
      <FocusScope focus={focus} />
      {rows.length === 0 ? (
        <DashEmpty title={t('slowest.noneQualify')}>{t('slowest.noneQualifyBody', { n: fmtInt(minReq) })}</DashEmpty>
      ) : (
        <div className="dash-scroll ops-flush-x">
          <table className="dash-table">
            <thead>
              <tr>
                <th>#</th>
                {showMethod && <th>{t('cols.method')}</th>}
                <th>{t('cols.endpoint')}</th>
                {showReq && <th className="num">{t('cols.requests')}</th>}
                <th className="num">P95</th>
                <th className="num">{t('cols.errors')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e, i) => (
                <tr key={e.step} className="clickable" onClick={() => nav(to)}>
                  <td>{i + 1}</td>
                  {showMethod && (
                    <td>
                      <MethodTag method={e.method} />
                    </td>
                  )}
                  <td className="ops-endpoint" title={e.step}>
                    {e.path || e.step}
                  </td>
                  {showReq && <td className="num">{fmtInt(e.requests)}</td>}
                  <td className="num">{fmtMs(e.p95Ms)}</td>
                  <td className={`num ${e.errorRate > 0.01 ? 'ops-bad' : ''}`}>{fmtPct(e.errorRate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="ops-note">{t('slowest.leftOut', { n: fmtInt(minReq) })}</p>
    </DashCard>
  );
}

// ---------- Alerts & events ----------

const SEV_TONE: Record<AlertSeverity, string> = { critical: 'bad', warning: 'warn', info: 'info' };

function severityLabel(s: AlertSeverity): string {
  return {
    critical: i18n.t('dashboard:alerts.critical'),
    warning: i18n.t('dashboard:alerts.warning'),
    info: i18n.t('dashboard:alerts.info'),
  }[s];
}

/** Time of day for events from today, relative age ("5d ago") for older ones. */
function alertWhen(iso: string, now: number): string {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return fmtTime(iso);
  return t.toDateString() === new Date(now).toDateString() ? fmtTime(iso) : timeAgo(iso, now);
}

function AlertItem({ a, now }: { a: DashAlert; now: number }) {
  const { t } = useTranslation(['dashboard', 'common']);
  return (
    <li className={`ops-alert ${a.severity}`}>
      <div className="ops-alert-head">
        <span className={`dash-status ${SEV_TONE[a.severity]}`}>{severityLabel(a.severity)}</span>
        <b className="ops-alert-title">{a.title}</b>
        <time className="ops-alert-time" dateTime={a.at} title={fmtDateTime(a.at)}>
          {alertWhen(a.at, now)}
        </time>
      </div>
      {a.description && <div className="ops-alert-desc">{a.description}</div>}
      {a.to && (
        <Link className="dash-link" to={a.to}>
          {t('alerts.details')}
        </Link>
      )}
    </li>
  );
}

export function AlertsWidget({ model }: WidgetProps) {
  const { t } = useTranslation(['dashboard', 'common']);
  const title = t('cards.alerts.title');
  const gate = gateCard(model, title, 'bell');
  if (gate || !model.raw) return <>{gate}</>;

  // deriveAlerts returns the alerts already ordered by severity, then newest first.
  const alerts = deriveAlerts(model.raw, model.slo, model.now);
  const count = (s: AlertSeverity) => alerts.filter((a) => a.severity === s).length;
  const summary = (['critical', 'warning', 'info'] as AlertSeverity[])
    .filter((s) => count(s) > 0)
    .map((s) => {
      const key = s === 'critical' ? 'alerts.summaryCritical' : s === 'warning' ? 'alerts.summaryWarning' : 'alerts.summaryInfo';
      return t(key, { n: count(s) });
    })
    .join(' · ');
  return (
    <DashCard
      title={title}
      icon="bell"
      sub={t('kpi.lastDays', { days: model.days })}
      extra={summary ? <span className="ops-muted">{summary}</span> : undefined}
    >
      {alerts.length === 0 ? (
        <DashEmpty title={t('alerts.none')} />
      ) : (
        <ul className="ops-alerts">
          {alerts.map((a) => (
            <AlertItem key={a.id} a={a} now={model.now} />
          ))}
        </ul>
      )}
      <p className="ops-note">{t('alerts.note')}</p>
    </DashCard>
  );
}
