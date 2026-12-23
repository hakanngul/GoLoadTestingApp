import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../api/client';
import type { FileInfo, Test, TryFix, TryResult, ValidateResult } from '../api/types';
import { ProfileChart } from '../components/charts';
import { QuickFormView } from '../components/QuickFormView';
import { RunStartDialog } from '../components/RunStartDialog';
import { ScheduleDialog } from '../components/ScheduleDialog';
import { ScenarioFormView } from '../components/ScenarioFormView';
import { TryPanel } from '../components/TryPanel';
import { ErrorAlert, Icon, Loading } from '../components/ui';
import { YamlEditor } from '../components/YamlEditor';
import { trServer } from '../i18n/server.ts';
import { fmtBytes, fmtSeconds } from '../lib/format';
import { useAsync, useDebounced } from '../lib/hooks';
import { defaultQuick, formToQuick, quickToForm, type QuickForm } from '../lib/quick';
import { applyFix } from '../lib/trial';
import {
  defaultForm,
  formToYaml,
  stagesToProfile,
  unitFor,
  yamlToForm,
  type ScenarioForm,
} from '../lib/scenario';

type Tab = 'form' | 'yaml';
type Mode = 'quick' | 'advanced';

const modeKey = (id: string) => `goload.editorMode.${id}`;
function loadMode(id: string): Mode | null {
  try {
    const v = localStorage.getItem(modeKey(id));
    return v === 'quick' || v === 'advanced' ? v : null;
  } catch {
    return null;
  }
}
function storeMode(id: string, m: Mode) {
  try {
    localStorage.setItem(modeKey(id), m);
  } catch {
    /* storage unavailable: the mode is just not remembered */
  }
}

/** Extracts "line N" references from validation / parse errors. */
function errorLines(msgs: string[]): number[] {
  const out: number[] = [];
  for (const m of msgs) {
    const re = /line (\d+)/g;
    let x: RegExpExecArray | null;
    while ((x = re.exec(m)) !== null) out.push(Number(x[1]));
  }
  return out;
}

export function TestEditorPage() {
  const { t } = useTranslation(['tests', 'common']);
  const { id } = useParams<{ id: string }>();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const isNew = !id;
  const newMode: Mode = params.get('mode') === 'advanced' ? 'advanced' : 'quick';

  const [test, setTest] = useState<Test | null>(null);
  const [loadErr, setLoadErr] = useState<unknown>(null);
  const [yaml, setYaml] = useState('');
  const [savedYaml, setSavedYaml] = useState<string | null>(null);
  const [form, setForm] = useState<ScenarioForm | null>(null);
  const [parseErr, setParseErr] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('form');
  const [saving, setSaving] = useState(false);
  const [saveErr, setSaveErr] = useState<unknown>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [validation, setValidation] = useState<ValidateResult | null>(null);
  const [validating, setValidating] = useState(false);
  const [validateErr, setValidateErr] = useState<unknown>(null);
  const [runOpen, setRunOpen] = useState(false);
  const [schedOpen, setSchedOpen] = useState(false);
  const [mode, setModeState] = useState<Mode>('advanced');
  /** Quick-mode state; null while in advanced mode or when the YAML stopped being representable. */
  const [quick, setQuick] = useState<QuickForm | null>(null);
  const [filesFlash, setFilesFlash] = useState(false);
  // ----- test request -----
  const [tryOpen, setTryOpen] = useState(false);
  const [tryBusy, setTryBusy] = useState(false);
  const [tryRes, setTryRes] = useState<TryResult | null>(null);
  const [tryErr, setTryErr] = useState<unknown>(null);
  const [tryYaml, setTryYaml] = useState<string | null>(null);
  // The environment of the test request: the default one until another is picked.
  const envCfg = useAsync(() => api.getEnvironments(), []);
  const [tryEnvPick, setTryEnvPick] = useState('');
  const tryEnv = tryEnvPick || envCfg.data?.default || '';

  // ----- load -----
  useEffect(() => {
    setLoadErr(null);
    setSaveErr(null);
    if (isNew) {
      const q = newMode === 'quick' ? defaultQuick() : null;
      const f = q ? quickToForm(q) : defaultForm();
      const y = formToYaml(f);
      setTest(null);
      setForm(f);
      setYaml(y);
      setSavedYaml(null);
      setParseErr(null);
      setModeState(newMode);
      setQuick(q);
      setTab('form');
      return;
    }
    let alive = true;
    api
      .getTest(id)
      .then((loaded) => {
        if (!alive) return;
        setTest(loaded);
        setYaml(loaded.yaml);
        setSavedYaml(loaded.yaml);
        const p = yamlToForm(loaded.yaml);
        setForm(p.form);
        setParseErr(p.error);
        // Quick when representable, unless the user last chose Advanced for this test.
        const q = p.form ? formToQuick(p.form).quick : null;
        const m: Mode = q && loadMode(id) !== 'advanced' ? 'quick' : 'advanced';
        setModeState(m);
        setQuick(m === 'quick' ? q : null);
      })
      .catch((e) => alive && setLoadErr(e));
    return () => {
      alive = false;
    };
  }, [id, isNew, newMode]);

  // ----- toast -----
  useEffect(() => {
    if (!toast) return;
    const h = window.setTimeout(() => setToast(null), 2500);
    return () => window.clearTimeout(h);
  }, [toast]);

  // ----- sync -----
  const onYamlChange = (text: string) => {
    setYaml(text);
    const p = yamlToForm(text);
    setParseErr(p.error);
    if (p.form) {
      setForm(p.form);
      if (mode === 'quick') setQuick(formToQuick(p.form).quick);
    }
  };

  const formRef = useRef(form);
  formRef.current = form;
  const mutate = useCallback((fn: (f: ScenarioForm) => void) => {
    const cur = formRef.current;
    if (!cur) return;
    const next = structuredClone(cur);
    fn(next);
    setForm(next);
    setYaml(formToYaml(next));
    setParseErr(null);
  }, []);

  const quickRef = useRef(quick);
  quickRef.current = quick;
  const mutateQuick = useCallback((fn: (q: QuickForm) => void) => {
    const cur = quickRef.current;
    if (!cur) return;
    const next = structuredClone(cur);
    fn(next);
    const f = quickToForm(next, formRef.current);
    setQuick(next);
    setForm(f);
    setYaml(formToYaml(f));
    setParseErr(null);
  }, []);

  /** Why the current scenario cannot be shown in Quick mode ([] when it can). */
  const quickReasons = useMemo(() => {
    if (parseErr || !form) return [t('editor.yamlCannotParse')];
    return formToQuick(form).reasons;
  }, [form, parseErr, t]);

  const switchMode = (m: Mode) => {
    if (m === mode) return;
    if (m === 'quick') {
      const q = form && !parseErr ? formToQuick(form).quick : null;
      if (!q) return;
      setQuick(q);
    } else setQuick(null);
    setModeState(m);
    if (id) storeMode(id, m);
  };

  const showFiles = () => {
    const el = document.getElementById('data-files');
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setFilesFlash(true);
    window.setTimeout(() => setFilesFlash(false), 1600);
  };

  // ----- live validation (debounced 400ms) -----
  const debouncedYaml = useDebounced(yaml, 400);
  useEffect(() => {
    if (!debouncedYaml.trim()) return;
    let alive = true;
    setValidating(true);
    api
      .validate(debouncedYaml, isNew ? undefined : id)
      .then((r) => {
        if (!alive) return;
        setValidation(r);
        setValidateErr(null);
      })
      .catch((e) => alive && setValidateErr(e))
      .finally(() => alive && setValidating(false));
    return () => {
      alive = false;
    };
  }, [debouncedYaml, id, isNew]);

  // ----- warn on unload with unsaved changes -----
  const dirty = savedYaml === null ? true : yaml !== savedYaml;
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);

  const rawName = (form?.name ?? test?.name ?? '').trim();
  // `name` is what gets saved; the UI shows a translated placeholder for an empty one.
  const name = rawName || 'untitled';
  const shownName = rawName || t('editor.untitled');
  const needsSave = isNew || dirty;
  const cannotSave = !!parseErr || validation?.valid === false;

  /** Saves the test. With `thenRun`, the run dialog opens once it is saved. */
  const save = async (thenRun = false) => {
    setSaving(true);
    setSaveErr(null);
    try {
      if (isNew) {
        const created = await api.createTest(name, yaml);
        storeMode(created.id, mode);
        setSavedYaml(yaml);
        setToast(t('editor.created'));
        nav(`/tests/${created.id}`, { replace: true, state: thenRun ? { runAfterSave: true } : undefined });
      } else {
        const updated = await api.updateTest(id, name, yaml);
        setTest(updated);
        setSavedYaml(yaml);
        setToast(t('editor.saved'));
        if (thenRun) setRunOpen(true);
      }
    } catch (e) {
      setSaveErr(e);
    } finally {
      setSaving(false);
    }
  };

  // "Save & run" on a new test navigates to its page first; open the run dialog there.
  const loc = useLocation();
  const runAfterSave = (loc.state as { runAfterSave?: boolean } | null)?.runAfterSave === true;
  useEffect(() => {
    if (!runAfterSave || !test) return;
    setRunOpen(true);
    nav(loc.pathname + loc.search, { replace: true, state: null });
  }, [runAfterSave, test]); // eslint-disable-line react-hooks/exhaustive-deps

  // Ctrl/Cmd+S
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void saveRef.current(false);
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);

  const sendTry = async (envName: string = tryEnv) => {
    setTryOpen(true);
    setTryBusy(true);
    setTryErr(null);
    const sent = yaml;
    try {
      const r = await api.tryRequest(sent, isNew ? undefined : id, envName || undefined);
      setTryRes(r);
      setTryYaml(sent);
    } catch (e) {
      setTryErr(e);
      setTryRes(null);
    } finally {
      setTryBusy(false);
    }
  };

  /** Applies a hint's fix to the form (and Quick state); false if it no longer applies. */
  const applyTryFix = (fix: TryFix): boolean => {
    const cur = formRef.current;
    if (!cur || parseErr) return false;
    const next = applyFix(cur, fix);
    if (!next) return false;
    setForm(next);
    setYaml(formToYaml(next));
    setParseErr(null);
    if (mode === 'quick') {
      const q = formToQuick(next).quick;
      if (q) setQuick(q);
    }
    setToast(t('editor.fixApplied', { label: trServer(fix.label) }));
    return true;
  };

  const profile = useMemo(() => (form ? stagesToProfile(form.load.stages) : null), [form]);
  const lines = useMemo(
    () => errorLines([...(validation?.errors ?? []), ...(parseErr ? [parseErr] : [])]),
    [validation, parseErr],
  );

  if (loadErr) {
    return (
      <>
        <div className="breadcrumb">
          <Link to="/tests">{t('list.title')}</Link> /
        </div>
        <ErrorAlert error={loadErr} title={t('editor.loadFailed')} />
      </>
    );
  }
  if (!form && !parseErr) return <Loading />;

  const files: FileInfo[] = test?.files ?? [];
  const unit = form ? unitFor(form.load.model) : 'it/s';

  return (
    <>
      <div className="page-head">
        <div style={{ minWidth: 0 }}>
          <div className="breadcrumb">
            <Link to="/tests">{t('list.title')}</Link> / {isNew ? t('editor.breadcrumbNew') : shownName}
          </div>
          <h1 className="row" style={{ gap: 10 }}>
            {isNew ? (mode === 'quick' ? t('editor.newQuickTest') : t('editor.newTest')) : shownName}
            {dirty && !isNew && <span className="badge warn plain">{t('editor.unsaved')}</span>}
          </h1>
        </div>
        <span className="spacer" />
        <ModeSwitch mode={mode} onChange={switchMode} quickReasons={quickReasons} />
        {!isNew && (
          <Link className="btn ghost" to={`/runs?test=${id}`}>
            {t('editor.history')}
          </Link>
        )}
        <button
          className="btn"
          onClick={() => void sendTry()}
          disabled={tryBusy || !!parseErr || validation?.valid === false}
          title={
            parseErr || validation?.valid === false
              ? t('editor.fixValidationFirst')
              : t('editor.tryTitle')
          }
        >
          {tryBusy ? <span className="spinner" /> : <Icon name="external" size={12} />} {t('editor.tryButton')}
        </button>
        <button
          className="btn"
          disabled={saving || (needsSave && cannotSave)}
          title={
            needsSave
              ? cannotSave
                ? t('editor.fixValidationFirst')
                : t('editor.saveThenRunTitle')
              : t('editor.startRunTitle')
          }
          onClick={() => (needsSave ? void save(true) : setRunOpen(true))}
        >
          <Icon name="play" size={11} /> {needsSave ? t('editor.saveAndRun') : t('common:actions.run')}
        </button>
        <button
          className="btn"
          disabled={isNew || dirty}
          title={isNew || dirty ? t('editor.saveBeforeSchedule') : t('editor.scheduleTitle')}
          onClick={() => setSchedOpen(true)}
        >
          <Icon name="calendar" size={13} /> {t('list.schedule')}
        </button>
        <button className="btn primary" onClick={() => void save()} disabled={saving || (!dirty && !isNew)}>
          {saving ? t('common:actions.saving') : isNew ? t('editor.createTest') : t('common:actions.save')}
        </button>
      </div>

      {saveErr ? (
        <div style={{ marginBottom: 12 }}>
          <ErrorAlert error={saveErr} title={t('editor.saveFailed')} />
        </div>
      ) : null}

      <div className="editor-layout">
        <div style={{ minWidth: 0 }}>
          <div className="tabs" style={{ marginBottom: 12 }}>
            <button className={tab === 'form' ? 'on' : ''} onClick={() => setTab('form')}>
              {mode === 'quick' ? t('editor.tabQuickForm') : t('editor.tabForm')}
            </button>
            <button className={tab === 'yaml' ? 'on' : ''} onClick={() => setTab('yaml')}>
              YAML
            </button>
          </div>
          {tab === 'form' ? (
            parseErr || !form ? (
              <div className="alert warn">
                <div className="alert-title">{t('editor.parseFailedTitle')}</div>
                <div className="mono" style={{ marginTop: 6, whiteSpace: 'pre-wrap', fontSize: 12 }}>
                  {parseErr}
                </div>
                <button className="btn sm" style={{ marginTop: 8 }} onClick={() => setTab('yaml')}>
                  {t('editor.fixInYaml')}
                </button>
              </div>
            ) : mode === 'quick' ? (
              quick ? (
                <QuickFormView
                  quick={quick}
                  set={mutateQuick}
                  form={form}
                  files={files}
                  saved={!isNew}
                  onShowFiles={showFiles}
                />
              ) : (
                <div className="alert warn">
                  <div className="alert-title">{t('editor.noLongerQuick')}</div>
                  <ul>
                    {quickReasons.map((r) => (
                      <li key={r}>{r}</li>
                    ))}
                  </ul>
                  <button className="btn sm" style={{ marginTop: 8 }} onClick={() => switchMode('advanced')}>
                    {t('editor.continueAdvanced')}
                  </button>
                </div>
              )
            ) : (
              <ScenarioFormView form={form} mutate={mutate} files={files} />
            )
          ) : (
            <div className="stack" style={{ gap: 8 }}>
              <YamlEditor value={yaml} onChange={onYamlChange} errorLines={lines} />
              <div className="hint">{t('editor.yamlHint')}</div>
            </div>
          )}
        </div>

        <aside className="editor-side">
          <div className="card">
            <div className="card-head">
              <h2>{t('editor.validation')}</h2>
              <span className="spacer" />
              {validating && <span className="spinner" />}
            </div>
            <div className="card-body stack" style={{ gap: 8 }}>
              {validateErr ? (
                <ErrorAlert error={validateErr} title={t('editor.validationUnavailable')} />
              ) : !validation ? (
                <span className="muted">{t('editor.validating')}</span>
              ) : validation.valid ? (
                <>
                <div className="validation-summary">
                  <span className="good">
                    <Icon name="check" size={14} />
                  </span>
                  <span>
                    <strong>{t('editor.valid')}</strong>
                    <span className="muted">
                      {' · '}
                      {validation.model ?? '—'} · {fmtSeconds(validation.duration_s)} ·{' '}
                      {form?.code ? 'Go' : t('editor.steps', { count: validation.steps ?? 0 })}
                    </span>
                  </span>
                </div>
                {(validation.warnings ?? []).length > 0 && (
                  <>
                    <div className="validation-summary">
                      <span className="warn">
                        <Icon name="alert" size={14} />
                      </span>
                      <strong>
                        {t('editor.warnings', { count: validation.warnings!.length })}
                      </strong>
                    </div>
                    <ul className="err-list warn-list">
                      {validation.warnings!.map((w, i) => (
                        <li key={i}>{trServer(w)}</li>
                      ))}
                    </ul>
                  </>
                )}
                </>
              ) : (
                <>
                  <div className="validation-summary">
                    <span className="bad">
                      <Icon name="alert" size={14} />
                    </span>
                    <strong>
                      {t('editor.problems', { count: validation.errors?.length ?? 0 })}
                    </strong>
                  </div>
                  <ul className="err-list">
                    {(validation.errors ?? []).map((e, i) => (
                      <li key={i}>{trServer(e)}</li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          </div>

          {mode === 'advanced' && (
          <div className="card">
            <div className="card-head">
              <h2>{t('editor.loadProfile')}</h2>
              <span className="spacer" />
              {profile && (
                <span className="muted num">
                  {t('editor.peak', { peak: profile.peak, unit, time: fmtSeconds(profile.total) })}
                </span>
              )}
            </div>
            <div style={{ padding: '8px 6px 4px 0' }}>
              <ProfileChart points={profile?.points ?? []} unit={unit} height={150} />
            </div>
          </div>
          )}

          <FilesPanel
            testId={isNew ? null : id}
            files={files}
            referenced={form?.data.enabled ? form.data.file : ''}
            flash={filesFlash}
            onChanged={(fs) => test && setTest({ ...test, files: fs })}
            onToast={setToast}
          />
        </aside>
      </div>

      {tryOpen && (
        <TryPanel
          result={tryRes}
          loading={tryBusy}
          error={tryErr}
          stale={tryRes !== null && tryYaml !== yaml}
          onClose={() => setTryOpen(false)}
          onRerun={() => void sendTry()}
          onApply={applyTryFix}
          environments={envCfg.data}
          env={tryEnv}
          onEnv={(name) => {
            setTryEnvPick(name);
            void sendTry(name);
          }}
        />
      )}
      {runOpen && test && <RunStartDialog test={{ ...test, yaml }} onClose={() => setRunOpen(false)} />}
      {schedOpen && test && (
        <ScheduleDialog
          test={{ ...test, yaml }}
          onClose={() => setSchedOpen(false)}
          onSaved={(sc) => {
            setSchedOpen(false);
            nav(`/schedules?focus=${sc.id}`);
          }}
        />
      )}
      {toast && <div className="toast">{toast}</div>}
    </>
  );
}

function FilesPanel({
  testId,
  files,
  referenced,
  flash,
  onChanged,
  onToast,
}: {
  testId: string | null;
  files: FileInfo[];
  referenced: string;
  flash?: boolean;
  onChanged: (f: FileInfo[]) => void;
  onToast: (s: string) => void;
}) {
  const { t } = useTranslation(['tests', 'common']);
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);

  const refresh = async () => {
    if (!testId) return;
    const fresh = await api.getTest(testId);
    onChanged(fresh.files ?? []);
  };

  const upload = async (f: File) => {
    if (!testId) return;
    setBusy(f.name);
    setErr(null);
    try {
      await api.uploadFile(testId, f.name, f);
      await refresh();
      onToast(t('editor.uploaded', { name: f.name }));
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(null);
      if (input.current) input.current.value = '';
    }
  };

  const remove = async (name: string) => {
    if (!testId || !window.confirm(t('editor.deleteFileConfirm', { name }))) return;
    setBusy(name);
    setErr(null);
    try {
      await api.deleteFile(testId, name);
      await refresh();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={`card ${flash ? 'flash' : ''}`} id="data-files">
      <div className="card-head">
        <h2>{t('editor.dataFiles')}</h2>
        <span className="spacer" />
        <input
          ref={input}
          type="file"
          accept=".csv,text/csv"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void upload(f);
          }}
        />
        <button
          className="btn sm"
          disabled={!testId || busy !== null}
          title={testId ? t('editor.uploadCsv') : t('editor.saveTestFirst')}
          onClick={() => input.current?.click()}
        >
          <Icon name="upload" size={13} /> {t('editor.uploadCsv')}
        </button>
      </div>
      <div className="card-body" style={{ paddingTop: 6, paddingBottom: 6 }}>
        {!testId ? (
          <div className="hint" style={{ padding: '6px 0' }}>
            {t('editor.createFirst')}
          </div>
        ) : files.length === 0 ? (
          <div className="hint" style={{ padding: '6px 0' }}>
            {t('editor.noFiles')}
          </div>
        ) : (
          files.map((f) => (
            <div className="file-row" key={f.name}>
              <Icon name="file" size={14} />
              <span className="mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {f.name}
              </span>
              {referenced === f.name && <span className="badge info plain">{t('editor.inUse')}</span>}
              <span className="grow" />
              <span className="muted num">{fmtBytes(f.size)}</span>
              <button
                className="btn ghost icon sm danger"
                onClick={() => remove(f.name)}
                disabled={busy !== null}
                aria-label={t('list.deleteAria', { name: f.name })}
              >
                <Icon name="trash" size={13} />
              </button>
            </div>
          ))
        )}
        {referenced && testId && !files.some((f) => f.name === referenced) && (
          <div className="alert warn" style={{ marginTop: 6 }}>
            <Trans
              t={t}
              i18nKey="editor.notUploaded"
              values={{ name: referenced }}
              components={{ mono: <span className="mono" />, code: <code /> }}
            />
          </div>
        )}
        {busy && <div className="hint">{t('editor.workingOn', { name: busy })}</div>}
        {err ? <ErrorAlert error={err} /> : null}
      </div>
    </div>
  );
}

/** Quick | Advanced. Quick is disabled (with the reasons on hover) when the scenario does not fit it. */
function ModeSwitch({
  mode,
  onChange,
  quickReasons,
}: {
  mode: Mode;
  onChange: (m: Mode) => void;
  quickReasons: string[];
}) {
  const { t } = useTranslation(['tests', 'common']);
  const blocked = mode !== 'quick' && quickReasons.length > 0;
  return (
    <div className="mode-switch">
      <span className="label" style={{ margin: 0 }}>
        {t('editor.editor')}
      </span>
      <div className="segmented" role="radiogroup" aria-label={t('editor.editorMode')}>
        <span className={`tip-wrap ${blocked ? 'blocked' : ''}`} tabIndex={blocked ? 0 : undefined}>
          <button
            role="radio"
            aria-checked={mode === 'quick'}
            className={mode === 'quick' ? 'on' : ''}
            disabled={blocked}
            aria-describedby={blocked ? 'quick-blocked' : undefined}
            onClick={() => onChange('quick')}
          >
            {t('editor.modeQuick')}
          </button>
          {blocked && (
            <span className="tip" role="tooltip" id="quick-blocked">
              <strong>{t('editor.quickUnavailable')}</strong>
              <ul>
                {quickReasons.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
              <span className="tip-foot">{t('editor.quickFoot')}</span>
            </span>
          )}
        </span>
        <button
          role="radio"
          aria-checked={mode === 'advanced'}
          className={mode === 'advanced' ? 'on' : ''}
          onClick={() => onChange('advanced')}
        >
          {t('editor.modeAdvanced')}
        </button>
      </div>
    </div>
  );
}
