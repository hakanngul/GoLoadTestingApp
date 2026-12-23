import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api/client';
import { ErrorAlert, Icon, Kpi, Loading, StatusBadge } from '../components/ui';
import { fmtDateTime, fmtInt, fmtMs, fmtPct, fmtRps, fmtSeconds, runDurationS } from '../lib/format';
import { trServer } from '../i18n/server.ts';
import { useAsync, useNow } from '../lib/hooks';
import { describeLoad } from '../lib/schedule';
import { formatStartedBy } from '../lib/tokens';
import { describeMode, isActive, itemDurationS, itemStatusLabel, itemTone, progress } from '../lib/suite';

/** One suite run: live progress of each test case and its key numbers. */
export function SuiteRunPage() {
  const { t } = useTranslation(['suites', 'common']);
  const { id = '' } = useParams();
  const [poll, setPoll] = useState(2000);
  const run = useAsync(
    () =>
      api.getSuiteRun(id).then((r) => {
        if (!isActive(r)) setPoll(0);
        return r;
      }),
    [id],
    poll || undefined,
  );
  const now = useNow(1000);
  const [stopping, setStopping] = useState(false);
  const [err, setErr] = useState<unknown>(null);

  if (run.error && !run.data) return <ErrorAlert error={run.error} title={t('suites.run.loadFailed')} />;
  if (!run.data) return <Loading />;
  const r = run.data;
  const active = isActive(r);
  const p = progress(r);

  const stop = async () => {
    setStopping(true);
    setErr(null);
    try {
      await api.stopSuiteRun(r.id);
      run.reload();
    } catch (e) {
      setErr(e);
    } finally {
      setStopping(false);
    }
  };

  const elapsed = r.finished_at ? runDurationS(r.started_at, r.finished_at) : Math.max(0, (now - Date.parse(r.started_at)) / 1000);

  return (
    <>
      <div className="page-head">
        <div>
          <div className="breadcrumb">
            <Link to="/suites">{t('suites.list.title')}</Link> / <Link to={`/suites/${r.suite_id}`}>{r.suite_name}</Link> /
          </div>
          <h1 className="row" style={{ gap: 10 }}>
            {t('suites.run.title')} <StatusBadge status={r.status} />
          </h1>
          <div className="page-sub">
            {fmtDateTime(r.started_at)} · {describeMode(r)}
            {r.label ? ` · ${r.label}` : ''}
            {r.started_by ? ` · ${t('suites.run.startedBy', { who: formatStartedBy(r.started_by) })}` : ''}
          </div>
        </div>
        <span className="spacer" />
        {active && (
          <button className="btn danger" onClick={stop} disabled={stopping}>
            <Icon name="stop" size={11} /> {stopping ? t('suites.run.stopping') : t('suites.run.stop')}
          </button>
        )}
      </div>

      <ErrorAlert error={err} title={t('suites.run.stopFailed')} />
      {r.error && <div className="alert bad">{trServer(r.error)}</div>}

      <div className="kpis">
        <Kpi
          label={t('suites.run.kpiProgress')}
          value={`${p.done}/${p.total}`}
          sub={active ? t('suites.run.kpiProgressActive') : t('suites.run.kpiProgressDone')}
        />
        <Kpi label={t('suites.run.kpiPassed')} value={p.passed} />
        <Kpi label={t('suites.run.kpiFailed')} value={p.failed} tone={p.failed ? 'bad' : undefined} />
        <Kpi label={t('suites.run.kpiSkipped')} value={p.skipped} tone={p.skipped ? 'warn' : undefined} />
        <Kpi label={t('suites.run.kpiDuration')} value={fmtSeconds(elapsed)} />
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div className="table-wrap">
          <table className="t">
            <thead>
              <tr>
                <th>#</th>
                <th>{t('suites.run.colTest')}</th>
                <th>{t('suites.run.colStatus')}</th>
                <th className="num">{t('suites.run.colDuration')}</th>
                <th className="num">{t('suites.run.colRequests')}</th>
                <th className="num">RPS</th>
                <th className="num">p95</th>
                <th className="num">{t('suites.run.colErrors')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {r.items.map((it, i) => {
                const d = itemDurationS(it, now);
                const sum = it.summary;
                return (
                  <tr key={i}>
                    <td className="muted">{i + 1}</td>
                    <td className="name-cell">
                      {it.test_name || <span className="muted">{t('suites.deletedTest')}</span>}
                      {it.load && (
                        <div className="sub">
                          <span className="suite-load-tag" title={t('suites.run.overrideTitle')}>
                            {t('suites.run.override', { load: describeLoad(it.load) })}
                          </span>
                        </div>
                      )}
                      {it.error && <div className="sub bad">{trServer(it.error)}</div>}
                    </td>
                    <td>
                      <span className={`badge ${itemTone(it.status)}`}>{itemStatusLabel(it.status)}</span>
                    </td>
                    <td className="num">{d === undefined ? '—' : fmtSeconds(d)}</td>
                    <td className="num">{sum ? fmtInt(sum.requests) : '—'}</td>
                    <td className="num">{sum ? fmtRps(sum.rps) : '—'}</td>
                    <td className="num">{sum ? fmtMs(sum.p95_ms) : '—'}</td>
                    <td className={`num ${sum && sum.error_rate > 0 ? 'bad' : ''}`}>{sum ? fmtPct(sum.error_rate) : '—'}</td>
                    <td className="actions">
                      {it.run_id && (
                        <Link className="btn sm" to={`/runs/${it.run_id}`}>
                          {it.status === 'running' || it.status === 'queued' ? t('suites.run.live') : t('suites.run.report')}
                        </Link>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
      {active && (
        <p className="hint" style={{ marginTop: 10 }}>
          {t('suites.run.hint')}
        </p>
      )}
    </>
  );
}
