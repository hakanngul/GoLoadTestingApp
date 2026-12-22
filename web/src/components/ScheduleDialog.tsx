import { useEffect, useMemo, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { APIError, api } from '../api/client';
import type { OverlapPolicy, Schedule, ScheduleKind, SchedulePreview, ScheduleRequest, Test } from '../api/types';
import { fmtSeconds } from '../lib/format';
import { trServer } from '../i18n/server.ts';
import { useAsync, useDebounced, useNow } from '../lib/hooks';
import { summarizeYaml, unitFor } from '../lib/scenario';
import {
  browserTimezone,
  buildCron,
  buildLoadOverride,
  cronToRecurrence,
  dayChip,
  defaultOnce,
  errorsFor,
  fieldErrors,
  fmtInZone,
  fmtRelative,
  loadFormFromOverride,
  overrideProfile,
  targetFields,
  timezoneList,
  WEEK_ORDER,
  type LoadForm,
  type Preset,
  type Recurrence,
  type ScheduleTarget,
  unitForModel,
} from '../lib/schedule';
import { ProfileChart } from './charts';
import { LoadOverrideField } from './LoadOverrideField';
import { AdvancedOptions, ErrorAlert, FieldErrors, Icon, Modal } from './ui';

const PRESETS: Preset[] = ['daily', 'weekdays', 'weekly', 'cron'];

/**
 * Creates or edits a schedule. `test` fixes the test (Schedule button on a
 * test); otherwise `tests` offers a picker and a Test | Suite switch
 * (Schedules page); a suite schedule picks a suite and has no load/workers.
 */
export function ScheduleDialog({
  test,
  tests,
  schedule,
  onClose,
  onSaved,
}: {
  test?: Test;
  tests?: Test[];
  schedule?: Schedule;
  onClose: () => void;
  onSaved: (s: Schedule) => void;
}) {
  const { t } = useTranslation(['suites', 'common']);
  const now = useNow(30000);
  const initialTz = schedule?.timezone || browserTimezone();
  const initialOnce = schedule?.kind === 'once' && schedule.at ? schedule.at.split('T') : null;
  const fallbackOnce = defaultOnce(initialTz, Date.now());

  const [target, setTarget] = useState<ScheduleTarget>(schedule?.suite_id ? 'suite' : 'test');
  const isSuite = !test && target === 'suite';
  const suites = useAsync(async () => (test ? [] : await api.listSuites()), []);
  const [suiteId, setSuiteId] = useState(schedule?.suite_id ?? '');
  useEffect(() => {
    // Preselect the first suite once the list is there.
    if (!suiteId && suites.data && suites.data.length > 0) setSuiteId(suites.data[0].id);
  }, [suiteId, suites.data]);
  const chosenSuite = suites.data?.find((su) => su.id === suiteId);
  const [testId, setTestId] = useState(schedule?.test_id ?? test?.id ?? tests?.[0]?.id ?? '');
  const [name, setName] = useState(schedule?.name ?? (test ? t('schedules.dialog.defaultName', { name: test.name }) : ''));
  const [enabled, setEnabled] = useState(schedule?.enabled ?? true);
  const [kind, setKind] = useState<ScheduleKind>(schedule?.kind ?? 'recurring');
  const [date, setDate] = useState(initialOnce?.[0] ?? fallbackOnce.date);
  const [time, setTime] = useState(initialOnce?.[1] ?? fallbackOnce.time);
  const [rec, setRec] = useState<Recurrence>(() =>
    schedule?.kind === 'recurring' && schedule.cron
      ? cronToRecurrence(schedule.cron)
      : { preset: 'weekdays', time: '03:00', days: [1, 3, 5], cron: '0 3 * * 1-5' },
  );
  const [tz, setTz] = useState(initialTz);
  const [workers, setWorkers] = useState(String(Math.max(1, schedule?.workers ?? 1)));
  const [overlap, setOverlap] = useState<OverlapPolicy>(schedule?.overlap ?? 'skip');
  const [queueMin, setQueueMin] = useState(String(Math.round((schedule?.queue_timeout_ms ?? 1_800_000) / 60_000)));
  const [label, setLabel] = useState(schedule?.label ?? '');
  const [notes, setNotes] = useState(schedule?.notes ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [fe, setFe] = useState<Record<string, string[]>>({});

  const chosen = test ?? tests?.find((te) => te.id === testId);
  const [testYaml, setTestYaml] = useState(chosen?.yaml ?? '');
  useEffect(() => {
    if (chosen?.yaml) {
      setTestYaml(chosen.yaml);
      return;
    }
    if (!testId) return;
    let alive = true;
    api
      .getTest(testId)
      .then((te) => alive && setTestYaml(te.yaml))
      .catch(() => alive && setTestYaml(''));
    return () => {
      alive = false;
    };
  }, [testId, chosen?.yaml]);

  const sum = useMemo(() => summarizeYaml(testYaml), [testYaml]);
  const model = sum?.model ?? 'closed';
  const [load, setLoad] = useState<LoadForm>(() => loadFormFromOverride(schedule?.load, model, sum?.peak ?? 10));
  // Follow the scenario's model until the user picks an override.
  useEffect(() => {
    if (!sum || schedule?.load) return;
    setLoad((l) => (l.mode === 'keep' ? { ...l, unit: unitForModel(sum.model), target: String(sum.peak) } : l));
  }, [sum, schedule?.load]);
  const zones = useMemo(() => timezoneList(tz, browserTimezone()), [tz]);

  const at = `${date}T${time}`;
  const cron = buildCron(rec);
  const previewKey = useDebounced(JSON.stringify({ kind, at, cron, tz }), 300);
  const [preview, setPreview] = useState<SchedulePreview | null>(null);
  useEffect(() => {
    const req = JSON.parse(previewKey) as { kind: ScheduleKind; at: string; cron: string; tz: string };
    let alive = true;
    api
      .previewSchedule({
        kind: req.kind,
        timezone: req.tz,
        count: 5,
        ...(req.kind === 'once' ? { at: req.at } : { cron: req.cron }),
      })
      .then((p) => alive && setPreview(p))
      .catch(() => alive && setPreview(null));
    return () => {
      alive = false;
    };
  }, [previewKey]);

  const local = useMemo(() => overrideProfile(load, sum ? { model: sum.model, stages: sum.stages } : null), [load, sum]);
  const built = isSuite ? { load: undefined, errors: {} as Record<string, string> } : buildLoadOverride(load, model);
  const allErrors: Record<string, string[]> = { ...fe };
  for (const [k, v] of Object.entries(built.errors)) allErrors[k] = [v];
  const nWorkers = Number(workers);
  const workersOk = isSuite || (Number.isInteger(nWorkers) && nWorkers >= 1 && nWorkers <= 1000);
  const nQueue = Number(queueMin);
  const queueOk = overlap === 'skip' || (Number.isFinite(nQueue) && nQueue >= 1 && nQueue <= 1440);
  const canSave =
    !busy &&
    (isSuite ? !!suiteId : !!testId) &&
    name.trim() !== '' &&
    workersOk &&
    queueOk &&
    Object.keys(built.errors).length === 0 &&
    (kind === 'once' ? !!date && !!time : cron !== '');

  const save = async () => {
    setBusy(true);
    setError(null);
    setFe({});
    const req: ScheduleRequest = {
      ...targetFields(isSuite ? 'suite' : 'test', testId, suiteId),
      name: name.trim(),
      enabled,
      kind,
      timezone: tz,
      workers: isSuite ? 0 : nWorkers,
      label: label.trim(),
      notes,
      overlap,
      ...(kind === 'once' ? { at } : { cron }),
      ...(built.load ? { load: built.load } : {}),
      ...(overlap === 'queue' ? { queue_timeout_ms: Math.round(nQueue * 60_000) } : {}),
    };
    try {
      const saved = schedule ? await api.updateSchedule(schedule.id, req) : await api.createSchedule(req);
      onSaved(saved);
    } catch (e) {
      if (e instanceof APIError && e.details.length > 0) setFe(fieldErrors(e.details));
      setError(e);
      setBusy(false);
    }
  };

  const unkeyed = fe[''] ?? [];
  const generalError =
    error instanceof APIError && error.details.length > 0
      ? unkeyed.length
        ? new APIError(error.status, error.message, unkeyed)
        : new APIError(error.status, `${trServer(error.message)} — ${t('schedules.dialog.seeFields')}`)
      : error;
  const tzDiffers = tz !== browserTimezone();

  return (
    <Modal
      title={
        <span className="row" style={{ gap: 8 }}>
          <Icon name="calendar" size={15} />
          {schedule ? t('schedules.dialog.editTitle') : isSuite ? t('schedules.dialog.scheduleSuite') : t('schedules.dialog.scheduleTest')}
          {(isSuite ? chosenSuite : chosen) && (
            <span className="mono text-2" style={{ fontSize: 13, fontWeight: 500 }}>
              {(isSuite ? chosenSuite : chosen)?.name}
            </span>
          )}
        </span>
      }
      onClose={onClose}
      width={900}
      footer={
        <>
          <label className="checkbox" style={{ marginRight: 'auto' }}>
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> {t('schedules.dialog.enabled')}
          </label>
          <button className="btn" onClick={onClose}>
            {t('common:actions.cancel')}
          </button>
          <button className="btn primary" onClick={save} disabled={!canSave}>
            <Icon name="check" size={13} />{' '}
            {busy ? t('common:actions.saving') : schedule ? t('common:actions.saveChanges') : t('schedules.dialog.create')}
          </button>
        </>
      }
    >
      <div className="sched-layout">
        <div className="stack" style={{ gap: 16, minWidth: 0 }}>
          {/* ---------- what ---------- */}
          <div className="sched-grid">
            {!test && (
              <div className="field">
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <label htmlFor={isSuite ? 'sch-suite' : 'sch-test'}>
                    {isSuite ? t('schedules.dialog.suite') : t('schedules.dialog.test')}
                  </label>
                  <div className="segmented" role="tablist" aria-label={t('schedules.dialog.targetAria')}>
                    <button className={!isSuite ? 'on' : ''} onClick={() => setTarget('test')} role="tab" aria-selected={!isSuite}>
                      {t('schedules.dialog.test')}
                    </button>
                    <button className={isSuite ? 'on' : ''} onClick={() => setTarget('suite')} role="tab" aria-selected={isSuite}>
                      {t('schedules.dialog.suite')}
                    </button>
                  </div>
                </div>
                {isSuite ? (
                  <>
                    <select id="sch-suite" className="input" value={suiteId} onChange={(e) => setSuiteId(e.target.value)}>
                      {(suites.data ?? []).map((su) => (
                        <option key={su.id} value={su.id}>
                          {su.name}
                        </option>
                      ))}
                    </select>
                    {suites.data && suites.data.length === 0 && <div className="hint">{t('schedules.dialog.noSuites')}</div>}
                    {suites.error ? <ErrorAlert error={suites.error} title={t('schedules.dialog.suitesFailed')} /> : null}
                    <FieldErrors msgs={errorsFor(fe, 'suite_id', 'items/suite_id', 'items')} />
                  </>
                ) : (
                  <>
                    <select
                      id="sch-test"
                      className="input"
                      value={testId}
                      onChange={(e) => setTestId(e.target.value)}
                      disabled={!!schedule && !tests}
                    >
                      {(tests ?? []).map((te) => (
                        <option key={te.id} value={te.id}>
                          {te.name}
                        </option>
                      ))}
                    </select>
                    <FieldErrors msgs={errorsFor(fe, 'test_id')} />
                  </>
                )}
              </div>
            )}
            <div className="field" style={test ? { gridColumn: 'span 2' } : undefined}>
              <label htmlFor="sch-name">{t('schedules.dialog.name')}</label>
              <input
                id="sch-name"
                className={`input ${errorsFor(fe, 'name').length ? 'invalid' : ''}`}
                maxLength={200}
                placeholder={t('schedules.dialog.namePlaceholder')}
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoFocus
              />
              <FieldErrors msgs={errorsFor(fe, 'name')} />
            </div>
          </div>

          {/* ---------- when ---------- */}
          <section className="sched-section">
            <div className="sched-section-title">{t('schedules.dialog.when')}</div>
            <div className="row wrap" style={{ gap: 10 }}>
              <div className="segmented" role="tablist" aria-label={t('schedules.dialog.typeAria')}>
                <button className={kind === 'once' ? 'on' : ''} onClick={() => setKind('once')} role="tab" aria-selected={kind === 'once'}>
                  {t('schedules.dialog.once')}
                </button>
                <button
                  className={kind === 'recurring' ? 'on' : ''}
                  onClick={() => setKind('recurring')}
                  role="tab"
                  aria-selected={kind === 'recurring'}
                >
                  {t('schedules.dialog.recurring')}
                </button>
              </div>
              {kind === 'recurring' && (
                <div className="segmented" aria-label={t('schedules.dialog.repeatAria')}>
                  {PRESETS.map((p) => (
                    <button
                      key={p}
                      className={rec.preset === p ? 'on' : ''}
                      onClick={() =>
                        setRec((r) => ({
                          ...r,
                          preset: p,
                          cron: p === 'cron' && r.preset !== 'cron' ? buildCron(r) || r.cron : r.cron,
                        }))
                      }
                    >
                      {t(`schedules.dialog.preset.${p}`)}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="sched-grid" style={{ marginTop: 12 }}>
              {kind === 'once' ? (
                <>
                  <div className="field">
                    <label htmlFor="sch-date">{t('schedules.dialog.date')}</label>
                    <input
                      id="sch-date"
                      type="date"
                      className={`input ${errorsFor(fe, 'at').length ? 'invalid' : ''}`}
                      value={date}
                      onChange={(e) => setDate(e.target.value)}
                    />
                    <FieldErrors msgs={errorsFor(fe, 'at')} />
                  </div>
                  <div className="field">
                    <label htmlFor="sch-time">{t('schedules.dialog.time')}</label>
                    <input id="sch-time" type="time" className="input" value={time} onChange={(e) => setTime(e.target.value)} />
                  </div>
                </>
              ) : rec.preset === 'cron' ? (
                <div className="field" style={{ gridColumn: 'span 2' }}>
                  <label htmlFor="sch-cron">{t('schedules.dialog.cronExpr')}</label>
                  <input
                    id="sch-cron"
                    className={`input mono ${errorsFor(fe, 'cron').length || (preview && !preview.valid) ? 'invalid' : ''}`}
                    placeholder={t('schedules.dialog.cronPlaceholder')}
                    value={rec.cron}
                    onChange={(e) => setRec((r) => ({ ...r, cron: e.target.value }))}
                  />
                  <div className="hint">
                    <Trans t={t} i18nKey="schedules.dialog.cronHint" components={{ code: <code /> }} />
                  </div>
                </div>
              ) : (
                <>
                  <div className="field">
                    <label htmlFor="sch-rtime">{t('schedules.dialog.time')}</label>
                    <input
                      id="sch-rtime"
                      type="time"
                      className="input"
                      value={rec.time}
                      onChange={(e) => setRec((r) => ({ ...r, time: e.target.value }))}
                    />
                  </div>
                  {rec.preset === 'weekly' ? (
                    <div className="field">
                      <span className="label">{t('schedules.dialog.days')}</span>
                      <div className="day-chips" role="group" aria-label={t('schedules.dialog.daysAria')}>
                        {WEEK_ORDER.map((d) => {
                          const on = rec.days.includes(d);
                          return (
                            <button
                              key={d}
                              className={`day-chip ${on ? 'on' : ''}`}
                              aria-pressed={on}
                              onClick={() => setRec((r) => ({ ...r, days: on ? r.days.filter((x) => x !== d) : [...r.days, d] }))}
                            >
                              {dayChip(d)}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ) : (
                    <div className="field">
                      <span className="label">{t('schedules.dialog.repeats')}</span>
                      <div className="hint" style={{ paddingTop: 7 }}>
                        {rec.preset === 'daily' ? t('schedules.dialog.everyDay') : t('schedules.dialog.mondayToFriday')}
                      </div>
                    </div>
                  )}
                </>
              )}
              <div className="field" style={{ gridColumn: 'span 2' }}>
                <label htmlFor="sch-tz">{t('schedules.dialog.timeZone')}</label>
                <select
                  id="sch-tz"
                  className={`input ${errorsFor(fe, 'timezone').length ? 'invalid' : ''}`}
                  value={tz}
                  onChange={(e) => setTz(e.target.value)}
                >
                  {zones.map((z) => (
                    <option key={z} value={z}>
                      {z === browserTimezone() ? t('schedules.dialog.thisBrowser', { zone: z }) : z}
                    </option>
                  ))}
                </select>
                <FieldErrors msgs={errorsFor(fe, ...(kind === 'once' ? ['timezone', 'kind'] : ['at', 'cron', 'timezone', 'kind']))} />
              </div>
            </div>
          </section>

          {/* ---------- load ---------- */}
          {isSuite ? (
            <section className="sched-section">
              <div className="sched-section-title">{t('schedules.dialog.load')}</div>
              <div className="hint">{t('schedules.dialog.suiteLoadHint')}</div>
            </section>
          ) : (
            <section className="sched-section">
              <div className="sched-section-title">{t('schedules.dialog.load')}</div>
              <LoadOverrideField
                load={load}
                onChange={setLoad}
                info={sum ? { model: sum.model, peak: sum.peak, total: sum.total } : undefined}
                errors={allErrors}
                idPrefix="sch"
              />
            </section>
          )}

          {/* ---------- run options ---------- */}
          <section className="sched-section">
            <AdvancedOptions
              title={t('schedules.dialog.runOptions')}
              hint={t('schedules.dialog.runOptionsHint')}
              forceOpen={errorsFor(fe, 'workers', 'overlap', 'queue_timeout_ms', 'label', 'notes').length > 0 || !workersOk || !queueOk}
            >
                <div className="sched-grid three">
                  {!isSuite && (
                    <div className="field">
                      <label htmlFor="sch-workers">{t('schedules.dialog.workers')}</label>
                      <input
                        id="sch-workers"
                        className={`input num ${workersOk ? '' : 'invalid'}`}
                        type="number"
                        min={1}
                        max={1000}
                        value={workers}
                        onChange={(e) => setWorkers(e.target.value)}
                      />
                    </div>
                  )}
                  <div className="field">
                    <label htmlFor="sch-overlap">{t('schedules.dialog.ifActive')}</label>
                    <select
                      id="sch-overlap"
                      className="input"
                      value={overlap}
                      onChange={(e) => setOverlap(e.target.value as OverlapPolicy)}
                    >
                      <option value="skip">{t('schedules.dialog.skipRun')}</option>
                      <option value="queue">{t('schedules.dialog.waitRun')}</option>
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="sch-queue">{t('schedules.dialog.waitAtMost')}</label>
                    <div className="input-unit">
                      <input
                        id="sch-queue"
                        className={`input num ${queueOk ? '' : 'invalid'}`}
                        inputMode="numeric"
                        value={queueMin}
                        disabled={overlap !== 'queue'}
                        onChange={(e) => setQueueMin(e.target.value)}
                      />
                      <span className="unit-addon">{t('schedules.dialog.minutesUnit')}</span>
                    </div>
                  </div>
                  <div className="field">
                    <label htmlFor="sch-label">
                      <Trans t={t} i18nKey="schedules.dialog.runLabel" components={{ opt: <span className="label-opt" /> }} />
                    </label>
                    <input
                      id="sch-label"
                      className={`input mono ${errorsFor(fe, 'label').length ? 'invalid' : ''}`}
                      maxLength={100}
                      placeholder={`scheduled: ${name.trim() || '…'}`}
                      value={label}
                      onChange={(e) => setLabel(e.target.value)}
                    />
                  </div>
                  <div className="field" style={{ gridColumn: 'span 2' }}>
                    <label htmlFor="sch-notes">
                      <Trans t={t} i18nKey="schedules.dialog.notes" components={{ opt: <span className="label-opt" /> }} />
                    </label>
                    <input id="sch-notes" className="input" maxLength={10000} value={notes} onChange={(e) => setNotes(e.target.value)} />
                  </div>
                  <div style={{ gridColumn: '1 / -1' }}>
                    <FieldErrors msgs={errorsFor(fe, 'workers', 'overlap', 'queue_timeout_ms', 'label', 'notes')} />
                  </div>
                </div>
            </AdvancedOptions>
          </section>
          <ErrorAlert error={generalError} title={schedule ? t('schedules.dialog.saveFailed') : t('schedules.dialog.createFailed')} />
        </div>

        {/* ---------- aside ---------- */}
        <aside className="sched-aside">
          <div className="sched-card">
            <div className="sched-card-title">
              <Icon name="clock" size={13} /> {t('schedules.dialog.nextRuns')}
            </div>
            {!preview ? (
              <div className="hint">…</div>
            ) : !preview.valid ? (
              <div className="stack" style={{ gap: 4 }}>
                {preview.errors.map((e, i) => (
                  <div key={i} className="field-err">
                    {trServer(e)}
                  </div>
                ))}
              </div>
            ) : (
              <ol className="next-runs">
                {preview.times.map((at) => (
                  <li key={at}>
                    <span className="nr-when">{fmtInZone(at, tz)}</span>
                    <span className="nr-rel">{fmtRelative(at, now)}</span>
                    {tzDiffers && (
                      <span className="nr-local">{t('schedules.dialog.localTime', { time: fmtInZone(at, browserTimezone()) })}</span>
                    )}
                  </li>
                ))}
              </ol>
            )}
            <div className="hint sched-note">
              <Trans t={t} i18nKey="schedules.dialog.serverNote" components={{ b: <b /> }} />
            </div>
          </div>
          {!isSuite && (
            <div className="sched-card">
              <div className="sched-card-title">
                <Icon name="runs" size={13} /> {t('schedules.dialog.loadOfRun')}
              </div>
              {local ? (
                <>
                  <div className="hint" style={{ marginBottom: 4 }}>
                    {t('schedules.dialog.profileSummary', {
                      model: local.model === 'closed' ? t('schedules.dialog.modelClosed') : t('schedules.dialog.modelOpen'),
                      peak: local.peak,
                      unit: unitFor(local.model),
                      duration: fmtSeconds(local.total),
                    })}
                  </div>
                  <ProfileChart points={local.points} unit={unitFor(local.model)} height={130} />
                </>
              ) : (
                <div className="hint">{t('schedules.dialog.invalidLoad')}</div>
              )}
            </div>
          )}
        </aside>
      </div>
    </Modal>
  );
}
