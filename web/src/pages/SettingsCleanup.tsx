import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { APIError, api, download, exportUrls, exportWithSecrets, importZip } from '../api/client';
import { isFinished, type CleanupRequest, type CleanupResult, type CleanupSummary, type ImportConflict, type ImportReport, type Run, type RunStatus, type Suite, type SuiteRun } from '../api/types';
import { EmptyState, ErrorAlert, Icon, Kpi, Loading, Modal, StatusBadge } from '../components/ui';
import {
  DELETABLE_STATUSES,
  KINDS,
  RUNS_LIMIT,
  baselineIds,
  cascadeNotes,
  confirmWord,
  countText,
  dbSizeLabel,
  describeCounts,
  describeDeleted,
  describeSkipped,
  domainChoices,
  emptyRunFilter,
  estimateLabel,
  expiredTokens,
  expiredTokensRequest,
  exportFilename,
  fileKey,
  filesRequest,
  filterCleanupRuns,
  isConfirmWord,
  isEmptyRunFilter,
  isRunSelectable,
  makeDomainResolver,
  needsConfirmWord,
  pageSelectState,
  pageSlice,
  previewGroups,
  problemRunsRequest,
  requestKind,
  resetRequest,
  retentionLabel,
  runFlags,
  runsRequest,
  schedulesRequest,
  selectAllBanner,
  selectedCount,
  suiteRunsRequest,
  suitesRequest,
  testRows,
  testsRequest,
  toggleId,
  togglePage,
  tokensRequest,
  totalDeleted,
  unusedFilesRequest,
  withDryRun,
  type RunFilterSel,
} from '../lib/cleanup';
import { dash, fmtBytes, fmtDateTime, fmtInt, fmtSeconds, timeAgo } from '../lib/format';
import { useAsync } from '../lib/hooks';
import {
  actionBadgeClass,
  actionLabel,
  appliedToast,
  canApply,
  hasWork,
  passphraseProblem,
  previewIsCurrent,
  previewKey,
  summaryText,
} from '../lib/importer';
import './cleanup.css';

type Section = 'overview' | 'runs' | 'tests' | 'suites' | 'schedules' | 'files' | 'reset';
const SECTIONS: Section[] = ['overview', 'runs', 'tests', 'suites', 'schedules', 'files', 'reset'];
const PAGE_SIZE = 50;

interface Toast {
  text: string;
  bad?: boolean;
}

// ---------- shared state: delete flow and export ----------

/** The dry run, the confirmation and the real deletion of one cleanup request. */
function useCleanupFlow(onDone: (res: CleanupResult) => void) {
  const [pending, setPending] = useState<{ req: CleanupRequest; preview: CleanupResult } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);

  const start = async (req: CleanupRequest) => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      setPending({ req, preview: await api.cleanup(withDryRun(req, true)) });
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  const confirm = async () => {
    if (!pending || busy) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await api.cleanup(withDryRun(pending.req, false));
      setPending(null);
      onDone(res);
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  const cancel = () => {
    setPending(null);
    setErr(null);
  };
  return { pending, busy, err, start, confirm, cancel };
}
type Flow = ReturnType<typeof useCleanupFlow>;

/**
 * Downloads the ZIP export of some tests (none = every test). With
 * `withSecrets` the auth profile passwords go in too, encrypted with the
 * passphrase (the options are shared by every export button on the page).
 */
function useExport(onDone: (name: string) => void) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [withSecrets, setWithSecrets] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [confirm, setConfirm] = useState('');
  const problem = withSecrets ? passphraseProblem(passphrase, confirm) : null;
  const run = async (ids: string[] = []) => {
    if (busy || problem) return;
    setBusy(true);
    setErr(null);
    const name = exportFilename();
    try {
      if (withSecrets) await exportWithSecrets(ids, passphrase, name);
      else await download(exportUrls.tests(ids), name);
      onDone(name);
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  return { busy, err, run, withSecrets, setWithSecrets, passphrase, setPassphrase, confirm, setConfirm, problem };
}
type Exporter = ReturnType<typeof useExport>;

interface Ctx {
  /** Bumped after every real cleanup: lists reload and selections clear. */
  tick: number;
  flow: Flow;
  exp: Exporter;
  summary: CleanupSummary;
  /** After a real import: reload the summary and show the toast. */
  onImported: (report: ImportReport) => void;
}

// ---------- page ----------

/** Settings > Data cleanup: see what the data takes up and delete what is no longer needed. */
export function SettingsCleanup() {
  const { t } = useTranslation(['settings', 'common']);
  const [section, setSection] = useState<Section>('overview');
  const [tick, setTick] = useState(0);
  const [toast, setToast] = useState<Toast | null>(null);
  const summary = useAsync(() => api.cleanupSummary(), [tick]);

  const flow = useCleanupFlow((res) => {
    setToast({ text: describeDeleted(res) });
    setTick((n) => n + 1);
  });
  const exp = useExport((name) => setToast({ text: t('cleanup.toast.exported', { name }) }));

  useEffect(() => {
    if (!toast) return;
    const h = window.setTimeout(() => setToast(null), 6000);
    return () => window.clearTimeout(h);
  }, [toast]);

  if (summary.loading && !summary.data) return <Loading />;
  if (summary.error && !summary.data) return <ErrorAlert error={summary.error} title={t('cleanup.loadFailed')} />;
  const s = summary.data;
  if (!s) return null;
  const ctx: Ctx = {
    tick,
    flow,
    exp,
    summary: s,
    onImported: (report) => {
      setToast({ text: appliedToast(report) });
      setTick((n) => n + 1);
    },
  };

  return (
    <div className="stack" style={{ gap: 14 }}>
      <div className="alert warn" role="note">
        <Icon name="alert" size={14} /> {t('cleanup.warning')}
      </div>
      <div className="segmented cleanup-nav" role="group" aria-label={t('cleanup.sectionsLabel')}>
        {SECTIONS.map((id) => (
          <button key={id} className={section === id ? 'on' : ''} aria-pressed={section === id} onClick={() => setSection(id)}>
            {t(`cleanup.sections.${id}`)}
          </button>
        ))}
      </div>
      {!flow.pending && <ErrorAlert error={flow.err} title={t('cleanup.checkFailed')} />}
      <ErrorAlert error={exp.err} title={t('cleanup.exportFailed')} />

      {section === 'overview' && <OverviewSection ctx={ctx} />}
      {section === 'runs' && <RunsSection ctx={ctx} />}
      {section === 'tests' && <TestsSection ctx={ctx} />}
      {section === 'suites' && <SuitesSection ctx={ctx} />}
      {section === 'schedules' && <SchedulesSection ctx={ctx} />}
      {section === 'files' && <FilesSection ctx={ctx} />}
      {section === 'reset' && <ResetSection ctx={ctx} />}

      {flow.pending && (
        <CleanupDialog
          req={flow.pending.req}
          preview={flow.pending.preview}
          busy={flow.busy}
          err={flow.err}
          onConfirm={flow.confirm}
          onCancel={flow.cancel}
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

// ---------- confirmation dialog ----------

function CleanupDialog({
  req,
  preview,
  busy,
  err,
  onConfirm,
  onCancel,
}: {
  req: CleanupRequest;
  preview: CleanupResult;
  busy: boolean;
  err: unknown;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation(['settings', 'common']);
  const [typed, setTyped] = useState('');
  const total = totalDeleted(preview);
  const needWord = total > 0 && needsConfirmWord(req, preview);
  const word = confirmWord();
  const ready = !needWord || isConfirmWord(typed);
  const kind = requestKind(req) ?? 'runs';
  const groups = previewGroups(preview);
  const skipped = describeSkipped(preview.skipped);
  const notes = cascadeNotes(req);
  const close = () => {
    if (!busy) onCancel();
  };

  return (
    <Modal
      title={t(`cleanup.dialog.title.${kind}`)}
      onClose={close}
      width={540}
      footer={
        <>
          <button className="btn" onClick={close} disabled={busy}>
            {t('common:actions.cancel')}
          </button>
          {total > 0 && (
            <button className="btn danger-solid" onClick={onConfirm} disabled={busy || !ready}>
              {busy
                ? t('common:actions.working')
                : req.reset
                  ? t('cleanup.dialog.confirmReset')
                  : t('cleanup.dialog.confirm', { count: total, n: fmtInt(total) })}
            </button>
          )}
        </>
      }
    >
      <div className="stack" style={{ gap: 12 }}>
        {total === 0 ? (
          <div className="text-2">{t('cleanup.dialog.nothing')}</div>
        ) : (
          <>
            <div className="text-2">{t('cleanup.dialog.lead')}</div>
            <ul className="cleanup-groups">
              {groups.map((g) => (
                <li key={g.kind}>
                  <strong>{countText(g.kind, g.count)}</strong>
                  {g.items.length > 0 && (
                    <ul className="cleanup-items">
                      {g.items.map((line, i) => (
                        <li key={i}>{line}</li>
                      ))}
                      {g.more > 0 && <li className="muted">{t('cleanup.dialog.more', { n: fmtInt(g.more) })}</li>}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
        {notes.map((n) => (
          <div key={n} className="hint" style={{ margin: 0 }}>
            {n}
          </div>
        ))}
        {skipped && <div className="alert info">{t('cleanup.dialog.kept', { what: skipped })}</div>}
        {total > 0 && (
          <div className="alert warn" role="note">
            {t('cleanup.dialog.irreversible')}
          </div>
        )}
        {needWord && (
          <div className="stack" style={{ gap: 6 }}>
            <label htmlFor="cleanup-confirm-word" className="text-2">
              <Trans t={t} i18nKey="cleanup.dialog.typeWord" values={{ word }} components={{ code: <code /> }} />
            </label>
            <input
              id="cleanup-confirm-word"
              className="input mono"
              value={typed}
              autoFocus
              autoComplete="off"
              spellCheck={false}
              placeholder={word}
              disabled={busy}
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && ready && !busy) onConfirm();
              }}
            />
          </div>
        )}
        <ErrorAlert error={err} title={t('cleanup.deleteFailed')} />
      </div>
    </Modal>
  );
}

// ---------- building blocks ----------

/** A table with a checkbox column. Rows that are not `selectable` get a disabled box (with `lockedTitle`). */
function SelectTable<T>({
  rows,
  rowId,
  cols,
  selected,
  onChange,
  selectable,
  lockedTitle,
}: {
  rows: T[];
  rowId: (row: T) => string;
  cols: { head: ReactNode; cell: (row: T) => ReactNode; num?: boolean }[];
  selected: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
  selectable?: (row: T) => boolean;
  lockedTitle?: (row: T) => string | undefined;
}) {
  const { t } = useTranslation(['settings', 'common']);
  const pageIds = rows.filter((r) => !selectable || selectable(r)).map(rowId);
  const state = pageSelectState(selected, pageIds);
  const head = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (head.current) head.current.indeterminate = state === 'some';
  }, [state]);
  return (
    <div className="table-wrap">
      <table className="t">
        <thead>
          <tr>
            <th className="check-col">
              <input
                ref={head}
                type="checkbox"
                checked={state === 'all'}
                disabled={pageIds.length === 0}
                aria-label={t('cleanup.selectPage')}
                onChange={() => onChange(togglePage(selected, pageIds))}
              />
            </th>
            {cols.map((c, i) => (
              <th key={i} className={c.num ? 'num' : undefined}>
                {c.head}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const id = rowId(r);
            const ok = !selectable || selectable(r);
            return (
              <tr key={id} className={selected.has(id) ? 'cleanup-selected' : undefined}>
                <td className="check-col">
                  <input
                    type="checkbox"
                    checked={selected.has(id)}
                    disabled={!ok}
                    title={ok ? undefined : lockedTitle?.(r)}
                    aria-label={t('cleanup.selectRow')}
                    onChange={() => onChange(toggleId(selected, id))}
                  />
                </td>
                {cols.map((c, i) => (
                  <td key={i} className={c.num ? 'num' : undefined}>
                    {c.cell(r)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Selected count plus the action buttons of a table. */
function Toolbar({ count, children }: { count: number; children: ReactNode }) {
  const { t } = useTranslation(['settings', 'common']);
  return (
    <div className="cleanup-toolbar">
      <span className="small-text text-2" role="status">
        {t('cleanup.selected', { n: fmtInt(count) })}
      </span>
      <span className="spacer" />
      {children}
    </div>
  );
}

function DeleteButton({ onClick, disabled, children }: { onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button className="btn danger" onClick={onClick} disabled={disabled}>
      <Icon name="trash" size={14} /> {children}
    </button>
  );
}

function SectionCard({ title, hint, children }: { title?: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="card settings-card">
      {title && (
        <div className="settings-card-head">
          <h2>{title}</h2>
        </div>
      )}
      {hint && (
        <p className="hint" style={{ marginTop: 0 }}>
          {hint}
        </p>
      )}
      {children}
    </div>
  );
}

/** Clears a selection after every real cleanup (the lists reload). */
function useClearOnTick(tick: number, clear: () => void) {
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    clear();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);
}

function ListState({ error, loading, hasData }: { error: unknown; loading: boolean; hasData: boolean }) {
  const { t } = useTranslation(['settings', 'common']);
  if (error && !hasData) return <ErrorAlert error={error} title={t('cleanup.listFailed')} />;
  if (loading && !hasData) return <Loading />;
  return null;
}

// ---------- export options and import ----------

/** "Include auth profile passwords" with the passphrase and its confirmation. */
function ExportOptions({ exp }: { exp: Exporter }) {
  const { t } = useTranslation(['settings', 'common']);
  const showErr = exp.confirm !== '' || exp.passphrase !== '';
  return (
    <div className="stack import-secrets" style={{ gap: 8 }}>
      <label className="checkbox">
        <input type="checkbox" checked={exp.withSecrets} onChange={(e) => exp.setWithSecrets(e.target.checked)} /> {t('cleanup.export.withSecrets')}
      </label>
      {exp.withSecrets && (
        <>
          <p className="hint" style={{ margin: 0 }}>
            {t('cleanup.export.withSecretsHint')}
          </p>
          <div className="cleanup-filters">
            <div className="field">
              <label htmlFor="export-pass">{t('cleanup.export.passphrase')}</label>
              <input
                id="export-pass"
                className={`input ${showErr && exp.problem === 'short' ? 'invalid' : ''}`}
                type="password"
                autoComplete="new-password"
                value={exp.passphrase}
                onChange={(e) => exp.setPassphrase(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="export-pass2">{t('cleanup.export.confirm')}</label>
              <input
                id="export-pass2"
                className={`input ${showErr && exp.problem === 'mismatch' ? 'invalid' : ''}`}
                type="password"
                autoComplete="new-password"
                value={exp.confirm}
                onChange={(e) => exp.setConfirm(e.target.value)}
              />
            </div>
          </div>
          {showErr && exp.problem && (
            <div className="field-err" role="alert">
              {exp.problem === 'short' ? t('cleanup.export.tooShort') : t('cleanup.export.mismatch')}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** Settings > Data cleanup > Overview: load an export ZIP (preview first, then apply). */
function ImportCard({ ctx }: { ctx: Ctx }) {
  const { t } = useTranslation(['settings', 'common']);
  const [file, setFile] = useState<File | null>(null);
  const [passphrase, setPassphrase] = useState('');
  const [onConflict, setOnConflict] = useState<ImportConflict>('skip');
  const [busy, setBusy] = useState<'preview' | 'apply' | null>(null);
  const [err, setErr] = useState<{ error: unknown; apply: boolean } | null>(null);
  const [preview, setPreview] = useState<{ report: ImportReport; key: string } | null>(null);
  const [result, setResult] = useState<ImportReport | null>(null);
  const choice = { file, passphrase, onConflict };
  const current = preview !== null && previewIsCurrent(preview.report, preview.key, choice);
  const ready = preview !== null && canApply(preview.report, preview.key, choice);

  const send = async (mode: 'preview' | 'apply') => {
    if (!file || busy) return;
    const key = previewKey(choice);
    setBusy(mode);
    setErr(null);
    try {
      const report = await importZip(file, { passphrase: passphrase || undefined, mode, onConflict });
      if (mode === 'preview') {
        setResult(null);
        setPreview({ report, key });
      } else {
        setPreview(null);
        setResult(report);
        ctx.onImported(report);
      }
    } catch (e) {
      if (mode === 'preview') setPreview(null);
      setErr({ error: e, apply: mode === 'apply' });
    } finally {
      setBusy(null);
    }
  };

  const shown = result ?? (current ? preview.report : null);
  return (
    <SectionCard title={t('cleanup.import.title')} hint={t('cleanup.import.hint')}>
      <div className="stack" style={{ gap: 12 }}>
        <div className="cleanup-filters">
          <div className="field">
            <label htmlFor="import-file">{t('cleanup.import.file')}</label>
            <input
              id="import-file"
              className="input"
              type="file"
              accept=".zip,application/zip"
              aria-label={t('cleanup.import.fileAria')}
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                setResult(null);
              }}
            />
          </div>
          <div className="field">
            <label htmlFor="import-pass">{t('cleanup.import.passphrase')}</label>
            <input
              id="import-pass"
              className="input"
              type="password"
              autoComplete="off"
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
            />
          </div>
        </div>
        <p className="hint" style={{ margin: 0 }}>
          {t('cleanup.import.passphraseHint')}
        </p>
        <div role="radiogroup" aria-label={t('cleanup.import.conflict')} className="row wrap" style={{ gap: 14 }}>
          <span className="small-text text-2">{t('cleanup.import.conflict')}</span>
          {(['skip', 'overwrite'] as const).map((v) => (
            <label key={v} className="checkbox">
              <input type="radio" name="import-conflict" checked={onConflict === v} onChange={() => setOnConflict(v)} />{' '}
              {t(v === 'skip' ? 'cleanup.import.conflictSkip' : 'cleanup.import.conflictOverwrite')}
            </label>
          ))}
        </div>
        <p className="hint" style={{ margin: 0 }}>
          {t('cleanup.import.notes')}
        </p>
        <div className="row wrap" style={{ gap: 8 }}>
          <button className="btn" onClick={() => void send('preview')} disabled={!file || busy !== null}>
            {busy === 'preview' ? t('cleanup.import.previewing') : t('cleanup.import.preview')}
          </button>
          <button className="btn primary" onClick={() => void send('apply')} disabled={!ready || busy !== null}>
            <Icon name="upload" size={14} /> {busy === 'apply' ? t('cleanup.import.applying') : t('cleanup.import.apply')}
          </button>
        </div>
        {!ready && !result && (
          <p className="hint" style={{ margin: 0 }}>
            {t('cleanup.import.needPreview')}
          </p>
        )}
        {err && <ErrorAlert error={err.error} title={t(err.apply ? 'cleanup.import.applyFailed' : 'cleanup.import.previewFailed')} />}
        {shown && <ImportReportView report={shown} />}
      </div>
    </SectionCard>
  );
}

function ImportReportView({ report }: { report: ImportReport }) {
  const { t } = useTranslation(['settings', 'common']);
  const tests = report.tests ?? [];
  const profiles = report.auth_profiles ?? [];
  const suites = report.suites ?? [];
  const schedules = report.schedules ?? [];
  const warnings = report.warnings ?? [];
  const env = report.environments;
  const err = (msg?: string) => (msg ? <span className="field-err">{msg}</span> : null);
  const action = (a: string) => <span className={actionBadgeClass(a)}>{actionLabel(a)}</span>;
  const notes = (items: string[] | undefined) =>
    (items ?? []).length > 0 ? (
      <ul className="cleanup-items">
        {(items ?? []).map((w, i) => (
          <li key={i}>{w}</li>
        ))}
      </ul>
    ) : null;
  const table = (key: string, title: string, head: ReactNode[], rows: ReactNode[][], nums: number[] = []) => (
    <div className="stack" style={{ gap: 6 }} key={key}>
      <h3 className="import-h">
        {title} <span className="text-2">({rows.length})</span>
      </h3>
      {rows.length === 0 ? (
        <p className="hint" style={{ margin: 0 }}>
          {t('cleanup.import.none')}
        </p>
      ) : (
        <div className="table-wrap import-table">
          <table className="t">
            <thead>
              <tr>
                {head.map((h, i) => (
                  <th key={i} className={nums.includes(i) ? 'num' : undefined}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  {r.map((c, j) => (
                    <td key={j} className={nums.includes(j) ? 'num' : j === 0 ? 'name-cell' : undefined}>
                      {c}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
  const exportedAt = report.exported_at ? fmtDateTime(report.exported_at) : dash;

  return (
    <div className="stack" style={{ gap: 12 }} aria-live="polite">
      <div className={`alert ${report.applied ? 'good' : 'info'}`} role="status">
        <div className="alert-title">{report.applied ? t('cleanup.import.resultTitle') : t('cleanup.import.previewTitle')}</div>
        <div>{summaryText(report)}</div>
        {(report.source_version || report.exported_at) && (
          <div className="small-text">{t('cleanup.import.source', { version: report.source_version || dash, date: exportedAt })}</div>
        )}
        {report.applied && (report.schedules ?? []).some((x) => x.action === 'create') && (
          <div className="small-text">{t('cleanup.import.resultNote')}</div>
        )}
        {!report.applied && !hasWork(report) && <div className="small-text">{t('cleanup.import.noWork')}</div>}
      </div>
      {warnings.length > 0 && (
        <div className="alert warn" role="note">
          <div className="alert-title">{t('cleanup.import.warnings')}</div>
          {notes(warnings)}
        </div>
      )}
      {table(
        'tests',
        t('cleanup.import.sections.tests'),
        [t('cleanup.import.colName'), t('cleanup.import.colAction'), t('cleanup.import.colFiles'), t('cleanup.import.colDetails')],
        tests.map((x) => [x.name, action(x.action), fmtInt(x.files), <>{err(x.error)}{notes(x.warnings)}</>]),
        [2],
      )}
      {table(
        'profiles',
        t('cleanup.import.sections.authProfiles'),
        [t('cleanup.import.colName'), t('cleanup.import.colAction'), t('cleanup.import.colPasswords'), t('cleanup.import.colDetails')],
        profiles.map((x) => [x.name, action(x.action), t(`cleanup.import.secrets.${x.secrets === 'included' ? 'included' : 'missing'}`), err(x.error)]),
      )}
      {table(
        'suites',
        t('cleanup.import.sections.suites'),
        [t('cleanup.import.colName'), t('cleanup.import.colAction'), t('cleanup.import.colDetails')],
        suites.map((x) => [
          x.name,
          action(x.action),
          <>
            {err(x.error)}
            {(x.missing_tests ?? []).length > 0 && (
              <span className="small-text text-2">{t('cleanup.import.missingTests', { names: (x.missing_tests ?? []).join(', ') })}</span>
            )}
          </>,
        ]),
      )}
      {table(
        'schedules',
        t('cleanup.import.sections.schedules'),
        [t('cleanup.import.colName'), t('cleanup.import.colTest'), t('cleanup.import.colAction'), t('cleanup.import.colDetails')],
        schedules.map((x) => [x.name, x.test, action(x.action), err(x.error)]),
      )}
      {env &&
        table(
          'environments',
          t('cleanup.import.sections.environments'),
          [t('cleanup.import.colAction'), t('cleanup.import.colDetails')],
          [
            [
              action(env.action),
              <>
                {err(env.error)}
                {env.reason && <span className="small-text text-2">{t('cleanup.import.envReason', { reason: env.reason })}</span>}
              </>,
            ],
          ],
        )}
    </div>
  );
}

// ---------- overview ----------

function OverviewSection({ ctx }: { ctx: Ctx }) {
  const { t } = useTranslation(['settings', 'common']);
  const { summary: s, flow, exp } = ctx;
  const busy = flow.busy || exp.busy;
  const top = s.top_tests ?? [];
  return (
    <>
      <div className="kpis">
        <Kpi label={t('cleanup.overview.kpi.database')} value={dbSizeLabel(s.db_bytes)} sub={t('cleanup.overview.kpi.store', { store: s.store })} />
        <Kpi
          label={t('cleanup.overview.kpi.runs')}
          value={fmtInt(s.runs)}
          sub={t('cleanup.overview.kpi.runsSub', {
            active: fmtInt(s.active_runs),
            pinned: fmtInt(s.pinned_runs),
            baselines: fmtInt(s.baseline_runs),
          })}
        />
        <Kpi label={t('cleanup.overview.kpi.tests')} value={fmtInt(s.tests)} />
        <Kpi
          label={t('cleanup.overview.kpi.suites')}
          value={fmtInt(s.suites)}
          sub={t('cleanup.overview.kpi.suiteRuns', { count: s.suite_runs, n: fmtInt(s.suite_runs) })}
        />
        <Kpi label={t('cleanup.overview.kpi.schedules')} value={fmtInt(s.schedules)} />
        <Kpi
          label={t('cleanup.overview.kpi.files')}
          value={fmtInt(s.files)}
          sub={t('cleanup.overview.kpi.filesSub', { size: fmtBytes(s.files_bytes), unused: fmtInt(s.unused_files) })}
        />
        <Kpi
          label={t('cleanup.overview.kpi.tokens')}
          value={fmtInt(s.tokens)}
          sub={t('cleanup.overview.kpi.tokensSub', { n: fmtInt(s.expired_tokens) })}
          tone={s.expired_tokens > 0 ? 'warn' : undefined}
        />
      </div>

      <SectionCard title={t('cleanup.overview.quickTitle')}>
        <div className="row wrap" style={{ gap: 8 }}>
          <DeleteButton onClick={() => void flow.start(problemRunsRequest())} disabled={busy || s.problem_runs === 0}>
            {t('cleanup.overview.problemRuns', { n: fmtInt(s.problem_runs) })}
          </DeleteButton>
          <DeleteButton onClick={() => void flow.start(unusedFilesRequest())} disabled={busy || s.unused_files === 0}>
            {t('cleanup.overview.unusedFiles', { n: fmtInt(s.unused_files) })}
          </DeleteButton>
          <DeleteButton onClick={() => void flow.start(expiredTokensRequest())} disabled={busy || s.expired_tokens === 0}>
            {t('cleanup.overview.expiredTokens', { n: fmtInt(s.expired_tokens) })}
          </DeleteButton>
          <button className="btn" onClick={() => void exp.run()} disabled={busy || s.tests === 0 || !!exp.problem}>
            <Icon name="download" size={14} /> {exp.busy ? t('common:actions.working') : t('cleanup.overview.exportAll')}
          </button>
        </div>
        <ExportOptions exp={exp} />
        <p className="hint" style={{ marginBottom: 0 }}>
          {t('cleanup.overview.problemHint')}
        </p>
        <p className="hint" style={{ marginBottom: 0 }}>
          <Trans
            t={t}
            i18nKey={s.retention_seconds > 0 ? 'cleanup.overview.autoOn' : 'cleanup.overview.autoOff'}
            values={{ value: retentionLabel(s.retention_seconds) }}
            components={{ a: <Link to="/settings?tab=general" /> }}
          />
        </p>
      </SectionCard>

      <ImportCard ctx={ctx} />

      <SectionCard title={t('cleanup.overview.topTitle')} hint={t('cleanup.overview.topHint')}>
        {top.length === 0 ? (
          <EmptyState title={t('cleanup.overview.topEmpty')} />
        ) : (
          <div className="table-wrap">
            <table className="t">
              <thead>
                <tr>
                  <th>{t('cleanup.overview.colTest')}</th>
                  <th className="num">{t('cleanup.overview.colRuns')}</th>
                  <th className="num">{t('cleanup.overview.colRunTime')}</th>
                  <th className="num" title={t('cleanup.overview.estimateTitle')}>
                    {t('cleanup.overview.colSize')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {top.map((x) => (
                  <tr key={x.test_id}>
                    <td className="name-cell">{x.name}</td>
                    <td className="num">{fmtInt(x.runs)}</td>
                    <td className="num">{fmtSeconds(x.run_seconds)}</td>
                    <td className="num" title={t('cleanup.overview.estimateTitle')}>
                      {estimateLabel(x.est_bytes)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>
    </>
  );
}

// ---------- runs ----------

function RunsSection({ ctx }: { ctx: Ctx }) {
  const { t } = useTranslation(['settings', 'common']);
  const { flow, tick } = ctx;
  const runs = useAsync(() => api.listRuns({ limit: RUNS_LIMIT }), [tick]);
  const tests = useAsync(() => api.listTests(), [tick]);
  const [filter, setFilter] = useState<RunFilterSel>(emptyRunFilter);
  const [includePinned, setIncludePinned] = useState(false);
  const [includeBaselines, setIncludeBaselines] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [allMatching, setAllMatching] = useState(false);
  const [page, setPage] = useState(0);
  const domainOfRun = useMemo(() => makeDomainResolver(), []);

  const clear = () => {
    setSel(new Set());
    setAllMatching(false);
  };
  useClearOnTick(tick, clear);
  const edit = (patch: Partial<RunFilterSel>) => {
    setFilter((f) => ({ ...f, ...patch }));
    setPage(0);
    clear();
  };

  const all = useMemo(() => runs.data ?? [], [runs.data]);
  const baselines = useMemo(() => baselineIds(tests.data ?? []), [tests.data]);
  const opts = { includePinned, includeBaselines };
  const filtered = useMemo(() => filterCleanupRuns(all, filter, domainOfRun), [all, filter, domainOfRun]);
  const selectable = (r: Run) => isRunSelectable(r, baselines, opts);
  const matching = filtered.filter(selectable);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const cur = Math.min(page, pages - 1);
  const rows = pageSlice(filtered, cur, PAGE_SIZE);
  const pageIds = rows.filter(selectable).map((r) => r.id);
  const banner = selectAllBanner(sel, pageIds, matching.length, allMatching);
  const count = selectedCount(sel, allMatching, matching.length);
  const domains = useMemo(() => domainChoices(all, domainOfRun), [all, domainOfRun]);

  const lockedTitle = (r: Run) => {
    const f = runFlags(r, baselines);
    if (f.active) return t('cleanup.runs.lockedActive');
    if (f.pinned && !includePinned) return t('cleanup.runs.lockedPinned');
    return t('cleanup.runs.lockedBaseline');
  };
  const del = () =>
    void flow.start(runsRequest({ ids: [...sel], allMatching, filter, includePinned, includeBaselines }));

  return (
    <SectionCard hint={t('cleanup.runs.hint')}>
      <ListState error={runs.error ?? tests.error} loading={runs.loading || tests.loading} hasData={!!runs.data && !!tests.data} />
      {runs.data && tests.data && (
        <div className="stack" style={{ gap: 12 }}>
          <div className="cleanup-filters">
            <label className="field">
              <span>{t('cleanup.runs.filterTest')}</span>
              <select className="input" value={filter.testId} onChange={(e) => edit({ testId: e.target.value })}>
                <option value="">{t('cleanup.runs.allTests')}</option>
                {[...tests.data]
                  .sort((a, b) => a.name.localeCompare(b.name))
                  .map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
              </select>
            </label>
            <label className="field">
              <span>{t('cleanup.runs.filterStatus')}</span>
              <select className="input" value={filter.status} onChange={(e) => edit({ status: e.target.value as '' | RunStatus })}>
                <option value="">{t('cleanup.runs.allStatuses')}</option>
                {DELETABLE_STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {t(`common:status.${st}`)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{t('cleanup.runs.filterDomain')}</span>
              <select className="input" value={filter.domain} onChange={(e) => edit({ domain: e.target.value })}>
                <option value="">{t('cleanup.runs.allDomains')}</option>
                {domains.map((d) => (
                  <option key={d.domain} value={d.domain}>
                    {d.domain} ({fmtInt(d.runs)})
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{t('cleanup.runs.filterFrom')}</span>
              <input className="input" type="date" value={filter.from} max={filter.to || undefined} onChange={(e) => edit({ from: e.target.value })} />
            </label>
            <label className="field">
              <span>{t('cleanup.runs.filterTo')}</span>
              <input className="input" type="date" value={filter.to} min={filter.from || undefined} onChange={(e) => edit({ to: e.target.value })} />
            </label>
          </div>
          <div className="row wrap" style={{ gap: 16 }}>
            <label className="checkbox">
              <input type="checkbox" checked={filter.problem} onChange={(e) => edit({ problem: e.target.checked })} />{' '}
              {t('cleanup.runs.problemOnly')}
            </label>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={includePinned}
                onChange={(e) => {
                  setIncludePinned(e.target.checked);
                  clear();
                }}
              />{' '}
              {t('cleanup.runs.includePinned')}
            </label>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={includeBaselines}
                onChange={(e) => {
                  setIncludeBaselines(e.target.checked);
                  clear();
                }}
              />{' '}
              {t('cleanup.runs.includeBaselines')}
            </label>
            {!isEmptyRunFilter(filter) && (
              <button className="linklike" onClick={() => edit(emptyRunFilter)}>
                {t('cleanup.runs.clearFilters')}
              </button>
            )}
          </div>
          {all.length >= RUNS_LIMIT && <p className="hint" style={{ margin: 0 }}>{t('cleanup.runs.capped', { n: fmtInt(RUNS_LIMIT) })}</p>}

          <Toolbar count={count}>
            <DeleteButton onClick={del} disabled={flow.busy || count === 0}>
              {t('cleanup.deleteSelected')}
            </DeleteButton>
          </Toolbar>
          {banner === 'offer' && (
            <div className="alert info cleanup-banner">
              <span>{t('cleanup.runs.pageSelected')}</span>
              <button className="linklike" onClick={() => setAllMatching(true)}>
                {t('cleanup.runs.selectAllMatching', { n: fmtInt(matching.length) })}
              </button>
            </div>
          )}
          {banner === 'active' && (
            <div className="alert info cleanup-banner">
              <span>{t('cleanup.runs.allSelected', { n: fmtInt(matching.length) })}</span>
              <button className="linklike" onClick={clear}>
                {t('cleanup.runs.clearSelection')}
              </button>
            </div>
          )}

          {filtered.length === 0 ? (
            <EmptyState title={all.length === 0 ? t('cleanup.runs.empty') : t('cleanup.runs.noMatch')} />
          ) : (
            <SelectTable
              rows={rows}
              rowId={(r) => r.id}
              selected={allMatching ? new Set(matching.map((r) => r.id)) : sel}
              onChange={(next) => {
                setAllMatching(false);
                setSel(next);
              }}
              selectable={selectable}
              lockedTitle={lockedTitle}
              cols={[
                {
                  head: t('cleanup.runs.colDate'),
                  cell: (r) => (
                    <Link to={`/runs/${encodeURIComponent(r.id)}`} title={fmtDateTime(r.started_at)}>
                      {fmtDateTime(r.started_at)}
                    </Link>
                  ),
                },
                { head: t('cleanup.runs.colTest'), cell: (r) => <span className="name-cell">{r.test_name}</span> },
                { head: t('cleanup.runs.colDomain'), cell: (r) => domainOfRun(r) || dash },
                { head: t('cleanup.runs.colStatus'), cell: (r) => <StatusBadge status={r.status} /> },
                { head: t('cleanup.runs.colRequests'), num: true, cell: (r) => (r.summary ? fmtInt(r.summary.requests) : dash) },
                {
                  head: '',
                  cell: (r) => {
                    const f = runFlags(r, baselines);
                    return (
                      <span className="row" style={{ gap: 4 }}>
                        {f.pinned && (
                          <span className="badge plain info">
                            <Icon name="pin" size={11} /> {t('cleanup.runs.pinned')}
                          </span>
                        )}
                        {f.baseline && (
                          <span className="badge plain info">
                            <Icon name="flag" size={11} /> {t('cleanup.runs.baseline')}
                          </span>
                        )}
                      </span>
                    );
                  },
                },
              ]}
            />
          )}
          {pages > 1 && (
            <div className="row" style={{ justifyContent: 'center', gap: 10 }}>
              <button className="btn sm" onClick={() => setPage(cur - 1)} disabled={cur === 0}>
                {t('common:actions.previous')}
              </button>
              <span className="small-text text-2">{t('cleanup.runs.page', { page: fmtInt(cur + 1), pages: fmtInt(pages) })}</span>
              <button className="btn sm" onClick={() => setPage(cur + 1)} disabled={cur >= pages - 1}>
                {t('common:actions.next')}
              </button>
            </div>
          )}
        </div>
      )}
    </SectionCard>
  );
}

// ---------- tests ----------

function TestsSection({ ctx }: { ctx: Ctx }) {
  const { t } = useTranslation(['settings', 'common']);
  const { flow, exp, tick } = ctx;
  const tests = useAsync(() => api.listTests(), [tick]);
  const runs = useAsync(() => api.listRuns({ limit: RUNS_LIMIT }), [tick]);
  const schedules = useAsync(() => api.listSchedules(), [tick]);
  const [sel, setSel] = useState<Set<string>>(new Set());
  useClearOnTick(tick, () => setSel(new Set()));
  const ready = !!tests.data && !!runs.data && !!schedules.data;
  const rows = useMemo(() => testRows(tests.data ?? [], runs.data ?? [], schedules.data ?? []), [tests.data, runs.data, schedules.data]);
  const busy = flow.busy || exp.busy;

  return (
    <SectionCard hint={t('cleanup.tests.hint')}>
      <ListState
        error={tests.error ?? runs.error ?? schedules.error}
        loading={tests.loading || runs.loading || schedules.loading}
        hasData={ready}
      />
      {ready &&
        (rows.length === 0 ? (
          <EmptyState title={t('cleanup.tests.empty')} />
        ) : (
          <div className="stack" style={{ gap: 12 }}>
            <Toolbar count={sel.size}>
              <button className="btn" onClick={() => void exp.run([...sel])} disabled={busy || sel.size === 0 || !!exp.problem}>
                <Icon name="download" size={14} /> {t('cleanup.tests.exportSelected')}
              </button>
              <DeleteButton onClick={() => void flow.start(testsRequest([...sel]))} disabled={busy || sel.size === 0}>
                {t('cleanup.deleteSelected')}
              </DeleteButton>
            </Toolbar>
            <ExportOptions exp={exp} />
            <SelectTable
              rows={rows}
              rowId={(r) => r.id}
              selected={sel}
              onChange={setSel}
              cols={[
                {
                  head: t('cleanup.tests.colName'),
                  cell: (r) => (
                    <span className="name-cell">
                      {r.name}{' '}
                      {r.hasBaseline && (
                        <span className="badge plain info" title={t('cleanup.tests.hasBaseline')}>
                          <Icon name="flag" size={11} /> {t('cleanup.runs.baseline')}
                        </span>
                      )}
                    </span>
                  ),
                },
                { head: t('cleanup.tests.colRuns'), num: true, cell: (r) => `${r.runsCapped ? '≥' : ''}${fmtInt(r.runs)}` },
                {
                  head: t('cleanup.tests.colLastRun'),
                  cell: (r) => <span title={r.lastRunAt ? fmtDateTime(r.lastRunAt) : undefined}>{timeAgo(r.lastRunAt)}</span>,
                },
                { head: t('cleanup.tests.colFiles'), num: true, cell: (r) => fmtInt(r.files) },
                { head: t('cleanup.tests.colSchedules'), num: true, cell: (r) => fmtInt(r.schedules) },
              ]}
            />
          </div>
        ))}
    </SectionCard>
  );
}

// ---------- test suites and their run history ----------

function SuitesSection({ ctx }: { ctx: Ctx }) {
  const { t } = useTranslation(['settings', 'common']);
  const { flow, tick, summary: s } = ctx;
  const suites = useAsync(() => api.listSuites(), [tick]);
  const [sel, setSel] = useState<Set<string>>(new Set());
  useClearOnTick(tick, () => setSel(new Set()));
  const list = suites.data ?? [];
  return (
    <>
      <SectionCard title={t('cleanup.sections.suites')} hint={t('cleanup.suites.hint')}>
        <ListState error={suites.error} loading={suites.loading} hasData={!!suites.data} />
        {suites.data &&
          (list.length === 0 ? (
            <EmptyState title={t('cleanup.suites.empty')} />
          ) : (
            <div className="stack" style={{ gap: 12 }}>
              <Toolbar count={sel.size}>
                <DeleteButton onClick={() => void flow.start(suitesRequest([...sel]))} disabled={flow.busy || sel.size === 0}>
                  {t('cleanup.deleteSelected')}
                </DeleteButton>
              </Toolbar>
              <SelectTable
                rows={list}
                rowId={(r) => r.id}
                selected={sel}
                onChange={setSel}
                cols={[
                  { head: t('cleanup.suites.colName'), cell: (r) => <span className="name-cell">{r.name}</span> },
                  { head: t('cleanup.suites.colMode'), cell: (r) => r.mode },
                  { head: t('cleanup.suites.colTests'), num: true, cell: (r) => fmtInt(r.items.length) },
                  { head: t('cleanup.suites.colLastRun'), cell: (r) => (r.last_run ? <StatusBadge status={r.last_run.status} /> : dash) },
                ]}
              />
            </div>
          ))}
      </SectionCard>
      <SuiteRunsCard ctx={ctx} suites={suites.data ?? []} suitesReady={!!suites.data} activeTotal={s.active_suite_runs} total={s.suite_runs} />
    </>
  );
}

function SuiteRunsCard({
  ctx,
  suites,
  suitesReady,
  total,
  activeTotal,
}: {
  ctx: Ctx;
  suites: Suite[];
  suitesReady: boolean;
  total: number;
  activeTotal: number;
}) {
  const { t } = useTranslation(['settings', 'common']);
  const { flow, tick } = ctx;
  const [suiteId, setSuiteId] = useState('');
  const [sel, setSel] = useState<Set<string>>(new Set());
  useClearOnTick(tick, () => setSel(new Set()));
  const ids = suites.map((x) => x.id).join(',');
  const runs = useAsync<SuiteRun[] | undefined>(
    async () => {
      if (!suitesReady) return undefined;
      const per = await Promise.all(suites.map((x) => api.listSuiteRuns(x.id, 100)));
      return per.flat().sort((a, b) => b.started_at.localeCompare(a.started_at));
    },
    [tick, suitesReady, ids],
  );
  const all = runs.data ?? [];
  const rows = suiteId ? all.filter((r) => r.suite_id === suiteId) : all;
  const suiteName = suites.find((x) => x.id === suiteId)?.name ?? '';
  const finishedHere = rows.filter((r) => isFinished(r.status)).length;

  return (
    <SectionCard
      title={t('cleanup.suites.historyTitle')}
      hint={t('cleanup.suites.historyHint', { runs: fmtInt(total), active: fmtInt(activeTotal) })}
    >
      <ListState error={runs.error} loading={runs.loading || !suitesReady} hasData={!!runs.data} />
      {runs.data && (
        <div className="stack" style={{ gap: 12 }}>
          <div className="cleanup-filters">
            <label className="field">
              <span>{t('cleanup.suites.filterSuite')}</span>
              <select
                className="input"
                value={suiteId}
                onChange={(e) => {
                  setSuiteId(e.target.value);
                  setSel(new Set());
                }}
              >
                <option value="">{t('cleanup.suites.allSuites')}</option>
                {suites.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <Toolbar count={sel.size}>
            <DeleteButton onClick={() => void flow.start(suiteRunsRequest({ ids: [...sel] }))} disabled={flow.busy || sel.size === 0}>
              {t('cleanup.deleteSelected')}
            </DeleteButton>
            <DeleteButton
              onClick={() => void flow.start(suiteRunsRequest({ suiteId: suiteId || undefined }))}
              disabled={flow.busy || finishedHere === 0}
            >
              {suiteId ? t('cleanup.suites.deleteFinishedOne', { name: suiteName }) : t('cleanup.suites.deleteFinishedAll')}
            </DeleteButton>
          </Toolbar>
          {rows.length === 0 ? (
            <EmptyState title={t('cleanup.suites.historyEmpty')} />
          ) : (
            <SelectTable
              rows={rows}
              rowId={(r) => r.id}
              selected={sel}
              onChange={setSel}
              selectable={(r) => isFinished(r.status)}
              lockedTitle={() => t('cleanup.suites.lockedActive')}
              cols={[
                {
                  head: t('cleanup.suites.colStarted'),
                  cell: (r) => (
                    <Link to={`/suite-runs/${encodeURIComponent(r.id)}`} title={fmtDateTime(r.started_at)}>
                      {fmtDateTime(r.started_at)}
                    </Link>
                  ),
                },
                { head: t('cleanup.suites.colSuite'), cell: (r) => <span className="name-cell">{r.suite_name}</span> },
                { head: t('cleanup.suites.colStatus'), cell: (r) => <StatusBadge status={r.status} /> },
                { head: t('cleanup.suites.colTests'), num: true, cell: (r) => fmtInt(r.items.length) },
              ]}
            />
          )}
        </div>
      )}
    </SectionCard>
  );
}

// ---------- schedules ----------

function SchedulesSection({ ctx }: { ctx: Ctx }) {
  const { t } = useTranslation(['settings', 'common']);
  const { flow, tick } = ctx;
  const schedules = useAsync(() => api.listSchedules(), [tick]);
  const [sel, setSel] = useState<Set<string>>(new Set());
  useClearOnTick(tick, () => setSel(new Set()));
  const list = schedules.data ?? [];
  return (
    <SectionCard hint={t('cleanup.schedules.hint')}>
      <ListState error={schedules.error} loading={schedules.loading} hasData={!!schedules.data} />
      {schedules.data &&
        (list.length === 0 ? (
          <EmptyState title={t('cleanup.schedules.empty')} />
        ) : (
          <div className="stack" style={{ gap: 12 }}>
            <Toolbar count={sel.size}>
              <DeleteButton onClick={() => void flow.start(schedulesRequest([...sel]))} disabled={flow.busy || sel.size === 0}>
                {t('cleanup.deleteSelected')}
              </DeleteButton>
            </Toolbar>
            <SelectTable
              rows={list}
              rowId={(r) => r.id}
              selected={sel}
              onChange={setSel}
              cols={[
                { head: t('cleanup.schedules.colName'), cell: (r) => <span className="name-cell">{r.name}</span> },
                { head: t('cleanup.schedules.colTarget'), cell: (r) => r.test_name || r.suite_name || dash },
                { head: t('cleanup.schedules.colNext'), cell: (r) => (r.enabled ? fmtDateTime(r.next_run_at) : dash) },
                {
                  head: t('cleanup.schedules.colEnabled'),
                  cell: (r) => (
                    <span className={`badge plain ${r.enabled ? 'good' : ''}`}>
                      {r.enabled ? t('cleanup.schedules.enabled') : t('cleanup.schedules.paused')}
                    </span>
                  ),
                },
              ]}
            />
          </div>
        ))}
    </SectionCard>
  );
}

// ---------- files and tokens ----------

function FilesSection({ ctx }: { ctx: Ctx }) {
  return (
    <>
      <UnusedFilesCard ctx={ctx} />
      <ExpiredTokensCard ctx={ctx} />
    </>
  );
}

function UnusedFilesCard({ ctx }: { ctx: Ctx }) {
  const { t } = useTranslation(['settings', 'common']);
  const { flow, tick, summary: s } = ctx;
  // The list comes from a dry run with files.unused (the summary only has the counts).
  const found = useAsync<CleanupResult | null>(
    () => (s.unused_files > 0 ? api.cleanup(withDryRun(unusedFilesRequest(), true)) : Promise.resolve(null)),
    [tick, s.unused_files],
  );
  const [sel, setSel] = useState<Set<string>>(new Set());
  useClearOnTick(tick, () => setSel(new Set()));
  const list = found.data?.files ?? [];
  const rows = list.map((f) => ({ ...f, key: fileKey(f) }));
  const items = () => rows.filter((r) => sel.has(r.key)).map((r) => ({ test_id: r.test_id, name: r.name }));

  return (
    <SectionCard
      title={t('cleanup.files.title')}
      hint={t('cleanup.files.hint', { n: fmtInt(s.unused_files), size: fmtBytes(s.unused_files_bytes) })}
    >
      <ListState error={found.error} loading={found.loading} hasData={found.data !== undefined} />
      {found.data !== undefined &&
        (s.unused_files === 0 || rows.length === 0 ? (
          <EmptyState title={t('cleanup.files.none')} />
        ) : (
          <div className="stack" style={{ gap: 12 }}>
            <Toolbar count={sel.size}>
              <DeleteButton onClick={() => void flow.start(filesRequest(items()))} disabled={flow.busy || sel.size === 0}>
                {t('cleanup.deleteSelected')}
              </DeleteButton>
              <DeleteButton onClick={() => void flow.start(unusedFilesRequest())} disabled={flow.busy}>
                {t('cleanup.files.deleteAll', { n: fmtInt(s.unused_files) })}
              </DeleteButton>
            </Toolbar>
            <SelectTable
              rows={rows}
              rowId={(r) => r.key}
              selected={sel}
              onChange={setSel}
              cols={[
                { head: t('cleanup.files.colTest'), cell: (r) => <span className="name-cell">{r.test_name}</span> },
                { head: t('cleanup.files.colFile'), cell: (r) => <code>{r.name}</code> },
              ]}
            />
            {rows.length < s.unused_files && (
              <p className="hint" style={{ margin: 0 }}>
                {t('cleanup.files.truncated', { n: fmtInt(rows.length), total: fmtInt(s.unused_files) })}
              </p>
            )}
          </div>
        ))}
    </SectionCard>
  );
}

function ExpiredTokensCard({ ctx }: { ctx: Ctx }) {
  const { t } = useTranslation(['settings', 'common']);
  const { flow, tick, summary: s } = ctx;
  const tokens = useAsync(() => api.listTokens(), [tick]);
  const [sel, setSel] = useState<Set<string>>(new Set());
  useClearOnTick(tick, () => setSel(new Set()));
  // 409: API tokens are off on this server, so there is nothing to list.
  const off = tokens.error instanceof APIError && tokens.error.status === 409;
  const rows = useMemo(() => expiredTokens(tokens.data ?? []), [tokens.data]);

  return (
    <SectionCard title={t('cleanup.tokens.title')} hint={t('cleanup.tokens.hint')}>
      <ListState error={off ? null : tokens.error} loading={tokens.loading} hasData={!!tokens.data || off} />
      {(tokens.data || off) &&
        (rows.length === 0 ? (
          <EmptyState title={t('cleanup.tokens.none')} />
        ) : (
          <div className="stack" style={{ gap: 12 }}>
            <Toolbar count={sel.size}>
              <DeleteButton onClick={() => void flow.start(tokensRequest([...sel]))} disabled={flow.busy || sel.size === 0}>
                {t('cleanup.deleteSelected')}
              </DeleteButton>
              <DeleteButton onClick={() => void flow.start(expiredTokensRequest())} disabled={flow.busy}>
                {t('cleanup.tokens.deleteAll', { n: fmtInt(s.expired_tokens) })}
              </DeleteButton>
            </Toolbar>
            <SelectTable
              rows={rows}
              rowId={(r) => r.id}
              selected={sel}
              onChange={setSel}
              cols={[
                { head: t('cleanup.tokens.colName'), cell: (r) => <span className="name-cell">{r.name}</span> },
                { head: t('cleanup.tokens.colScope'), cell: (r) => r.scope },
                { head: t('cleanup.tokens.colOwner'), cell: (r) => r.owner_email ?? t('cleanup.tokens.master') },
                { head: t('cleanup.tokens.colExpired'), cell: (r) => <span title={fmtDateTime(r.expires_at)}>{timeAgo(r.expires_at)}</span> },
              ]}
            />
          </div>
        ))}
    </SectionCard>
  );
}

// ---------- full reset ----------

function ResetSection({ ctx }: { ctx: Ctx }) {
  const { t } = useTranslation(['settings', 'common']);
  const { flow, summary: s } = ctx;
  const now = describeCounts({
    runs: s.runs,
    tests: s.tests,
    suites: s.suites,
    suite_runs: s.suite_runs,
    schedules: s.schedules,
    files: s.files,
  });
  return (
    <SectionCard title={t('cleanup.reset.title')}>
      <div className="stack" style={{ gap: 12 }}>
        <p style={{ margin: 0 }}>{t('cleanup.reset.intro')}</p>
        <div className="grid-2">
          <div>
            <strong>{t('cleanup.reset.deletedTitle')}</strong>
            <ul className="cleanup-items">
              {KINDS.filter((k) => k !== 'tokens').map((k) => (
                <li key={k}>{t(`cleanup.reset.deleted.${k}`)}</li>
              ))}
            </ul>
          </div>
          <div>
            <strong>{t('cleanup.reset.staysTitle')}</strong>
            <ul className="cleanup-items">
              {(['users', 'tokens', 'settings', 'channels', 'audit'] as const).map((k) => (
                <li key={k}>{t(`cleanup.reset.stays.${k}`)}</li>
              ))}
            </ul>
          </div>
        </div>
        <p className="hint" style={{ margin: 0 }}>
          {t('cleanup.reset.current', { what: now })}
        </p>
        {!s.reset_allowed && (
          <div className="alert warn" role="status">
            <Trans t={t} i18nKey="cleanup.reset.disabled" components={{ code: <code /> }} />
          </div>
        )}
        <div>
          <button className="btn danger-solid" onClick={() => void flow.start(resetRequest())} disabled={!s.reset_allowed || flow.busy}>
            <Icon name="trash" size={14} /> {t('cleanup.reset.button')}
          </button>
        </div>
      </div>
    </SectionCard>
  );
}
