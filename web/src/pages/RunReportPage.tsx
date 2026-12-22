// Run report: pick a run and read its report as a dashboard (Overview / Performance /
// Diagnostics). The numbers come from src/lib/reports2.ts; this page only
// loads the data and lays it out.
import { useEffect, useMemo, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, download, errorText, exportUrls } from '../api/client';
import { isFinished, type Run, type Test } from '../api/types';
import { RunStartDialog } from '../components/RunStartDialog';
import { SendRunDialog } from '../components/SendRunDialog';
import { Menu } from '../components/report';
import { fmtTimeRange } from '../components/reports2/R2Common';
import { LIVE_POLL_MS, RunReportBody, byNewest } from '../components/reports2/RunReportBody';
import { EmptyState, ErrorAlert, Icon, Loading, StatusBadge } from '../components/ui';
import { trServer } from '../i18n/server.ts';
import { fmtInt, fmtSeconds, runDurationS, shortId } from '../lib/format';
import { useAsync } from '../lib/hooks';
import { useCan } from '../lib/me';
import { DEFAULT_WINDOW, runName } from '../lib/report';
import { summarizeYaml, unitFor } from '../lib/scenario';

const PERIODS = [7, 30, 90] as const;
/** `/run-report` (latest finished run) and `/run-report/:id`. */
export function RunReportPage() {
  const { t } = useTranslation('reports');
  const { id } = useParams<{ id: string }>();
  const nav = useNavigate();
  const loc = useLocation();
  const recent = useAsync(() => api.listRuns({ limit: 200 }), []);
  const finished = useMemo(() => (recent.data ?? []).filter((r) => isFinished(r.status)).sort(byNewest), [recent.data]);

  // Without an id, open the latest finished run (keeps ?tab=).
  useEffect(() => {
    if (id || !recent.data) return;
    const latest = finished[0];
    if (latest) nav(`/run-report/${encodeURIComponent(latest.id)}${loc.search}`, { replace: true });
  }, [id, recent.data, finished, nav, loc.search]);

  if (!id) {
    if (recent.error) return <ErrorAlert error={recent.error} title={t('runReport.runsFailed')} />;
    if (!recent.data || finished.length > 0) return <Loading />;
    return (
      <>
        <div className="page-head">
          <div>
            <div className="breadcrumb">{t('runReport.crumb')}</div>
            <h1>{t('runReport.title')}</h1>
          </div>
        </div>
        <div className="card">
          <EmptyState title={t('runReport.noRunsTitle')}>
            {t('runReport.noRunsBody')}
          </EmptyState>
        </div>
      </>
    );
  }
  return <RunReport2 key={id} id={id} recent={finished} />;
}

function RunReport2({ id, recent }: { id: string; recent: Run[] }) {
  const { t } = useTranslation(['reports', 'common']);
  const nav = useNavigate();
  const [params] = useSearchParams();
  const canRun = useCan('run');
  const [sending, setSending] = useState(false);

  const [live, setLive] = useState(false);
  const poll = live ? LIVE_POLL_MS : undefined;
  const run = useAsync(() => api.getRun(id), [id], poll);
  const status = run.data?.status;
  useEffect(() => setLive(!!status && !isFinished(status)), [status]);

  // Reload the report once more when the status changes (e.g. the run ends).
  const report = useAsync(() => api.runReport(id, DEFAULT_WINDOW), [id, status], poll);
  const testId = run.data?.test_id ?? '';
  const test = useAsync<Test | undefined>(() => (testId ? api.getTest(testId) : Promise.resolve(undefined)), [testId]);

  const [days, setDays] = useState<number>(30);
  const [rerun, setRerun] = useState(false);
  const [toast, setToast] = useState<{ text: string; bad?: boolean } | null>(null);
  useEffect(() => {
    if (!toast) return;
    const h = window.setTimeout(() => setToast(null), 3000);
    return () => window.clearTimeout(h);
  }, [toast]);

  const r = run.data;
  const scenario = useMemo(() => (r ? summarizeYaml(r.yaml) : null), [r]);

  // Run picker: recent finished runs of the period, plus this run.
  const pickerRuns = useMemo(() => {
    const since = Date.now() - days * 86400_000;
    const list = recent.filter((x) => Date.parse(x.started_at) >= since);
    if (r && !list.some((x) => x.id === r.id)) list.unshift(r);
    return list.sort(byNewest);
  }, [recent, days, r]);

  if (run.error && !r) return <ErrorAlert error={run.error} title={t('runReport.runFailed')} />;
  if (!r) return <Loading />;

  const openRun = (rid: string) => nav(`/run-report/${encodeURIComponent(rid)}${params.toString() ? `?${params.toString()}` : ''}`);
  const dl = (url: string, name: string, what: string) => {
    setToast({ text: t('runReport.toast.downloading', { what }) });
    download(url, name).catch((e) => setToast({ text: t('runReport.toast.downloadFailed', { what, message: errorText(e).message }), bad: true }));
  };
  const share = () => {
    const url = window.location.href;
    if (!navigator.clipboard) {
      setToast({ text: t('runReport.toast.noClipboard'), bad: true });
      return;
    }
    navigator.clipboard
      .writeText(url)
      .then(() => setToast({ text: t('runReport.toast.copied') }))
      .catch(() => setToast({ text: t('runReport.toast.copyFailed'), bad: true }));
  };

  const durationSec = runDurationS(r.started_at, r.finished_at);
  const workers = Math.max(1, r.workers || 1);
  const meta = [
    runName(r),
    `${fmtTimeRange(r, durationSec)} (${fmtSeconds(durationSec)})`,
    r.test_name,
    scenario ? t('runReport.meta.target', { peak: fmtInt(scenario.peak), unit: unitFor(scenario.model) }) : '',
    t('runReport.meta.workers', { count: workers }),
  ].filter(Boolean);
  const fileBase = `goload-${r.test_name}-${shortId(r.id)}`;

  return (
    <div className="r2">
      <div className="page-head r2-head">
        <div style={{ minWidth: 0 }}>
          <div className="breadcrumb">
            <Link to="/run-report">{t('runReport.crumb')}</Link> / <Link to={`/tests/${encodeURIComponent(r.test_id)}`}>{r.test_name}</Link>
          </div>
          <h1 className="row" style={{ gap: 10 }}>
            {t('runReport.title')} <StatusBadge status={r.status} />
          </h1>
          <div className="page-sub r2-meta">
            {meta.map((x, i) => (
              <span key={i}>{x}</span>
            ))}
          </div>
        </div>
        <span className="spacer" />
        <div className="row wrap no-print r2-actions">
          <button className="btn" onClick={share} title={t('runReport.shareTitle')}>
            <Icon name="share" size={14} /> {t('common:actions.share')}
          </button>
          <Menu
            label={
              <>
                <Icon name="download" size={14} /> {t('common:actions.export')}
              </>
            }
            items={[
              {
                label: 'CSV',
                hint: t('runReport.export.csvHint'),
                icon: 'download',
                onSelect: () => dl(exportUrls.csv(r.id), `goload-${shortId(r.id)}-metrics.csv`, 'CSV'),
              },
              {
                label: 'JSON',
                hint: t('runReport.export.jsonHint'),
                icon: 'download',
                onSelect: () => dl(exportUrls.json(r.id), `goload-${shortId(r.id)}.json`, 'JSON'),
              },
            ]}
          />
          {canRun && (
            <button className="btn" onClick={() => setRerun(true)} disabled={!test.data} title={t('runReport.rerunTitle')}>
              <Icon name="refresh" size={14} /> {t('runReport.rerun')}
            </button>
          )}
          {canRun && isFinished(r.status) && (
            <button className="btn" onClick={() => setSending(true)} title={t('runReport.slackTitle')}>
              <Icon name="share" size={14} /> {t('runReport.slack')}
            </button>
          )}
          <button className="btn primary" onClick={() => dl(exportUrls.html(r.id, DEFAULT_WINDOW), `${fileBase}.html`, t('runReport.htmlReport'))}>
            <Icon name="file" size={14} /> {t('runReport.downloadReport')}
          </button>
        </div>
      </div>

      <div className="r2-toolbar no-print">
        <label className="r2-picker">
          <span className="muted">{t('runReport.toolbar.run')}</span>
          <select className="input" value={r.id} onChange={(e) => openRun(e.target.value)} aria-label={t('runReport.toolbar.runToShow')}>
            {pickerRuns.map((x) => (
              <option key={x.id} value={x.id}>
                {x.test_name} · {runName(x)} · {t(`common:status.${x.status}`)}
              </option>
            ))}
          </select>
        </label>
        <div className="segmented" role="group" aria-label={t('runReport.toolbar.lastDays')}>
          {PERIODS.map((p) => (
            <button key={p} className={p === days ? 'on' : ''} aria-pressed={p === days} onClick={() => setDays(p)}>
              {t('runReport.toolbar.days', { n: p })}
            </button>
          ))}
        </div>
        <span className="spacer" />
        <Link to={`/runs/${encodeURIComponent(r.id)}`} className="text-2" style={{ fontSize: 12 }}>
          {t('runReport.toolbar.openRun')}
        </Link>
      </div>

      {live && (
        <div className="alert info r2-alert" role="status">
          <Trans
            t={t}
            i18nKey="runReport.live"
            values={{ status: t(`common:status.${r.status}`), sec: LIVE_POLL_MS / 1000 }}
            components={{ b: <b />, a: <Link to={`/runs/${encodeURIComponent(r.id)}`} /> }}
          />
        </div>
      )}
      {r.error && (
        <div className="alert bad r2-alert">
          <div className="alert-title">{t('runReport.runError')}</div>
          <div className="mono">{trServer(r.error)}</div>
        </div>
      )}
      <RunReportBody run={r} report={report} win={DEFAULT_WINDOW} test={test} live={live} />

      {rerun && test.data && <RunStartDialog test={test.data} onClose={() => setRerun(false)} />}
      {sending && (
        <SendRunDialog
          run={r}
          onClose={() => setSending(false)}
          onSent={(name) => {
            setSending(false);
            setToast({ text: t('runReport.toast.sent', { name }) });
          }}
        />
      )}
      {toast && (
        <div className={`toast ${toast.bad ? 'bad' : ''}`} role="status">
          {toast.text}
        </div>
      )}
    </div>
  );
}
