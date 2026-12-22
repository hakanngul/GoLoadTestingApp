import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, download, errorText, exportUrls, subscribeRun } from '../api/client';
import { isFinished, type LiveStats, type MetricPoint, type Run } from '../api/types';
import { BreakpointCard } from '../components/BreakpointCard';
import { EnvBadge, useDefaultEnvironment } from '../components/EnvBadge';
import { RunCharts } from '../components/charts';
import { RunReportBody } from '../components/reports2/RunReportBody';
import { RunStartDialog } from '../components/RunStartDialog';
import { SendRunDialog } from '../components/SendRunDialog';
import { trServer } from '../i18n/server.ts';
import { useCan } from '../lib/me';
import { LiveStatsPanel } from '../components/livestats';
import { Menu, OverallBadge, RunLabel, WindowControl } from '../components/report';
import { isWindingDown } from '../lib/winddown';
import { ConfirmDialog, ErrorAlert, Icon, Kpi, Loading, Modal, ScheduledBadge, StatusBadge } from '../components/ui';
import {
  fmtClock,
  fmtCompact,
  fmtDateTime,
  fmtInt,
  fmtMs,
  fmtPct,
  fmtRps,
  fmtSeconds,
  fmtTime,
  runDurationS,
  shortId,
} from '../lib/format';
import { useAsync, useNow } from '../lib/hooks';
import { summarizeYaml, unitFor } from '../lib/scenario';
import { formatStartedBy } from '../lib/tokens';
import { remoteWorkers } from '../lib/workers';
import { errorStatusLabel, errorStatusTone } from '../lib/livestats';
import {
  isDefaultWindow,
  parseWindow,
  windowLabel,
  windowParams,
  type WindowSel,
} from '../lib/report';

export function RunPage() {
  const { t } = useTranslation(['runs', 'common']);
  const { id = '' } = useParams<{ id: string }>();
  const [run, setRun] = useState<Run | null>(null);
  const [err, setErr] = useState<unknown>(null);

  useEffect(() => {
    let alive = true;
    setRun(null);
    setErr(null);
    api
      .getRun(id)
      .then((r) => alive && setRun(r))
      .catch((e) => alive && setErr(e));
    return () => {
      alive = false;
    };
  }, [id]);

  const onDone = useCallback((r: Run) => setRun(r), []);

  if (err) return <ErrorAlert error={err} title={t('run.loadFailed')} />;
  if (!run) return <Loading />;
  return isFinished(run.status) ? <ResultView run={run} /> : <LiveView initial={run} onDone={onDone} />;
}

/** Previous / next finished run of the same test (oldest to newest by start time). */
function RunStepper({ run, runs, base }: { run: Run; runs: Run[]; base: string }) {
  const { t } = useTranslation(['runs', 'common']);
  const done = runs.filter((r) => isFinished(r.status)).sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at));
  const i = done.findIndex((r) => r.id === run.id);
  const prev = i > 0 ? done[i - 1] : undefined;
  const next = i >= 0 && i < done.length - 1 ? done[i + 1] : undefined;
  const step = (target: Run | undefined, label: string, title: string) =>
    target ? (
      <Link className="btn" to={`${base}/${target.id}`} title={title}>
        {label}
      </Link>
    ) : (
      <button className="btn" disabled title={title}>
        {label}
      </button>
    );
  return (
    <div className="row" style={{ gap: 4 }}>
      {step(
        prev,
        t('run.stepper.previous'),
        prev ? t('run.stepper.runOf', { date: fmtDateTime(prev.started_at) }) : t('run.stepper.first'),
      )}
      {step(next, t('run.stepper.next'), next ? t('run.stepper.runOf', { date: fmtDateTime(next.started_at) }) : t('run.stepper.latest'))}
    </div>
  );
}

function RunHeader({ run, children }: { run: Run; children?: ReactNode }) {
  const { t } = useTranslation(['runs', 'common']);
  const defaultEnv = useDefaultEnvironment();
  return (
    <div className="page-head run-head">
      <div className="run-head-title">
        <div className="breadcrumb">
          <Link to="/reports">{t('run.breadcrumbReports')}</Link> / <Link to={`/reports/tests/${run.test_id}`}>{run.test_name}</Link> /{' '}
          <span className="mono">{shortId(run.id)}</span>
        </div>
        <h1 className="row" style={{ gap: 10 }}>
          <Link to={`/tests/${run.test_id}`} style={{ color: 'inherit' }}>
            {run.test_name}
          </Link>
          <StatusBadge status={run.status} />
          <RunLabel label={run.label} size="lg" />
          <ScheduledBadge scheduleId={run.schedule_id} size="lg" />
          <EnvBadge name={run.environment} defaultName={defaultEnv} />
          {run.pinned && (
            <span className="muted" title={t('run.pinned')} style={{ display: 'inline-flex' }}>
              <Icon name="pin" size={18} />
            </span>
          )}
        </h1>
        {run.started_by && <div className="page-sub">{t('run.startedBy', { name: formatStartedBy(run.started_by) })}</div>}
      </div>
      <span className="spacer" />
      {children}
    </div>
  );
}

// =====================================================================
// Live monitoring
// =====================================================================

function mergePoints(map: Map<number, MetricPoint>, pts: MetricPoint[]) {
  for (const p of pts) map.set(Math.round(p.elapsed), p);
}

function LiveView({ initial, onDone }: { initial: Run; onDone: (r: Run) => void }) {
  const { t } = useTranslation(['runs', 'common']);
  const [run, setRun] = useState(initial);
  const [points, setPoints] = useState<MetricPoint[]>([]);
  const [connected, setConnected] = useState(true);
  const [confirmStop, setConfirmStop] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [stopErr, setStopErr] = useState<unknown>(null);
  const [live, setLive] = useState<{ stats: LiveStats | null; seq: number }>({ stats: null, seq: 0 });
  const mapRef = useRef(new Map<number, MetricPoint>());
  const now = useNow(1000);

  useEffect(() => {
    const map = mapRef.current;
    map.clear();
    let alive = true;
    let raf = 0;
    const flush = () => {
      raf = 0;
      if (!alive) return;
      setPoints([...map.values()].sort((a, b) => a.elapsed - b.elapsed));
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(flush);
    };
    const unsub = subscribeRun(initial.id, {
      onMetric: (p) => {
        mergePoints(map, [p]);
        schedule();
      },
      onStatus: (r) => alive && setRun(r),
      onStats: (st) => alive && setLive((cur) => ({ stats: st, seq: cur.seq + 1 })),
      onDone: (r) => alive && onDone(r),
      onConnectionChange: (c) => alive && setConnected(c),
    });
    api
      .runMetrics(initial.id)
      .then((pts) => {
        // Backfill without overwriting points that already arrived live.
        for (const p of pts) {
          const k = Math.round(p.elapsed);
          if (!map.has(k)) map.set(k, p);
        }
        schedule();
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      if (raf) cancelAnimationFrame(raf);
      unsub();
    };
  }, [initial.id, onDone]);

  // Safety net while queued: the SSE `status` event flips it to running, but
  // re-check now and then in case an event was missed during a reconnect.
  const isQueued = run.status === 'queued';
  useEffect(() => {
    if (!isQueued) return;
    let alive = true;
    const h = window.setInterval(() => {
      api
        .getRun(initial.id)
        .then((r) => {
          if (!alive || r.status === 'queued') return;
          if (isFinished(r.status)) onDone(r);
          else setRun(r);
        })
        .catch(() => undefined);
    }, 10000);
    return () => {
      alive = false;
      window.clearInterval(h);
    };
  }, [isQueued, initial.id, onDone]);

  const sum = useMemo(() => summarizeYaml(run.yaml), [run.yaml]);
  const total = sum?.total ?? 0;
  const unit = sum ? unitFor(sum.model) : 'it/s';
  const elapsed = run.status === 'queued' ? 0 : runDurationS(run.started_at, undefined);
  const last = points[points.length - 1];
  const totals = useMemo(() => {
    let req = 0;
    let errs = 0;
    let dropped = 0;
    for (const p of points) {
      req += p.requests;
      errs += p.errors;
      dropped += p.dropped;
    }
    return { req, errs, dropped };
  }, [points]);
  const cum = live.stats?.total;
  const cumSub = (v: number | undefined) => t('run.live.cumulative', { value: cum && cum.requests > 0 ? fmtMs(v) : '—' });

  const stop = async () => {
    setStopping(true);
    setStopErr(null);
    try {
      await api.stopRun(run.id);
      setConfirmStop(false);
    } catch (e) {
      setStopErr(e);
    } finally {
      setStopping(false);
    }
  };

  const progress = total > 0 ? Math.min(1, elapsed / total) : 0;
  const queued = run.status === 'queued';
  const cpu = last?.cpu ?? 0;
  const windingDown = isWindingDown(run.status, elapsed, total, last);

  return (
    <>
      <RunHeader run={run}>
        {queued ? (
          <div className="stack" style={{ gap: 2, alignItems: 'flex-end' }}>
            <div className="num" style={{ fontSize: 15, fontWeight: 600 }}>
              {fmtClock(runDurationS(run.started_at, undefined))}
            </div>
            <div className="muted" style={{ fontSize: 11.5 }}>
              {t('run.live.waitingForWorkers')}
            </div>
          </div>
        ) : (
          <div className="stack" style={{ gap: 4, alignItems: 'flex-end' }}>
            <div className="num" style={{ fontSize: 15, fontWeight: 600 }}>
              {fmtClock(elapsed)} <span className="muted">/ {fmtClock(total)}</span>
            </div>
            <div className="progress">
              <div style={{ width: `${progress * 100}%` }} />
            </div>
          </div>
        )}
        <button className="btn danger-solid" onClick={() => setConfirmStop(true)} disabled={stopping}>
          <Icon name="stop" size={11} /> {queued ? t('common:actions.cancel') : t('common:actions.stop')}
        </button>
      </RunHeader>

      {!connected && (
        <div className="alert warn" style={{ marginBottom: 12 }}>
          {t('run.live.disconnected')}
        </div>
      )}
      {(run.warnings ?? []).length > 0 && (
        <div className="alert warn" style={{ marginBottom: 12 }}>
          {(run.warnings ?? []).map((w, i) => (
            <div key={i}>{trServer(w)}</div>
          ))}
        </div>
      )}

      {queued ? (
        <QueuedState run={run} />
      ) : (
        <>
          <div className="kpis" style={{ marginBottom: 12 }}>
            <Kpi
              label={t('run.live.throughput')}
              value={fmtRps(last?.rps)}
              unit="req/s"
              sub={windingDown ? t('run.live.winding') : t('run.live.target', { value: last ? fmtRps(last.target) : '—', unit })}
              help={t('run.live.help.throughput')}
            />
            <Kpi
              label="p50"
              help={t('run.live.help.p50')}
              value={last ? fmtMs(last.p50_ms) : '—'}
              sub={<span title={t('run.live.sinceStart')}>{cumSub(cum?.p50_ms)}</span>}
            />
            <Kpi
              label="p95"
              help={t('run.live.help.p95')}
              value={last ? fmtMs(last.p95_ms) : '—'}
              sub={<span title={t('run.live.sinceStart')}>{cumSub(cum?.p95_ms)}</span>}
            />
            <Kpi
              label="p99"
              help={t('run.live.help.p99')}
              value={last ? fmtMs(last.p99_ms) : '—'}
              sub={<span title={t('run.live.sinceStart')}>{cumSub(cum?.p99_ms)}</span>}
            />
            <Kpi
              label={t('run.live.errorRate')}
              help={t('run.live.help.errorRate')}
              value={fmtPct(last?.error_rate)}
              tone={last && last.error_rate > 0.05 ? 'bad' : last && last.error_rate > 0.01 ? 'warn' : undefined}
              sub={t('run.live.errorsOfRequests', { errors: fmtInt(totals.errs), total: fmtCompact(totals.req) })}
            />
            <Kpi
              label={t('run.live.active')}
              help={t('run.live.help.active')}
              value={fmtInt(last?.active)}
              sub={windingDown ? t('run.live.windingActive') : sum?.model === 'open' && sum.maxVus ? `max_vus ${sum.maxVus}` : t('run.live.inFlight')}
            />
            <Kpi
              label={t('run.live.dropped')}
              help={t('run.live.help.dropped')}
              value={fmtInt(totals.dropped)}
              tone={totals.dropped > 0 ? 'warn' : undefined}
              sub={t('run.live.droppedLastSecond', { n: fmtInt(last?.dropped ?? 0) })}
            />
            <Kpi
              label={t('run.live.generatorCpu')}
              help={t('run.live.help.generatorCpu')}
              value={last ? Math.round(cpu * 100) : '—'}
              unit={last ? '%' : undefined}
              tone={cpu > 0.9 ? 'bad' : cpu > 0.75 ? 'warn' : undefined}
              sub={t('run.live.workers', { count: last?.workers ?? run.workers })}
            />
          </div>

          <RunCharts points={points} targetUnit={unit} xMax={total} />
          <LiveStatsPanel stats={live.stats} seq={live.seq} now={now} startedAt={run.started_at} />
        </>
      )}

      {confirmStop && (
        <ConfirmDialog
          title={queued ? t('run.live.cancelTitle') : t('run.live.stopTitle')}
          message={queued ? t('run.live.cancelMessage') : t('run.live.stopMessage')}
          confirmLabel={queued ? t('run.live.cancelConfirm') : t('run.live.stopConfirm')}
          busy={stopping}
          error={stopErr}
          onConfirm={stop}
          onCancel={() => setConfirmStop(false)}
        />
      )}
    </>
  );
}

/** Shown while a run is `queued` (spot workers are being launched). */
function QueuedState({ run }: { run: Run }) {
  const { t } = useTranslation(['runs', 'common']);
  const fleet = useAsync(() => api.listWorkers(), [], 4000);
  const want = Math.max(1, run.workers || 1);
  const remote = remoteWorkers(fleet.data ?? []);
  // Workers already attached to this run, plus idle ones it can claim.
  const ready = Math.min(want, remote.filter((w) => w.run_id === run.id || (w.state === 'idle' && !w.run_id)).length);
  const launching = Math.max(0, want - ready);
  return (
    <div className="card">
      <div className="queued-state">
        <span className="spinner lg" />
        <h2>{t('run.queued.title')}</h2>
        <p>
          {launching > 0 ? (
            <Trans t={t} i18nKey="run.queued.launching" count={launching} values={{ want }} components={{ b: <strong /> }} />
          ) : (
            t('run.queued.allConnected', { want })
          )}{' '}
          {t('run.queued.autoStart')}
        </p>
        {fleet.data && (
          <>
            <div className="worker-slots" aria-label={t('run.queued.readyAria', { ready, want })}>
              {Array.from({ length: Math.min(want, 32) }, (_, i) => (
                <span key={i} className={i < ready ? 'on' : ''} />
              ))}
            </div>
            <div className="muted num" style={{ fontSize: 12 }}>
              {t('run.queued.ready', { count: want, ready })}
            </div>
          </>
        )}
        <div className="queued-steps">
          <span className="queued-step done">
            <Icon name="check" size={12} /> {t('run.queued.accepted')}
          </span>
          <span className="queued-step active">
            <Icon name="cloud" size={12} /> {t('run.queued.launchingWorkers')}
          </span>
          <span className="queued-step">
            <Icon name="play" size={10} /> {t('run.queued.generatingLoad')}
          </span>
        </div>
      </div>
    </div>
  );
}

// =====================================================================
// Result
// =====================================================================

// The banner title comes from runs:run.result.banner.<key>.
const bannerInfo = {
  passed: { tone: 'good', icon: 'check' },
  failed: { tone: 'bad', icon: 'x' },
  stopped: { tone: 'warn', icon: 'stop' },
  error: { tone: 'bad', icon: 'alert' },
} as const;
type BannerKey = keyof typeof bannerInfo;

export function ResultView({ run: initialRun }: { run: Run }) {
  const { t } = useTranslation(['runs', 'common']);
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const [run, setRun] = useState(initialRun);
  useEffect(() => setRun(initialRun), [initialRun]);
  const win = parseWindow(params);
  const winKey = windowParams(win).toString();
  const report = useAsync(() => api.runReport(run.id, win), [run.id, winKey]);
  const test = useAsync(() => api.getTest(run.test_id), [run.test_id]);
  const errors = useAsync(() => api.runErrors(run.id), [run.id]);
  const errorGroups = useAsync(() => api.runErrorGroups(run.id), [run.id]);
  const [compareOpen, setCompareOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [delBusy, setDelBusy] = useState(false);
  const [delErr, setDelErr] = useState<unknown>(null);
  const [toast, setToast] = useState<{ text: string; bad?: boolean } | null>(null);
  const [baselineBusy, setBaselineBusy] = useState(false);
  const [pinBusy, setPinBusy] = useState(false);
  const [rerun, setRerun] = useState(false);
  const canRun = useCan('run');
  const [sending, setSending] = useState(false);
  // Previous / next steps through the runs of the same test.
  const siblings = useAsync(() => api.listRuns({ testId: initialRun.test_id, limit: 100 }), [initialRun.test_id]);
  const health = useAsync(() => api.health(), []);
  const retentionOn = (health.data?.retention_seconds ?? 0) > 0;
  const sum = useMemo(() => summarizeYaml(run.yaml), [run.yaml]);
  const rep = report.data && report.data.run.id === run.id ? report.data : undefined;
  const bannerKey: BannerKey = run.status in bannerInfo ? (run.status as BannerKey) : 'error';
  const b = bannerInfo[bannerKey];
  const dur = runDurationS(run.started_at, run.finished_at);
  const thresholds = (rep ? rep.thresholds : run.thresholds) ?? [];
  const failedCount = thresholds.filter((th) => !th.passed).length;
  const winText = rep ? windowLabel(rep.window) : windowLabel(win);
  const cmp = rep?.baseline;
  const baselineId = test.data?.baseline_run_id ?? '';
  const isBaseline = baselineId === run.id;
  const hasResults = !!run.summary;

  useEffect(() => {
    if (!toast) return;
    const h = window.setTimeout(() => setToast(null), 3500);
    return () => window.clearTimeout(h);
  }, [toast]);

  const setWindow = (w: WindowSel) => {
    const next = new URLSearchParams(params);
    for (const k of ['window', 'from', 'to']) next.delete(k);
    if (!isDefaultWindow(w)) windowParams(w).forEach((v, k) => next.set(k, v));
    setParams(next, { replace: true });
  };
  const doDelete = async () => {
    setDelBusy(true);
    setDelErr(null);
    try {
      await api.deleteRun(run.id);
      nav(`/runs`, { replace: true });
    } catch (e) {
      setDelErr(e);
      setDelBusy(false);
    }
  };
  const setAsBaseline = async (rid: string) => {
    setBaselineBusy(true);
    try {
      const updated = await api.setBaseline(run.test_id, rid);
      test.setData(updated);
      report.reload();
      setToast({ text: rid ? t('run.toast.baselineSet') : t('run.toast.baselineCleared') });
    } catch (e) {
      setToast({ text: t('run.toast.baselineError', { message: errorText(e).message }), bad: true });
    } finally {
      setBaselineBusy(false);
    }
  };
  const togglePin = async () => {
    setPinBusy(true);
    try {
      const r = await api.updateRun(run.id, { pinned: !run.pinned });
      setRun((cur) => ({ ...cur, pinned: r.pinned ?? false }));
      setToast({ text: r.pinned ? t('run.toast.pinned') : t('run.toast.unpinned') });
    } catch (e) {
      setToast({ text: t('run.toast.pinError', { message: errorText(e).message }), bad: true });
    } finally {
      setPinBusy(false);
    }
  };
  const dl = (url: string, name: string, what: string) => {
    setToast({ text: t('run.toast.downloading', { what }) });
    download(url, name).catch((e) => setToast({ text: t('run.toast.downloadError', { what, message: errorText(e).message }), bad: true }));
  };
  return (
    <>
      <RunHeader run={run}>
        <div className="row no-print" style={{ gap: 8 }}>
          <RunStepper run={run} runs={siblings.data ?? []} base="/runs" />
          <button
            className="btn"
            title={t('run.actions.copyLinkTitle')}
            onClick={() =>
              navigator.clipboard
                ? navigator.clipboard
                    .writeText(window.location.href)
                    .then(() => setToast({ text: t('run.toast.linkCopied') }))
                    .catch(() => setToast({ text: t('run.toast.linkCopyFailed'), bad: true }))
                : setToast({ text: t('run.toast.noClipboard'), bad: true })
            }
          >
            <Icon name="share" size={14} /> {t('common:actions.share')}
          </button>
          <button className="btn" onClick={() => setCompareOpen(true)}>
            <Icon name="compare" size={14} /> {t('run.actions.compareWith')}
          </button>
          <Menu
            label={
              <>
                <Icon name="download" size={14} /> {t('common:actions.export')}
              </>
            }
            items={[
              {
                label: t('run.actions.htmlReport'),
                hint: t('run.actions.printable', { window: winText.toLowerCase() }),
                icon: 'file',
                onSelect: () =>
                  dl(exportUrls.html(run.id, win), `goload-${run.test_name}-${shortId(run.id)}.html`, t('run.actions.htmlReport')),
              },
              {
                label: t('run.actions.csv'),
                hint: t('run.actions.csvHint'),
                icon: 'download',
                onSelect: () => dl(exportUrls.csv(run.id), `goload-${shortId(run.id)}-metrics.csv`, t('run.actions.csv')),
              },
              {
                label: t('run.actions.json'),
                hint: t('run.actions.jsonHint'),
                icon: 'download',
                onSelect: () => dl(exportUrls.json(run.id), `goload-${shortId(run.id)}.json`, t('run.actions.json')),
              },
              { label: t('run.actions.print'), icon: 'print', divider: true, onSelect: () => window.print() },
            ]}
          />
          <button
            className="btn"
            title={t('run.actions.downloadReportTitle', { window: winText.toLowerCase() })}
            onClick={() => dl(exportUrls.html(run.id, win), `goload-${run.test_name}-${shortId(run.id)}.html`, t('run.actions.htmlReport'))}
          >
            <Icon name="file" size={14} /> {t('run.actions.downloadReport')}
          </button>
          {canRun && (
            <button className="btn" onClick={() => setSending(true)} title={t('run.actions.sendToSlackTitle')}>
              <Icon name="share" size={14} /> {t('run.actions.sendToSlack')}
            </button>
          )}
          <button className="btn" onClick={() => nav(`/tests/${run.test_id}`)}>
            <Icon name="edit" size={14} /> {t('run.actions.editTest')}
          </button>
          {canRun && (
            <button className="btn" onClick={() => setRerun(true)} disabled={!test.data} title={t('run.actions.rerunTitle')}>
              <Icon name="refresh" size={14} /> {t('run.actions.rerun')}
            </button>
          )}
          {test.data && (
            <button
              className="btn"
              disabled={baselineBusy || (!isBaseline && run.status !== 'passed')}
              onClick={() => setAsBaseline(isBaseline ? '' : run.id)}
              title={
                isBaseline
                  ? t('run.actions.clearBaselineTitle')
                  : run.status !== 'passed'
                    ? t('run.actions.onlyPassedBaseline')
                    : t('run.actions.setBaselineTitle')
              }
            >
              <Icon name="compare" size={14} /> {isBaseline ? t('run.actions.clearBaseline') : t('run.actions.setBaseline')}
            </button>
          )}
          <button
            className={`btn ghost icon ${run.pinned ? 'on' : ''}`}
            title={run.pinned ? t('run.actions.unpin') : t('run.actions.pin')}
            aria-label={run.pinned ? t('run.actions.unpin') : t('run.actions.pin')}
            aria-pressed={!!run.pinned}
            disabled={pinBusy}
            onClick={togglePin}
          >
            <Icon name="pin" size={15} />
          </button>
          <button
            className="btn ghost icon danger"
            title={t('run.actions.delete')}
            aria-label={t('run.actions.delete')}
            onClick={() => setConfirmDelete(true)}
          >
            <Icon name="trash" size={15} />
          </button>
        </div>
      </RunHeader>
      {sending && (
        <SendRunDialog
          run={run}
          onClose={() => setSending(false)}
          onSent={(name) => {
            setSending(false);
            setToast({ text: t('run.toast.sentTo', { name }) });
          }}
        />
      )}

      <div className="stack" style={{ gap: 12 }}>
        <div className={`banner ${b.tone}`}>
          <div className="banner-icon">
            <Icon name={b.icon} size={16} />
          </div>
          <div className="grow" style={{ minWidth: 0 }}>
            <div className="b-title">{t(`run.result.banner.${bannerKey}`)}</div>
            <div className="b-meta">
              {[
                fmtDateTime(run.started_at),
                sum
                  ? t('run.result.ranOf', { duration: fmtSeconds(dur), planned: fmtSeconds(sum.total) })
                  : t('run.result.ran', { duration: fmtSeconds(dur) }),
                t('run.result.workers', { count: run.workers || 1 }),
                t('run.result.peakCpu', { n: Math.round(run.peak_cpu * 100) }),
                ...(thresholds.length > 0
                  ? [t('run.result.thresholdsPassed', { passed: thresholds.length - failedCount, total: thresholds.length })]
                  : []),
              ].join(' · ')}
            </div>
          </div>
          {cmp && (
            <a className="banner-verdict" href={`#vs-baseline`}>
              <OverallBadge c={cmp} />
              <span className="muted">{t('run.result.vsBaseline')}</span>
            </a>
          )}
        </div>

        <LabelNotes run={run} onSaved={setRun} />
        {retentionOn && (
          <div className="muted no-print" style={{ fontSize: 12 }}>
            {run.pinned ? t('run.result.pinnedNote') : t('run.result.pinHint')}
          </div>
        )}

        {run.error && (
          <div className="alert bad">
            <div className="alert-title">{t('common:errors.title')}</div>
            <div className="mono" style={{ marginTop: 4 }}>
              {trServer(run.error)}
            </div>
          </div>
        )}
        {(run.warnings ?? []).length > 0 && (
          <div className="alert warn">
            <div className="alert-title">{t('run.result.warnings')}</div>
            <ul style={{ fontFamily: 'inherit' }}>
              {(run.warnings ?? []).map((w, i) => (
                <li key={i} style={{ fontFamily: 'inherit' }}>
                  {trServer(w)}
                </li>
              ))}
            </ul>
          </div>
        )}

        {run.summary?.breakpoint && <BreakpointCard breakpoint={run.summary.breakpoint} />}

        {hasResults && (
          <div className="report-toolbar">
            <WindowControl value={win} onChange={setWindow} resolved={rep?.window} allowCustom={win.kind === 'custom'} />
            <span className="spacer" />
            {report.loading && rep && <span className="spinner" aria-label={t('run.result.updating')} />}
            <span className="report-scope">
              <Trans t={t} i18nKey="run.result.figuresOver" values={{ window: winText }} components={{ b: <b /> }} />
            </span>
          </div>
        )}
        {report.error && hasResults ? <ErrorAlert error={report.error} title={t('run.result.windowUnavailable')} /> : null}

        <RunReportBody run={run} report={report} win={win} test={test} live={false} />

        <details className="card collapsible samples" open={!!errorGroups.error}>
          <summary>
            {t('run.result.errorSamples')}
            <span className="muted">{errors.data ? t('run.result.samplesKept', { n: errors.data.length }) : ''}</span>
          </summary>
          {errors.loading ? (
            <Loading />
          ) : errors.error ? (
            <div className="card-body">
              <ErrorAlert error={errors.error} />
            </div>
          ) : (errors.data ?? []).length === 0 ? (
            <div className="empty">{t('run.result.noSamples')}</div>
          ) : (
            <div className="table-wrap errors-wrap">
              <table className="t compact">
                <thead>
                  <tr>
                    <th>{t('run.result.cols.time')}</th>
                    <th>{t('run.result.cols.step')}</th>
                    <th>{t('run.result.cols.status')}</th>
                    <th>{t('run.result.cols.message')}</th>
                  </tr>
                </thead>
                <tbody>
                  {(errors.data ?? []).map((e, i) => (
                    <tr key={i}>
                      <td className="num mono" style={{ textAlign: 'left' }}>
                        {fmtTime(e.t)}
                      </td>
                      <td>{e.step}</td>
                      <td>
                        <span className={`status-chip ${errorStatusTone(e.status)}`}>{errorStatusLabel(e.status)}</span>
                      </td>
                      <td className="mono" style={{ wordBreak: 'break-word' }}>
                        {trServer(e.message)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </details>

        <details className="card collapsible no-print">
          <summary>{t('run.result.scenarioYaml')}</summary>
          <pre className="code">{run.yaml}</pre>
        </details>
      </div>

      {rerun && test.data && <RunStartDialog test={test.data} onClose={() => setRerun(false)} />}
      {compareOpen && <CompareDialog run={run} onClose={() => setCompareOpen(false)} />}
      {confirmDelete && (
        <ConfirmDialog
          title={t('run.delete.title')}
          message={
            <>
              <Trans
                t={t}
                i18nKey={run.label ? 'run.delete.messageLabelled' : 'run.delete.message'}
                values={{ date: fmtDateTime(run.started_at) }}
                components={{ runlabel: <b>{run.label}</b>, test: <b>{run.test_name}</b> }}
              />
              {run.pinned && ` ${t('run.delete.pinnedNote')}`}
              {isBaseline && ` ${t('run.delete.baselineNote')}`}
            </>
          }
          confirmLabel={t('run.delete.confirm')}
          busy={delBusy}
          error={delErr}
          onConfirm={doDelete}
          onCancel={() => setConfirmDelete(false)}
        />
      )}
      {toast && <div className={`toast ${toast.bad ? 'bad' : ''}`}>{toast.text}</div>}
    </>
  );
}

function LabelNotes({ run, onSaved }: { run: Run; onSaved: (r: Run) => void }) {
  const { t } = useTranslation(['runs', 'common']);
  const [editing, setEditing] = useState(false);
  const [label, setLabel] = useState(run.label ?? '');
  const [notes, setNotes] = useState(run.notes ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const start = () => {
    setLabel(run.label ?? '');
    setNotes(run.notes ?? '');
    setErr(null);
    setEditing(true);
  };
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.updateRun(run.id, { label: label.trim(), notes });
      onSaved({ ...run, ...r, label: r.label ?? label.trim(), notes: r.notes ?? notes });
      setEditing(false);
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  if (editing) {
    return (
      <div className="card label-notes editing no-print">
        <div className="card-body stack" style={{ gap: 10 }}>
          <div className="row" style={{ gap: 12, alignItems: 'flex-start' }}>
            <div className="field" style={{ width: 220, flex: 'none' }}>
              <label htmlFor="run-label">{t('run.labelNotes.label')}</label>
              <input
                id="run-label"
                className="input mono"
                value={label}
                maxLength={100}
                placeholder={t('run.labelNotes.labelPlaceholder')}
                autoFocus
                onChange={(e) => setLabel(e.target.value)}
                onKeyDown={(e) => {
                  // save() reports its own errors through setErr.
                  if (e.key === 'Enter') void save();
                  if (e.key === 'Escape') setEditing(false);
                }}
              />
            </div>
            <div className="field grow">
              <label htmlFor="run-notes">{t('run.labelNotes.notes')}</label>
              <textarea
                id="run-notes"
                className="input"
                rows={3}
                value={notes}
                maxLength={10000}
                placeholder={t('run.labelNotes.notesPlaceholder')}
                onChange={(e) => setNotes(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void save();
                  if (e.key === 'Escape') setEditing(false);
                }}
              />
            </div>
          </div>
          <ErrorAlert error={err} title={t('run.labelNotes.saveFailed')} />
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="btn" onClick={() => setEditing(false)}>
              {t('common:actions.cancel')}
            </button>
            <button className="btn primary" onClick={save} disabled={busy}>
              {busy ? t('common:actions.saving') : t('common:actions.save')}
            </button>
          </div>
        </div>
      </div>
    );
  }
  const hasAny = (run.label ?? '').trim() || (run.notes ?? '').trim();
  return (
    <div className={`label-notes ${hasAny ? 'card' : ''}`}>
      {hasAny ? (
        <div className="ln-view">
          <span className="ln-key">{t('run.labelNotes.notes')}</span>
          <span className={`ln-notes ${run.notes ? '' : 'muted'}`}>{run.notes || t('run.labelNotes.noNotes')}</span>
          <button className="btn sm ghost no-print" onClick={start}>
            <Icon name="edit" size={12} /> {t('run.labelNotes.edit')}
          </button>
        </div>
      ) : (
        <div className="ln-empty no-print">
          <button className="linklike" onClick={start}>
            {t('run.labelNotes.add')}
          </button>
          <span className="muted"> — {t('run.labelNotes.addHint')}</span>
        </div>
      )}
    </div>
  );
}

function CompareDialog({ run, onClose }: { run: Run; onClose: () => void }) {
  const { t } = useTranslation(['runs', 'common']);
  const nav = useNavigate();
  const runs = useAsync(() => api.listRuns({ limit: 100 }), []);
  const candidates = (runs.data ?? []).filter((r) => r.id !== run.id && isFinished(r.status));
  const same = candidates.filter((r) => r.test_id === run.test_id);
  const other = candidates.filter((r) => r.test_id !== run.test_id);
  const [pick, setPick] = useState('');
  useEffect(() => {
    if (!pick && candidates.length) setPick((same[0] ?? candidates[0]).id);
  }, [candidates, same, pick]);

  const label = (r: Run) =>
    [
      `${r.test_name}${r.label ? ` · ${r.label}` : ''}`,
      fmtDateTime(r.started_at),
      t(`common:status.${r.status}`),
      ...(r.summary ? [`p95 ${fmtMs(r.summary.p95_ms)}`] : []),
    ].join(' · ');

  return (
    <Modal
      title={t('run.compareDialog.title')}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('common:actions.cancel')}
          </button>
          <button className="btn primary" disabled={!pick} onClick={() => nav(`/compare?runs=${pick},${run.id}`)}>
            {t('run.compareDialog.compare')}
          </button>
        </>
      }
    >
      {runs.loading ? (
        <Loading />
      ) : candidates.length === 0 ? (
        <div className="muted">{t('run.compareDialog.none')}</div>
      ) : (
        <div className="field">
          <label>{t('run.compareDialog.reference')}</label>
          <select className="input" value={pick} onChange={(e) => setPick(e.target.value)}>
            {same.length > 0 && (
              <optgroup label={t('run.compareDialog.sameTest', { name: run.test_name })}>
                {same.map((r) => (
                  <option key={r.id} value={r.id}>
                    {label(r)}
                  </option>
                ))}
              </optgroup>
            )}
            {other.length > 0 && (
              <optgroup label={t('run.compareDialog.otherTests')}>
                {other.map((r) => (
                  <option key={r.id} value={r.id}>
                    {label(r)}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          <div className="hint">{t('run.compareDialog.hint')}</div>
        </div>
      )}
    </Modal>
  );
}
