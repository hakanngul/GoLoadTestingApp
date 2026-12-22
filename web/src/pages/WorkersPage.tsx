import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { api } from '../api/client';
import { EmptyState, ErrorAlert, Loading, WorkerStateBadge } from '../components/ui';
import { fmtDateTime, shortId, timeAgo } from '../lib/format';
import { useAsync, useNow } from '../lib/hooks';
import type { Worker } from '../api/types';
import { isMasterWorker } from '../lib/workers';

function CpuBar({ v }: { v: number }) {
  const pct = Math.round(Math.max(0, Math.min(1, v)) * 100);
  const color = v > 0.9 ? 'var(--bad)' : v > 0.75 ? 'var(--warn)' : 'var(--accent)';
  return (
    <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
      <div className="progress" style={{ width: 80 }}>
        <div style={{ width: `${pct}%`, background: color }} />
      </div>
      <span className="num" style={{ width: 36 }}>
        {pct}%
      </span>
    </div>
  );
}

const stateOrder: Record<string, number> = { busy: 0, idle: 1, lost: 2 };

function WorkerRow({ w, now, master }: { w: Worker; now: number; master?: boolean }) {
  const { t } = useTranslation('settings');
  const lost = w.state === 'lost';
  return (
    <tr className={master ? 'row-master' : lost ? 'row-lost' : undefined}>
      <td style={{ fontWeight: 600 }}>
        {master ? (
          <span>
            {t('workers.master')}{' '}
            <span className="text-2" style={{ fontWeight: 400 }}>
              {t('workers.masterInProcess')}
            </span>
          </span>
        ) : (
          <span className="mono">{w.id}</span>
        )}
      </td>
      <td className="mono text-2">{master ? <span className="muted">{t('workers.sameProcess')}</span> : w.addr}</td>
      <td>
        <WorkerStateBadge state={w.state} />
      </td>
      <td>
        {w.run_id ? (
          <Link className="mono" to={`/runs/${w.run_id}`}>
            {shortId(w.run_id)}
          </Link>
        ) : (
          <span className="muted">—</span>
        )}
      </td>
      <td className="num">{lost ? <span className="muted">—</span> : <CpuBar v={w.cpu} />}</td>
      <td className="mono text-2">{w.version || '—'}</td>
      <td className="text-2" title={fmtDateTime(w.last_seen)}>
        {timeAgo(w.last_seen, now)}
      </td>
    </tr>
  );
}

/** `embedded` renders it as a Settings tab: no page title. */
export function WorkersPage({ embedded = false }: { embedded?: boolean } = {}) {
  const { t } = useTranslation('settings');
  const workers = useAsync(() => api.listWorkers(), [], 5000);
  const now = useNow(5000);
  const list = workers.data ?? [];
  const master = list.filter(isMasterWorker);
  const remote = list
    .filter((w) => !isMasterWorker(w))
    .sort((a, b) => (stateOrder[a.state] ?? 3) - (stateOrder[b.state] ?? 3) || a.id.localeCompare(b.id));
  const counts = remote.reduce<Record<string, number>>((acc, w) => ({ ...acc, [w.state]: (acc[w.state] ?? 0) + 1 }), {});

  return (
    <>
      <div className="page-head">
        <div>
          {embedded ? null : <h1>{t('workers.title')}</h1>}
          <div className="page-sub">
            {t('workers.sub')}
            {remote.length > 0 &&
              ` · ${t('workers.subRemote', { n: remote.length, idle: counts.idle ?? 0, busy: counts.busy ?? 0, lost: counts.lost ?? 0 })}`}
          </div>
        </div>
      </div>

      {workers.error ? <ErrorAlert error={workers.error} title={t('workers.loadFailed')} /> : null}

      <div className="card">
        {workers.loading && !workers.data ? (
          <Loading />
        ) : list.length === 0 ? (
          <EmptyState title={t('workers.emptyTitle')}>{t('workers.empty')}</EmptyState>
        ) : (
          <table className="t">
            <thead>
              <tr>
                <th>{t('workers.colWorker')}</th>
                <th>{t('workers.colAddress')}</th>
                <th>{t('workers.colState')}</th>
                <th>{t('workers.colRun')}</th>
                <th className="num">{t('workers.colCpu')}</th>
                <th>{t('workers.colVersion')}</th>
                <th>{t('workers.colLastSeen')}</th>
              </tr>
            </thead>
            <tbody>
              {master.length > 0 && (
                <>
                  <tr className="row-section">
                    <td colSpan={7}>{t('workers.masterSection')}</td>
                  </tr>
                  {master.map((w) => (
                    <WorkerRow key={w.id} w={w} now={now} master />
                  ))}
                </>
              )}
              <tr className="row-section">
                <td colSpan={7}>
                  {t('workers.remoteSection', { n: remote.length - (counts.lost ?? 0) })}
                  {counts.lost ? t('workers.remoteLost', { n: counts.lost }) : ''}
                </td>
              </tr>
              {remote.length === 0 ? (
                <tr>
                  <td colSpan={7} className="muted" style={{ padding: '18px 12px' }}>
                    <Trans t={t} i18nKey="workers.noRemote" components={{ mono: <span className="mono" /> }} />
                  </td>
                </tr>
              ) : (
                remote.map((w) => <WorkerRow key={w.id} w={w} now={now} />)
              )}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
