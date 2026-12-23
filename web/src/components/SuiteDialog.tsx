import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { APIError, api } from '../api/client';
import type { Suite, Test } from '../api/types';
import { t as tr } from '../i18n/index.ts';
import { summarizeYaml } from '../lib/scenario';
import { buildLoadOverride, describeLoad, errorsFor, fieldErrors, LOAD_MODE_LABEL, type LoadForm } from '../lib/schedule';
import { emptySuiteForm, formToRequest, moveItem, newFormItem, suiteToForm, type SuiteForm, type TestLoadInfo } from '../lib/suite';
import { LoadOverrideField } from './LoadOverrideField';
import { ErrorAlert, FieldErrors, Icon, Modal } from './ui';

/** Creates or edits a test suite: name, how it runs and its ordered tests. */
export function SuiteDialog({
  tests,
  suite,
  onClose,
  onSaved,
}: {
  tests: Test[];
  suite?: Suite;
  onClose: () => void;
  onSaved: (s: Suite) => void;
}) {
  const { t } = useTranslation(['suites', 'common']);
  // Load model, peak and duration of each test's saved scenario.
  const infos = useMemo(() => {
    const m = new Map<string, TestLoadInfo & { total: number }>();
    for (const te of tests) {
      const sum = summarizeYaml(te.yaml);
      if (sum) m.set(te.id, { model: sum.model, peak: sum.peak, total: sum.total });
    }
    return m;
  }, [tests]);
  const infoOf = (id: string) => infos.get(id);
  const [form, setForm] = useState<SuiteForm>(() => (suite ? suiteToForm(suite, infoOf) : emptySuiteForm()));
  const [openLoad, setOpenLoad] = useState('');
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [fe, setFe] = useState<Record<string, string[]>>({});

  const names = useMemo(() => new Map(tests.map((te) => [te.id, te.name])), [tests]);
  const sorted = useMemo(() => [...tests].sort((a, b) => a.name.localeCompare(b.name)), [tests]);
  const set = (patch: Partial<SuiteForm>) => setForm((f) => ({ ...f, ...patch }));
  const setItems = (fn: (items: SuiteForm['items']) => SuiteForm['items']) => setForm((f) => ({ ...f, items: fn(f.items) }));

  const add = (testId: string) => {
    if (!testId) return;
    setItems((items) => [...items, newFormItem(testId, infoOf(testId))]);
    setPick('');
  };

  const seqMode = form.mode === 'sequential';
  const canSave = !busy && form.name.trim() !== '' && form.items.length > 0;

  const save = async () => {
    setBusy(true);
    setError(null);
    setFe({});
    try {
      const { req, errors } = formToRequest(form, infoOf);
      if (Object.keys(errors).length > 0) {
        setFe(Object.fromEntries(Object.entries(errors).map(([k, v]) => [k, [v]])));
        const bad = /^items\[(\d+)\]/.exec(Object.keys(errors)[0]);
        if (bad) setOpenLoad(form.items[Number(bad[1])]?.key ?? '');
        setBusy(false);
        return;
      }
      const saved = suite ? await api.updateSuite(suite.id, req) : await api.createSuite(req);
      onSaved(saved);
    } catch (e) {
      if (e instanceof APIError && e.details.length > 0) setFe(fieldErrors(e.details));
      setError(e);
      setBusy(false);
    }
  };

  return (
    <Modal
      title={
        <span className="row" style={{ gap: 8 }}>
          <Icon name="suite" size={15} />
          {suite ? t('suites.dialog.editTitle') : t('suites.dialog.newTitle')}
        </span>
      }
      onClose={onClose}
      width={720}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('common:actions.cancel')}
          </button>
          <button className="btn primary" onClick={save} disabled={!canSave}>
            <Icon name="check" size={13} />{' '}
            {busy ? t('common:actions.saving') : suite ? t('common:actions.saveChanges') : t('suites.dialog.create')}
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 16 }}>
        <div className="field">
          <label htmlFor="suite-name">{t('suites.dialog.name')}</label>
          <input
            id="suite-name"
            className={`input ${errorsFor(fe, 'name').length ? 'invalid' : ''}`}
            maxLength={100}
            placeholder={t('suites.dialog.namePlaceholder')}
            value={form.name}
            onChange={(e) => set({ name: e.target.value })}
            autoFocus
          />
          <FieldErrors msgs={errorsFor(fe, 'name')} />
        </div>
        <div className="field">
          <label htmlFor="suite-desc">{t('suites.dialog.description')}</label>
          <textarea
            id="suite-desc"
            className="input"
            rows={2}
            maxLength={2000}
            value={form.description}
            onChange={(e) => set({ description: e.target.value })}
          />
        </div>

        <section className="sched-section">
          <div className="sched-section-title">{t('suites.dialog.howItRuns')}</div>
          <div className="row wrap" style={{ gap: 12 }}>
            <div className="segmented" role="tablist" aria-label={t('suites.dialog.runMode')}>
              <button className={seqMode ? 'on' : ''} onClick={() => set({ mode: 'sequential' })} role="tab" aria-selected={seqMode}>
                {t('suites.dialog.sequential')}
              </button>
              <button className={!seqMode ? 'on' : ''} onClick={() => set({ mode: 'parallel' })} role="tab" aria-selected={!seqMode}>
                {t('suites.dialog.parallel')}
              </button>
            </div>
            {seqMode && (
              <>
                <label className="checkbox">
                  <input type="checkbox" checked={form.stop_on_failure} onChange={(e) => set({ stop_on_failure: e.target.checked })} />{' '}
                  {t('suites.dialog.stopOnFailure')}
                </label>
                <label className="row" style={{ gap: 6 }}>
                  <span className="text-2">{t('suites.dialog.pause')}</span>
                  <input
                    className="input num"
                    style={{ width: 80 }}
                    type="number"
                    min={0}
                    max={3600}
                    value={form.gap_s}
                    onChange={(e) => set({ gap_s: e.target.valueAsNumber })}
                    aria-label={t('suites.dialog.pauseAria')}
                  />
                  <span className="text-2">s</span>
                </label>
              </>
            )}
          </div>
          <FieldErrors msgs={errorsFor(fe, 'mode', 'gap_ms')} />
          <p className="hint" style={{ margin: '8px 0 0' }}>
            {seqMode ? t('suites.dialog.sequentialHint') : t('suites.dialog.parallelHint')}
          </p>
        </section>

        <section className="sched-section">
          <div className="sched-section-title">{t('suites.dialog.testCases', { n: form.items.length })}</div>
          {form.items.length === 0 ? (
            <div className="muted" style={{ padding: '6px 0 10px' }}>
              {t('suites.dialog.noTests')}
            </div>
          ) : (
            <ol className="suite-items">
              {form.items.map((it, i) => {
                const name = names.get(it.test_id);
                return (
                  <li key={it.key} className="suite-item">
                    <span className="suite-item-no">{i + 1}</span>
                    <span className={`suite-item-name ${name ? '' : 'muted'}`}>{name ?? t('suites.deletedTest')}</span>
                    <label className="row" style={{ gap: 6 }} title={t('suites.dialog.workersTitle')}>
                      <span className="text-2 small-text">{t('suites.dialog.workers')}</span>
                      <input
                        className="input num"
                        style={{ width: 64 }}
                        type="number"
                        min={1}
                        max={1000}
                        value={Math.max(1, it.workers)}
                        onChange={(e) => {
                          const v = e.target.valueAsNumber;
                          setItems((items) =>
                            items.map((x) =>
                              x.key === it.key
                                ? {
                                    ...x,
                                    workers: Number.isFinite(v) && v > 1 ? v : 0,
                                  }
                                : x,
                            ),
                          );
                        }}
                        aria-label={t('suites.dialog.workersAria', { n: i + 1 })}
                      />
                    </label>
                    <button
                      className={`btn sm load-btn ${it.load.mode === 'keep' ? 'ghost' : 'on'} ${
                        errorsFor(fe, `items[${i}].load`).length ? 'invalid' : ''
                      }`}
                      onClick={() => setOpenLoad((k) => (k === it.key ? '' : it.key))}
                      aria-expanded={openLoad === it.key}
                      title={t('suites.dialog.loadTitle')}
                    >
                      {loadLabel(it.load, infoOf(it.test_id)?.model ?? 'closed')} <Icon name="chevron" size={12} />
                    </button>
                    <button
                      className="btn sm ghost icon"
                      onClick={() => setItems((items) => moveItem(items, i, -1))}
                      disabled={i === 0}
                      aria-label={t('suites.dialog.moveUp', { n: i + 1 })}
                    >
                      <Icon name="up" size={13} />
                    </button>
                    <button
                      className="btn sm ghost icon"
                      onClick={() => setItems((items) => moveItem(items, i, 1))}
                      disabled={i === form.items.length - 1}
                      aria-label={t('suites.dialog.moveDown', { n: i + 1 })}
                    >
                      <Icon name="down" size={13} />
                    </button>
                    <button
                      className="btn sm ghost icon danger"
                      onClick={() => setItems((items) => items.filter((x) => x.key !== it.key))}
                      aria-label={t('suites.dialog.remove', { n: i + 1 })}
                    >
                      <Icon name="x" size={13} />
                    </button>
                    <FieldErrors msgs={errorsFor(fe, `items[${i}].test_id`, `items[${i}].workers`)} />
                    {openLoad === it.key && (
                      <LoadOverrideField
                        layout="inline"
                        idPrefix={`suite-item-${i}`}
                        load={it.load}
                        info={infos.get(it.test_id)}
                        errors={Object.fromEntries(
                          Object.entries(fe)
                            .filter(([k]) => k.startsWith(`items[${i}].load`))
                            .map(([k, v]) => [k.slice(`items[${i}].`.length), v]),
                        )}
                        onChange={(load) => {
                          setItems((items) => items.map((x) => (x.key === it.key ? { ...x, load } : x)));
                          // Clear this item's stale load errors as the user fixes them.
                          setFe((cur) => Object.fromEntries(Object.entries(cur).filter(([k]) => !k.startsWith(`items[${i}].load`))));
                        }}
                      />
                    )}
                  </li>
                );
              })}
            </ol>
          )}
          <div className="row" style={{ gap: 8 }}>
            <select
              className="input"
              value={pick}
              onChange={(e) => add(e.target.value)}
              aria-label={t('suites.dialog.addTestAria')}
              style={{ maxWidth: 360 }}
            >
              <option value="">{t('suites.dialog.addTest')}</option>
              {sorted.map((te) => (
                <option key={te.id} value={te.id}>
                  {te.name}
                </option>
              ))}
            </select>
          </div>
          <FieldErrors msgs={errorsFor(fe, 'items')} />
        </section>

        <ErrorAlert error={error} title={suite ? t('suites.dialog.saveFailed') : t('suites.dialog.createFailed')} />
      </div>
    </Modal>
  );
}

/** Short label of an item's load for its row button. */
function loadLabel(f: LoadForm, model: 'open' | 'closed'): string {
  if (f.mode === 'keep') return LOAD_MODE_LABEL.keep;
  const built = buildLoadOverride(f, model);
  return built.load ? describeLoad(built.load) : tr('suites:suites.dialog.loadCheck');
}
