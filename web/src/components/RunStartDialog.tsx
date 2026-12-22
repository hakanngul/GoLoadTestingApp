import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import { APIError, api } from '../api/client';
import type { Run, StartRunRequest, Test } from '../api/types';
import { trServer } from '../i18n/server.ts';
import { checkEnvironment, envCheckOk, envLabel, NO_ENV_PROBLEMS } from '../lib/environments';
import { useAsync } from '../lib/hooks';
import { idleRemoteCount, remoteWorkers } from '../lib/workers';
import { fmtSeconds } from '../lib/format';
import { stagesToProfile, summarizeYaml, unitFor } from '../lib/scenario';
import {
  buildLoadOverride,
  defaultLoadForm,
  overrideProfile,
  unitForModel,
  type LoadForm,
} from '../lib/schedule';
import { buildStressOverride, defaultStressForm, stressProfile, type StressForm } from '../lib/stress';
import { ProfileChart } from './charts';
import { LoadOverrideField } from './LoadOverrideField';
import { StressLoadForm } from './StressLoadForm';
import { AdvancedOptions, ErrorAlert, Icon, Modal } from './ui';
import '../pages/environments.css';

/**
 * Dialog that starts a run of a saved test and navigates to its live view.
 * The load can be changed for this run only (same override as schedules):
 * e.g. 10 VUs for 30s first, then 50 VUs for 1m, without editing the test.
 */
export function RunStartDialog({
  test,
  onClose,
  onStarted,
  onBack,
}: {
  test: Test;
  onClose: () => void;
  /** Called with the new run instead of navigating to its live view. */
  onStarted?: (run: Run) => void;
  /** Shows a "Back" button (left of Cancel) that calls this. */
  onBack?: () => void;
}) {
  const { t } = useTranslation(['tests', 'common']);
  const nav = useNavigate();
  const [workers, setWorkers] = useState('1');
  const [label, setLabel] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [full, setFull] = useState<Test>(test);
  const fleet = useAsync(() => api.listWorkers(), [], 5000);
  // Environments: the radio group is hidden when they cannot be loaded and
  // the run starts without `environment` (the server uses its default).
  const envs = useAsync(() => api.getEnvironments(), []);
  const [envPick, setEnvPick] = useState('');

  // The list endpoint may omit YAML in the future; make sure we have it.
  useEffect(() => {
    if (!test.yaml) {
      api.getTest(test.id).then(setFull).catch(setError);
    }
  }, [test]);

  const sum = useMemo(() => summarizeYaml(full.yaml), [full.yaml]);
  const model = sum?.model ?? 'closed';
  const [load, setLoad] = useState<LoadForm>(() => defaultLoadForm(model, sum?.peak ?? 10));
  // Follow the scenario's model and peak until the user picks an override.
  useEffect(() => {
    if (!sum) return;
    setLoad((l) => (l.mode === 'keep' ? { ...l, unit: unitForModel(sum.model), target: String(sum.peak || 10) } : l));
  }, [sum]);
  // The "Find the limit" tab has its own form; it is only for single runs.
  const [stressOn, setStressOn] = useState(false);
  const [stress, setStress] = useState<StressForm>(() => defaultStressForm(unitForModel(model)));
  useEffect(() => {
    if (!sum) return;
    setStress((f) => (stressOn ? f : { ...f, unit: unitForModel(sum.model) }));
  }, [sum, stressOn]);
  const built = stressOn ? buildStressOverride(stress) : buildLoadOverride(load, model);
  const loadErrors: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(built.errors)) loadErrors[k] = [v];
  const loadValid = Object.keys(built.errors).length === 0;
  const overridden = stressOn || load.mode !== 'keep';

  // What this run will execute: the scenario as saved, or the override.
  const local = stressOn
    ? stressProfile(stress)
    : overridden
      ? overrideProfile(load, sum ? { model: sum.model, stages: sum.stages } : null)
      : null;
  const saved = sum ? stagesToProfile(sum.stages) : null;
  const shown = overridden
    ? local && { points: local.points, total: local.total, peak: local.peak, model: local.model }
    : sum && saved && { points: saved.points, total: sum.total, peak: sum.peak, model: sum.model };
  const unit = shown ? unitFor(shown.model) : sum ? unitFor(sum.model) : 'it/s';
  const envList = envs.data?.environments ?? [];
  const envName = envPick || envs.data?.default || '';
  const env = envList.find((e) => e.name === envName);
  // The auth profiles tell whether the test's profile has accounts for the environment;
  // until they are loaded (or when they cannot be) the profile is not reported.
  const profiles = useAsync(() => api.listAuthProfiles(), []);
  const envProblems = useMemo(
    () => (env && envs.data ? checkEnvironment(full.yaml, envs.data, env, profiles.data ?? null) : NO_ENV_PROBLEMS),
    [env, envs.data, full.yaml, profiles.data],
  );
  const n = Number(workers);
  const workersValid = Number.isInteger(n) && n >= 1 && n <= 64;
  const remote = remoteWorkers(fleet.data ?? []);
  const connected = remote.filter((w) => w.state !== 'lost').length;
  const idle = idleRemoteCount(fleet.data ?? []);
  const notEnough = error instanceof APIError && error.status === 409 && /idle workers/i.test(error.message);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const req: StartRunRequest = { workers: n };
      if (label.trim()) req.label = label.trim();
      if (notes.trim()) req.notes = notes;
      if (built.load) req.load = built.load;
      if (env) req.environment = env.name;
      const run = await api.startRun(test.id, req);
      if (onStarted) onStarted(run);
      else nav(`/runs/${run.id}`);
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  };

  return (
    <Modal
      title={
        <Trans
          t={t}
          i18nKey="run.title"
          values={{ name: test.name }}
          components={{ name: <span className="mono" style={{ fontSize: 14 }} /> }}
        />
      }
      onClose={onClose}
      width={560}
      footer={
        <>
          {onBack && (
            <button className="btn" onClick={onBack} disabled={busy}>
              {t('common:actions.back')}
            </button>
          )}
          <button className="btn" onClick={onClose}>
            {t('common:actions.cancel')}
          </button>
          <button className="btn primary" onClick={start} disabled={busy || !workersValid || !loadValid} autoFocus>
            <Icon name="play" size={12} /> {busy ? t('run.starting') : t('run.start')}
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 14 }}>
        {envList.length > 0 && (
          <section className="field">
            <span className="label" id="run-env-l">
              {t('run.env.group')}
            </span>
            <div className="env-options" role="radiogroup" aria-labelledby="run-env-l">
              {envList.map((e) => (
                <label key={e.name} htmlFor={`run-env-${e.name}`} className={`env-opt ${envName === e.name ? 'on' : ''} ${e.enabled ? '' : 'off'}`} title={e.description || undefined}>
                  <input
                    id={`run-env-${e.name}`}
                    type="radio"
                    name="run-env"
                    value={e.name}
                    checked={envName === e.name}
                    disabled={!e.enabled || busy}
                    onChange={() => setEnvPick(e.name)}
                  />
                  <span className="env-opt-name">{envLabel(e)}</span>
                  {e.name === envs.data?.default && e.enabled && <span className="env-opt-note">{t('run.env.default')}</span>}
                  {!e.enabled && <span className="env-opt-note">{t('run.env.disabled')}</span>}
                </label>
              ))}
            </div>
            {!envCheckOk(envProblems) && (
              <div className="alert warn env-warn" role="alert">
                <div className="alert-title">{t('run.env.warnTitle')}</div>
                {envProblems.unknownRefs.length > 0 && (
                  <div>{t('run.env.warnUnknownRefs', { keys: envProblems.unknownRefs.map((k) => `{{env.${k}}}`).join(', ') })}</div>
                )}
                {envProblems.missingRefs.length > 0 && (
                  <div>{t('run.env.warnMissingRefs', { keys: envProblems.missingRefs.map((k) => `{{env.${k}}}`).join(', ') })}</div>
                )}
                {envProblems.unmappedHosts.length > 0 && (
                  <div>{t('run.env.warnHosts', { hosts: envProblems.unmappedHosts.join(', ') })}</div>
                )}
                {envProblems.unmappedProfile && env && (
                  <div>{t('run.env.warnProfile', { profile: envProblems.unmappedProfile, env: envLabel(env) })}</div>
                )}
                <div>
                  <Trans t={t} i18nKey="run.env.warnHow" components={{ a: <Link to="/settings?tab=environments" /> }} />
                </div>
              </div>
            )}
          </section>
        )}
        {sum ? (
          <>
            <dl className="dl">
              {env && !env.base && (
                <>
                  <dt>{t('run.env.summary')}</dt>
                  <dd>
                    {envLabel(env)} <span className="badge plain warn">{env.name}</span>
                  </dd>
                </>
              )}
              <dt>{t('run.loadModel')}</dt>
              <dd>
                {(shown?.model ?? sum.model) === 'open' ? t('run.modelOpen') : t('run.modelClosed')}
                {overridden && (
                  <span className="badge plain info" style={{ marginLeft: 8 }}>
                    {t('run.thisRunOnly')}
                  </span>
                )}
              </dd>
              <dt>{t('run.duration')}</dt>
              <dd>
                {shown ? fmtSeconds(shown.total) : '—'}
                {!overridden && (
                  <>
                    {' '}
                    · {t('run.stages', { count: sum.stages.length })}
                  </>
                )}
              </dd>
              <dt>{t('run.peakTarget')}</dt>
              <dd>
                {shown ? `${shown.peak} ${unit}` : '—'}
                {(shown?.model ?? sum.model) === 'open' && sum.maxVus ? <span className="muted"> · max_vus {sum.maxVus}</span> : null}
              </dd>
              <dt>{t('run.steps')}</dt>
              <dd>{sum.steps}</dd>
            </dl>
            {shown ? (
              <div className="card" style={{ padding: '6px 4px 0 0' }}>
                <ProfileChart points={shown.points} unit={unit} height={120} />
              </div>
            ) : (
              <div className="hint">{t('run.enterValidLoad')}</div>
            )}
          </>
        ) : (
          <div className="muted">{t('run.summaryUnavailable')}</div>
        )}

        <section>
          <div className="field">
            <span className="label">{t('run.load')}</span>
            <LoadOverrideField
              load={load}
              onChange={setLoad}
              info={sum ? { model: sum.model, peak: sum.peak, total: sum.total } : undefined}
              errors={loadErrors}
              idPrefix="run"
              stressTab={{
                active: stressOn,
                onActiveChange: setStressOn,
                panel: <StressLoadForm form={stress} onChange={setStress} errors={loadErrors} idPrefix="run" />,
              }}
            />
          </div>
        </section>
        <AdvancedOptions
          hint={t('run.advancedHint', { count: workersValid ? n : 1 })}
          forceOpen={!workersValid || notEnough || label !== '' || notes !== ''}
        >
          <div className="row" style={{ gap: 14, alignItems: 'flex-start' }}>
            <div className="field" style={{ width: 110, flex: 'none' }}>
              <label htmlFor="workers">{t('run.workers')}</label>
              <input
                id="workers"
                className={`input num ${workersValid ? '' : 'invalid'}`}
                type="number"
                min={1}
                max={64}
                value={workers}
                onChange={(e) => {
                  setWorkers(e.target.value);
                  if (notEnough) setError(null);
                }}
              />
            </div>
            <div className="grow" style={{ minWidth: 0, paddingTop: 20 }}>
              <WorkerHint loading={fleet.loading && !fleet.data} n={workersValid ? n : 1} idle={idle} connected={connected} />
            </div>
          </div>
          <div className="row" style={{ gap: 14, alignItems: 'flex-start' }}>
            <div className="field" style={{ width: 160, flex: 'none' }}>
              <label htmlFor="run-label">
                {t('run.label')} <span className="label-opt">{t('common:misc.optional')}</span>
              </label>
              <input
                id="run-label"
                className="input mono"
                placeholder={t('run.labelPlaceholder')}
                maxLength={100}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
              />
            </div>
            <div className="field grow">
              <label htmlFor="run-notes">
                {t('run.notes')} <span className="label-opt">{t('common:misc.optional')}</span>
              </label>
              <textarea
                id="run-notes"
                className="input"
                rows={2}
                maxLength={10000}
                placeholder={t('run.notesPlaceholder')}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>
          </div>
        </AdvancedOptions>
        {notEnough ? (
          <NotEnoughWorkers error={error as APIError} requested={n} idle={idle} />
        ) : (
          <ErrorAlert error={error} title={t('run.startFailed')} />
        )}
      </div>
    </Modal>
  );
}

function WorkerHint({ loading, n, idle, connected }: { loading: boolean; n: number; idle: number; connected: number }) {
  const { t } = useTranslation(['tests', 'common']);
  if (loading) return <div className="hint">{t('run.checkingWorkers')}</div>;
  const head = (
    <div style={{ fontWeight: 600, color: 'var(--text)' }}>
      <span className={`dot ${idle > 0 ? 'ok' : ''}`} style={{ marginRight: 6, verticalAlign: 1 }} />
      {t('run.idleConnected', { count: idle })}
      {connected > idle && (
        <span className="muted" style={{ fontWeight: 400 }}>
          {' '}
          · {t('run.busyCount', { count: connected - idle })}
        </span>
      )}
    </div>
  );
  let body: string;
  if (connected === 0 && n <= 1) {
    body = t('run.inProcess');
  } else if (n <= idle) {
    body = t('run.splitAcross', { n });
  } else {
    body = t('run.needMore', { count: n - idle });
  }
  return (
    <div className="hint" style={{ lineHeight: 1.5 }}>
      {head}
      {body}
    </div>
  );
}

function NotEnoughWorkers({ error, requested, idle }: { error: APIError; requested: number; idle: number }) {
  const { t } = useTranslation(['tests', 'common']);
  // details look like "cluster: not enough idle workers: 3 requested, 1 idle"
  const m = error.details.join(' ').match(/(\d+) requested, (\d+) idle/);
  const req = m ? Number(m[1]) : requested;
  const have = m ? Number(m[2]) : idle;
  return (
    <div className="alert warn" role="alert">
      <div className="alert-title">{t('run.notEnoughTitle')}</div>
      <div style={{ marginTop: 4, lineHeight: 1.5 }}>
        <Trans
          t={t}
          i18nKey="run.notEnoughBody"
          count={req}
          values={{ req, have, verb: t('run.isIdle', { count: have }) }}
          components={{ b: <strong /> }}
        />
      </div>
      {error.details.length > 0 && (
        <div className="mono alert-details text-2" style={{ fontSize: 11.5 }}>
          {error.details.map(trServer).join('; ')}
        </div>
      )}
    </div>
  );
}
