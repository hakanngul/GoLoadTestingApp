import { useEffect, useState, type ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { api } from '../api/client';
import type { FileInfo } from '../api/types';
import { profileVars, sortedByName } from '../lib/authProfiles';
import { EnvUrlChips } from './EnvUrlChips';
import { TestNameFields } from './TestNameFields';
import { useAsync } from '../lib/hooks';
import {
  ASSERT_OPS,
  ASSERT_TYPES,
  DATA_MODES,
  EXTRACT_SOURCES,
  METHODS,
  REGRESSION_METRICS,
  THRESHOLD_OPS,
  OP_SYMBOL,
  authHeaderPreview,
  defaultLoginStep,
  emptyStep,
  parseDuration,
  parseThink,
  regressionKinds,
  thresholdMetrics,
  unitFor,
  type AssertType,
  type DataMode,
  type ExtractSource,
  type FormAuth,
  type FormStep,
  type LoadModel,
  type RegressionKind,
  type ScenarioForm,
} from '../lib/scenario';
import { KVEditor } from './KVEditor';
import { Icon } from './ui';

type Mutator = (fn: (f: ScenarioForm) => void) => void;

function Section({
  id,
  title,
  extra,
  children,
}: {
  id?: string;
  title: ReactNode;
  extra?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="card form-section" id={id}>
      <div className="card-head">
        <h2>{title}</h2>
        <span className="spacer" />
        {extra}
      </div>
      <div className="card-body">{children}</div>
    </div>
  );
}

function thinkOk(s: string): boolean {
  return !s.trim() || parseThink(s) !== null;
}

function durOk(s: string, allowEmpty = true): boolean {
  if (!s.trim()) return allowEmpty;
  return Number.isFinite(parseDuration(s));
}

export function ScenarioFormView({
  form,
  mutate,
  files,
}: {
  form: ScenarioForm;
  mutate: Mutator;
  files: FileInfo[];
}) {
  const { t } = useTranslation(['tests', 'common']);
  const unit = unitFor(form.load.model);
  const metrics = thresholdMetrics();
  const fileOptions = files.map((f) => f.name);
  if (form.data.file && !fileOptions.includes(form.data.file)) fileOptions.unshift(form.data.file);

  const authSummary =
    form.auth.type === 'none'
      ? t('form.navNone')
      : form.auth.type === 'login'
        ? `login · ${form.auth.scope || 'per_user'}`
        : form.auth.type === 'profile'
          ? form.auth.profile.trim() || form.auth.type
          : form.auth.type;
  const toc: { id: string; label: string; meta?: string }[] = [
    { id: 'sec-target', label: t('form.navTarget') },
    { id: 'sec-auth', label: t('form.navAuth'), meta: authSummary },
    { id: 'sec-load', label: t('form.navLoad'), meta: `${form.load.model} · ${form.load.stages.length}` },
    { id: 'sec-data', label: t('form.navData'), meta: form.data.enabled ? form.data.file || '—' : t('form.navOff') },
    { id: 'sec-steps', label: t('form.navSteps'), meta: form.code ? 'Go' : String(form.steps.length) },
    { id: 'sec-thresholds', label: t('form.navThresholds'), meta: String(form.thresholds.length) },
    { id: 'sec-regression', label: t('form.navRegression'), meta: String(form.regression.length) },
  ];

  return (
    <div className="stack" style={{ gap: 12 }}>
      <SectionNav items={toc} />
      <Section id="sec-target" title={t('form.generalTarget')}>
        <div className="form-grid">
          <div className="field span-12">
            <TestNameFields idPrefix="sc-name" value={form.name} onChange={(v) => mutate((f) => void (f.name = v))} />
          </div>
          <div className="field span-6">
            <label>{t('form.baseUrl')}</label>
            <input
              className="input mono"
              placeholder="https://api.example.com"
              value={form.target.base_url}
              onChange={(e) => mutate((f) => void (f.target.base_url = e.target.value))}
            />
            <EnvUrlChips value={form.target.base_url} onPick={(v) => mutate((f) => void (f.target.base_url = v))} />
          </div>
          <div className="field span-2">
            <label>{t('form.timeout')}</label>
            <input
              className={`input mono ${durOk(form.target.timeout) ? '' : 'invalid'}`}
              placeholder="30s"
              value={form.target.timeout}
              onChange={(e) => mutate((f) => void (f.target.timeout = e.target.value))}
            />
          </div>
          <div className="field span-12">
            <label>{t('form.defaultHeaders')}</label>
            <KVEditor rows={form.target.headers} onChange={(rows) => mutate((f) => void (f.target.headers = rows))} />
          </div>
          <div className="span-12">
            <label className="checkbox">
              <input
                type="checkbox"
                checked={form.target.insecure_skip_verify}
                onChange={(e) => mutate((f) => void (f.target.insecure_skip_verify = e.target.checked))}
              />
              {t('form.skipTls')}
            </label>
          </div>
          <div className="span-12">
            <label className="checkbox">
              <input
                type="checkbox"
                checked={form.target.cookies}
                onChange={(e) => mutate((f) => void (f.target.cookies = e.target.checked))}
              />
              {t('form.keepCookies')}
            </label>
            <div className="hint">{t('form.keepCookiesHint')}</div>
          </div>
          <div className="span-12">
            <label className="checkbox">
              <input
                type="checkbox"
                checked={form.target.follow_redirects}
                onChange={(e) => mutate((f) => void (f.target.follow_redirects = e.target.checked))}
              />
              {t('form.followRedirects')}
            </label>
            <div className="hint">
              <Trans t={t} i18nKey="form.followRedirectsHint" components={{ code: <code /> }} />
            </div>
          </div>
        </div>
      </Section>

      <AuthSection auth={form.auth} mutate={mutate} dataEnabled={form.data.enabled} />

      <Section
        id="sec-load"
        title={t('form.loadProfile')}
        extra={
          <div className="segmented" role="radiogroup" aria-label={t('form.loadModel')}>
            {(['open', 'closed'] as LoadModel[]).map((m) => (
              <button
                key={m}
                className={form.load.model === m ? 'on' : ''}
                onClick={() => mutate((f) => void (f.load.model = m))}
                role="radio"
                aria-checked={form.load.model === m}
              >
                {m === 'open' ? t('form.modelOpen') : t('form.modelClosed')}
              </button>
            ))}
          </div>
        }
      >
        <div className="stack" style={{ gap: 10 }}>
          <div className="hint">
            {form.load.model === 'open' ? t('form.hintOpen') : t('form.hintClosed')}
          </div>
          <table className="t editable" style={{ width: 'auto', minWidth: 460 }}>
            <thead>
              <tr>
                <th style={{ width: 40 }}>#</th>
                <th>{t('form.colDuration')}</th>
                <th>{t('form.colTarget')}</th>
                <th style={{ width: 40 }} />
              </tr>
            </thead>
            <tbody>
              {form.load.stages.map((s, i) => (
                <tr key={i}>
                  <td className="muted mono">{i + 1}</td>
                  <td>
                    <input
                      className={`input mono ${durOk(s.duration, false) ? '' : 'invalid'}`}
                      style={{ width: 180 }}
                      value={s.duration}
                      placeholder="30s"
                      onChange={(e) => mutate((f) => void (f.load.stages[i].duration = e.target.value))}
                    />
                  </td>
                  <td>
                    <div className="row" style={{ gap: 6 }}>
                      <input
                        className="input num"
                        style={{ width: 140 }}
                        type="number"
                        min={0}
                        value={s.target}
                        onChange={(e) => mutate((f) => void (f.load.stages[i].target = e.target.value))}
                      />
                      <span className="muted" style={{ width: 30 }}>
                        {unit}
                      </span>
                    </div>
                  </td>
                  <td>
                    <button
                      className="btn ghost icon sm"
                      onClick={() => mutate((f) => void f.load.stages.splice(i, 1))}
                      aria-label={t('form.removeStage')}
                    >
                      <Icon name="x" size={14} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="row">
            <button
              className="btn sm ghost"
              onClick={() =>
                mutate((f) => {
                  const last = f.load.stages[f.load.stages.length - 1];
                  f.load.stages.push({ duration: '30s', target: last ? last.target : '10' });
                })
              }
            >
              <Icon name="plus" size={12} /> {t('form.addStage')}
            </button>
            <span className="grow" />
            {form.load.model === 'open' && (
              <div className="row" style={{ gap: 6 }}>
                <span className="label" style={{ margin: 0 }}>
                  {t('form.maxVus')}
                </span>
                <input
                  className="input num"
                  style={{ width: 100 }}
                  type="number"
                  min={1}
                  placeholder="1000"
                  value={form.load.max_vus}
                  onChange={(e) => mutate((f) => void (f.load.max_vus = e.target.value))}
                />
              </div>
            )}
          </div>
        </div>
      </Section>

      <Section
        id="sec-data"
        title={t('form.testData')}
        extra={
          <label className="checkbox">
            <input
              type="checkbox"
              checked={form.data.enabled}
              onChange={(e) =>
                mutate((f) => {
                  f.data.enabled = e.target.checked;
                  if (e.target.checked && !f.data.file && files[0]) f.data.file = files[0].name;
                })
              }
            />
            {t('form.useCsv')}
          </label>
        }
      >
        {form.data.enabled ? (
          <div className="form-grid">
            <div className="field span-6">
              <label>{t('form.file')}</label>
              <select
                className="input"
                value={form.data.file}
                onChange={(e) => mutate((f) => void (f.data.file = e.target.value))}
              >
                <option value="">{t('form.selectFile')}</option>
                {fileOptions.map((n) => (
                  <option key={n} value={n}>
                    {n}
                    {files.some((x) => x.name === n) ? '' : ` (${t('form.notUploaded')})`}
                  </option>
                ))}
              </select>
            </div>
            <div className="field span-6">
              <label>{t('form.mode')}</label>
              <select
                className="input"
                value={form.data.mode}
                onChange={(e) => mutate((f) => void (f.data.mode = e.target.value as DataMode))}
              >
                {DATA_MODES.map((m) => (
                  <option key={m} value={m}>
                    {m} — {t(`form.dataMode.${m}`)}
                  </option>
                ))}
              </select>
            </div>
            <div className="hint span-12">
              <Trans t={t} i18nKey="form.csvHint" values={{ example: '{{username}}' }} components={{ code: <code /> }} />
            </div>
          </div>
        ) : (
          <div className="hint">{t('form.noDataFile')}</div>
        )}
      </Section>

      {form.code ? (
        <Section id="sec-steps" title={t('form.navSteps')}>
          <div className="hint">{t('form.codeSteps', { name: form.code })}</div>
        </Section>
      ) : (
        <Section
          id="sec-steps"
          title={t('form.stepsTitle', { n: form.steps.length })}
          extra={
            <button className="btn sm" onClick={() => mutate((f) => void f.steps.push(emptyStep(f.steps.length + 1)))}>
              <Icon name="plus" size={12} /> {t('form.addStep')}
            </button>
          }
        >
          {form.steps.length === 0 && <div className="hint">{t('form.stepRequired')}</div>}
          {form.steps.map((s, i) => (
            <StepCard key={i} index={i} step={s} count={form.steps.length} mutate={mutate} />
          ))}
        </Section>
      )}

      <Section
        id="sec-thresholds"
        title={t('form.thresholds')}
        extra={
          <button
            className="btn sm"
            onClick={() => mutate((f) => void f.thresholds.push({ metric: 'latency.p95', op: 'lt', value: '500' }))}
          >
            <Icon name="plus" size={12} /> {t('form.addThreshold')}
          </button>
        }
      >
        {form.thresholds.length === 0 ? (
          <div className="hint">{t('form.noThresholds')}</div>
        ) : (
          <table className="t editable">
            <thead>
              <tr>
                <th>{t('form.colMetric')}</th>
                <th style={{ width: 110 }}>{t('form.colOperator')}</th>
                <th style={{ width: 160 }}>{t('form.colValue')}</th>
                <th>{t('form.colUnit')}</th>
                <th style={{ width: 40 }} />
              </tr>
            </thead>
            <tbody>
              {form.thresholds.map((th, i) => {
                const meta = metrics.find((m) => m.value === th.metric);
                return (
                  <tr key={i}>
                    <td>
                      <select
                        className="input mono"
                        value={th.metric}
                        onChange={(e) => mutate((f) => void (f.thresholds[i].metric = e.target.value))}
                      >
                        {!meta && <option value={th.metric}>{th.metric || '—'}</option>}
                        {metrics.map((m) => (
                          <option key={m.value} value={m.value}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <select
                        className="input"
                        value={th.op}
                        onChange={(e) => mutate((f) => void (f.thresholds[i].op = e.target.value))}
                      >
                        {THRESHOLD_OPS.map((o) => (
                          <option key={o} value={o}>
                            {OP_SYMBOL[o]} {o}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <input
                        className="input num"
                        type="number"
                        step="any"
                        min={0}
                        value={th.value}
                        onChange={(e) => mutate((f) => void (f.thresholds[i].value = e.target.value))}
                      />
                    </td>
                    <td className="muted">{meta?.unit ?? ''}</td>
                    <td>
                      <button
                        className="btn ghost icon sm"
                        onClick={() => mutate((f) => void f.thresholds.splice(i, 1))}
                        aria-label={t('form.removeThreshold')}
                      >
                        <Icon name="x" size={14} />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Section>

      <Section
        id="sec-regression"
        title={t('form.regression')}
        extra={
          <button
            className="btn sm"
            onClick={() => mutate((f) => void f.regression.push({ metric: 'p95_ms', kind: 'max_increase_pct', value: '20' }))}
          >
            <Icon name="plus" size={12} /> {t('form.addRule')}
          </button>
        }
      >
        {form.regression.length === 0 ? (
          <div className="hint">{t('form.noRegression')}</div>
        ) : (
          <table className="t editable">
            <thead>
              <tr>
                <th>{t('form.colMetric')}</th>
                <th>{t('form.colLimit')}</th>
                <th style={{ width: 160 }}>{t('form.colValue')}</th>
                <th style={{ width: 40 }} />
              </tr>
            </thead>
            <tbody>
              {form.regression.map((r, i) => (
                <tr key={i}>
                  <td>
                    <select
                      className="input mono"
                      value={r.metric}
                      onChange={(e) => mutate((f) => void (f.regression[i].metric = e.target.value))}
                    >
                      {!REGRESSION_METRICS.includes(r.metric) && <option value={r.metric}>{r.metric || '—'}</option>}
                      {REGRESSION_METRICS.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <select
                      className="input"
                      value={r.kind}
                      onChange={(e) => mutate((f) => void (f.regression[i].kind = e.target.value as RegressionKind))}
                    >
                      {regressionKinds().map((k) => (
                        <option key={k.value} value={k.value}>
                          {k.label}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <input
                      className="input num"
                      type="number"
                      step="any"
                      min={0}
                      value={r.value}
                      onChange={(e) => mutate((f) => void (f.regression[i].value = e.target.value))}
                    />
                  </td>
                  <td>
                    <button
                      className="btn ghost icon sm"
                      onClick={() => mutate((f) => void f.regression.splice(i, 1))}
                      aria-label={t('form.removeRule')}
                    >
                      <Icon name="x" size={14} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
    </div>
  );
}

function StepCard({ index, step, count, mutate }: { index: number; step: FormStep; count: number; mutate: Mutator }) {
  const { t } = useTranslation(['tests', 'common']);
  const m: StepMutator = (fn) => mutate((f) => fn(f.steps[index]));
  const move = (d: number) =>
    mutate((f) => {
      const j = index + d;
      if (j < 0 || j >= f.steps.length) return;
      [f.steps[index], f.steps[j]] = [f.steps[j], f.steps[index]];
    });
  return (
    <StepEditor
      step={step}
      m={m}
      label={`#${index + 1}`}
      controls={
        <>
          <button
            className="btn ghost icon sm"
            onClick={() => move(-1)}
            disabled={index === 0}
            title={t('form.moveUp')}
            aria-label={t('form.moveUp')}
          >
            <Icon name="up" size={14} />
          </button>
          <button
            className="btn ghost icon sm"
            onClick={() => move(1)}
            disabled={index === count - 1}
            title={t('form.moveDown')}
            aria-label={t('form.moveDown')}
          >
            <Icon name="down" size={14} />
          </button>
          <button
            className="btn ghost icon sm danger"
            onClick={() => mutate((f) => void f.steps.splice(index, 1))}
            title={t('form.removeStep')}
            aria-label={t('form.removeStep')}
          >
            <Icon name="trash" size={14} />
          </button>
        </>
      }
    />
  );
}

type StepMutator = (fn: (s: FormStep) => void) => void;

/**
 * Editor for one step (also used for the auth login request). httpOnly
 * hides the WebSocket option; nameOptional allows an empty name.
 */
export function StepEditor({
  step,
  m,
  label,
  controls,
  httpOnly,
  nameOptional,
}: {
  step: FormStep;
  m: StepMutator;
  label: string;
  controls?: ReactNode;
  httpOnly?: boolean;
  nameOptional?: boolean;
}) {
  const { t } = useTranslation(['tests', 'common']);
  const isWS = step.type === 'ws';
  const showBody = !isWS && (!['GET', 'HEAD'].includes(step.method) || step.body !== '');
  const pathOk = /^(\/|\{\{)/.test(step.path) || /^(https?|wss?):\/\//i.test(step.path);
  const extractSources = isWS ? EXTRACT_SOURCES.filter((x) => x !== 'header') : EXTRACT_SOURCES;

  return (
    <div className="step-card">
      <div className="step-head">
        <span className="step-index">{label}</span>
        <input
          className="input"
          style={{ maxWidth: 260, fontWeight: 600 }}
          value={step.name}
          placeholder={nameOptional ? t('form.nameOptional') : t('form.stepName')}
          onChange={(e) => m((s) => void (s.name = e.target.value))}
        />
        <span className={`method ${isWS ? 'WS' : step.method}`}>{isWS ? 'WS' : step.method}</span>
        <span className="mono muted" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {step.path}
        </span>
        <span className="grow" />
        {controls}
      </div>
      <div className="step-body">
        <div className="form-grid">
          <div className="field span-2">
            <label>{t('form.method')}</label>
            <select
              className="input mono"
              value={isWS ? 'WS' : step.method}
              onChange={(e) =>
                m((s) => {
                  if (e.target.value === 'WS') {
                    s.type = 'ws';
                    s.method = '';
                  } else {
                    s.type = 'http';
                    s.method = e.target.value;
                  }
                })
              }
            >
              {METHODS.map((x) => (
                <option key={x}>{x}</option>
              ))}
              {!httpOnly && <option value="WS">{t('form.wsOption')}</option>}
            </select>
          </div>
          <div className="field span-8">
            <label>{t('form.path')}</label>
            <input
              className={`input mono ${pathOk ? '' : 'invalid'}`}
              value={step.path}
              placeholder={isWS ? '/ws?token={{token}}' : '/resource/{{id}}'}
              onChange={(e) => m((s) => void (s.path = e.target.value))}
            />
          </div>
          <div className="field span-2">
            <label>{t('form.thinkTime')}</label>
            <input
              className={`input mono ${thinkOk(step.think_time) ? '' : 'invalid'}`}
              value={step.think_time}
              placeholder="0s"
              title={t('form.thinkTimeHelp')}
              onChange={(e) => m((s) => void (s.think_time = e.target.value))}
            />
          </div>
        </div>

        <div className="sub-block">
          <div className="label">{t('form.headers')}</div>
          <KVEditor rows={step.headers} onChange={(rows) => m((s) => void (s.headers = rows))} />
        </div>

        {showBody ? (
          <div className="sub-block">
            <div className="label">{t('form.body')}</div>
            <textarea
              className="input"
              rows={Math.min(8, Math.max(3, step.body.split('\n').length))}
              value={step.body}
              placeholder='{"key": "{{var}}"}'
              onChange={(e) => m((s) => void (s.body = e.target.value))}
            />
          </div>
        ) : null}

        {isWS ? <WSBlock step={step} m={m} /> : null}

        <div className="sub-block">
          <div className="label">
            {isWS ? t('form.extractWs') : t('form.extract')}
            <button
              className="btn sm ghost"
              onClick={() => m((s) => void s.extract.push({ var: '', from: 'json', expr: '' }))}
            >
              <Icon name="plus" size={12} /> {t('common:actions.add')}
            </button>
          </div>
          {step.extract.map((x, j) => (
            <div className="row" key={j} style={{ marginBottom: 6 }}>
              <input
                className="input mono"
                style={{ flex: '0 0 22%' }}
                placeholder={t('form.variable')}
                value={x.var}
                onChange={(e) => m((s) => void (s.extract[j].var = e.target.value))}
              />
              <select
                className="input"
                style={{ flex: '0 0 110px' }}
                value={x.from}
                onChange={(e) => m((s) => void (s.extract[j].from = e.target.value as ExtractSource))}
              >
                {extractSources.map((o) => (
                  <option key={o}>{o}</option>
                ))}
              </select>
              <input
                className="input mono"
                placeholder={x.from === 'json' ? 'data.items[0].id' : x.from === 'header' ? 'X-Request-Id' : 'token=(\\w+)'}
                value={x.expr}
                onChange={(e) => m((s) => void (s.extract[j].expr = e.target.value))}
              />
              <button
                className="btn ghost icon sm"
                onClick={() => m((s) => void s.extract.splice(j, 1))}
                aria-label={t('common:actions.remove')}
              >
                <Icon name="x" size={14} />
              </button>
            </div>
          ))}
        </div>

        {isWS ? null : (
          <div className="sub-block">
            <div className="label">
              {t('form.assertions')}
              <button
                className="btn sm ghost"
                onClick={() => m((s) => void s.assert.push({ type: 'status', expr: '', op: 'eq', value: '200' }))}
              >
                <Icon name="plus" size={12} /> {t('common:actions.add')}
              </button>
            </div>
            {step.assert.map((a, j) => (
              <div className="row" key={j} style={{ marginBottom: 6 }}>
                <select
                  className="input"
                  style={{ flex: '0 0 130px' }}
                  value={a.type}
                  onChange={(e) =>
                    m((s) => {
                      const at = e.target.value as AssertType;
                      s.assert[j].type = at;
                      if (!ASSERT_OPS[at].includes(s.assert[j].op)) s.assert[j].op = ASSERT_OPS[at][0];
                    })
                  }
                >
                  {ASSERT_TYPES.map((o) => (
                    <option key={o}>{o}</option>
                  ))}
                </select>
                {a.type === 'json' ? (
                  <input
                    className="input mono"
                    style={{ flex: '0 0 26%' }}
                    placeholder={t('form.jsonPath')}
                    value={a.expr}
                    onChange={(e) => m((s) => void (s.assert[j].expr = e.target.value))}
                  />
                ) : null}
                <select
                  className="input"
                  style={{ flex: '0 0 96px' }}
                  value={a.op}
                  onChange={(e) => m((s) => void (s.assert[j].op = e.target.value))}
                >
                  {!ASSERT_OPS[a.type].includes(a.op) && <option value={a.op}>{a.op}</option>}
                  {ASSERT_OPS[a.type].map((o) => (
                    <option key={o} value={o}>
                      {OP_SYMBOL[o]} {o}
                    </option>
                  ))}
                </select>
                <input
                  className="input mono"
                  placeholder={a.type === 'status' ? '200' : a.type === 'duration' ? '200ms' : t('form.value')}
                  value={a.value}
                  onChange={(e) => m((s) => void (s.assert[j].value = e.target.value))}
                />
                <button
                  className="btn ghost icon sm"
                  onClick={() => m((s) => void s.assert.splice(j, 1))}
                  aria-label={t('common:actions.remove')}
                >
                  <Icon name="x" size={14} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** Settings of a WebSocket step: hold, pings and the message exchange. */
function WSBlock({ step, m }: { step: FormStep; m: StepMutator }) {
  const { t } = useTranslation(['tests', 'common']);
  const ws = step.ws;
  return (
    <div className="sub-block">
      <div className="form-grid">
        <div className="field span-3">
          <label>{t('form.hold')}</label>
          <input
            className={`input mono ${durOk(ws.hold) ? '' : 'invalid'}`}
            value={ws.hold}
            placeholder="0s"
            title={t('form.holdTitle')}
            onChange={(e) => m((s) => void (s.ws.hold = e.target.value))}
          />
        </div>
        <div className="field span-3">
          <label>{t('form.pingEvery')}</label>
          <input
            className={`input mono ${durOk(ws.ping_every) ? '' : 'invalid'}`}
            value={ws.ping_every}
            placeholder={t('form.off')}
            onChange={(e) => m((s) => void (s.ws.ping_every = e.target.value))}
          />
        </div>
        <div className="field span-6">
          <label>{t('form.pingMessage')}</label>
          <input
            className="input mono"
            value={ws.ping_message}
            placeholder={t('form.pingMessagePlaceholder')}
            onChange={(e) => m((s) => void (s.ws.ping_message = e.target.value))}
          />
        </div>
      </div>
      <div className="label" style={{ marginTop: 8 }}>
        {t('form.messages')}
        <button
          className="btn sm ghost"
          onClick={() => m((s) => void s.ws.messages.push({ send: '', expect: '', timeout: '' }))}
        >
          <Icon name="plus" size={12} /> {t('common:actions.add')}
        </button>
      </div>
      {ws.messages.map((msg, j) => (
        <div className="row" key={j} style={{ marginBottom: 6 }}>
          <input
            className="input mono"
            placeholder={t('form.sendPlaceholder')}
            value={msg.send}
            onChange={(e) => m((s) => void (s.ws.messages[j].send = e.target.value))}
          />
          <input
            className="input mono"
            style={{ flex: '0 0 26%' }}
            placeholder={t('form.expectPlaceholder')}
            value={msg.expect}
            onChange={(e) => m((s) => void (s.ws.messages[j].expect = e.target.value))}
          />
          <input
            className={`input mono ${durOk(msg.timeout) ? '' : 'invalid'}`}
            style={{ flex: '0 0 90px' }}
            placeholder={t('form.timeoutPlaceholder')}
            value={msg.timeout}
            onChange={(e) => m((s) => void (s.ws.messages[j].timeout = e.target.value))}
          />
          <button
            className="btn ghost icon sm"
            onClick={() => m((s) => void s.ws.messages.splice(j, 1))}
            aria-label={t('common:actions.remove')}
          >
            <Icon name="x" size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}

/** Sticky in-page navigation for the long advanced form. */
function SectionNav({ items }: { items: { id: string; label: string; meta?: string }[] }) {
  const { t } = useTranslation(['tests', 'common']);
  const [active, setActive] = useState(items[0]?.id ?? '');
  useEffect(() => {
    const on = () => {
      let cur = items[0]?.id ?? '';
      for (const it of items) {
        const el = document.getElementById(it.id);
        if (el && el.getBoundingClientRect().top < 140) cur = it.id;
      }
      setActive(cur);
    };
    on();
    window.addEventListener('scroll', on, { passive: true });
    return () => window.removeEventListener('scroll', on);
    // ids are static; only labels change with the form
  }, []);
  return (
    <nav className="section-nav" aria-label={t('form.sections')}>
      {items.map((it) => (
        <button
          key={it.id}
          className={active === it.id ? 'on' : ''}
          onClick={() => {
            const el = document.getElementById(it.id);
            if (el) window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 56, behavior: 'smooth' });
          }}
        >
          {it.label}
          {it.meta !== undefined && <span className="sn-meta">{it.meta}</span>}
        </button>
      ))}
    </nav>
  );
}

/**
 * The auth profile dropdown (GET /api/auth-profiles needs only read scope).
 * A name that is not in the list stays selectable and is flagged; when the
 * list cannot be loaded the name is a plain text field.
 */
function ProfilePicker({ value, onChange }: { value: string; onChange: (name: string) => void }) {
  const { t } = useTranslation(['tests', 'settings']);
  const profiles = useAsync(() => api.listAuthProfiles(), []);
  const list = sortedByName(profiles.data ?? []);
  const known = list.find((p) => p.name === value.trim());
  const failed = profiles.error != null && !profiles.data;
  const vars = known ? profileVars(known) : [];
  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="field">
        <label htmlFor="auth-profile">{t('settings:authProfiles.editor.pick')}</label>
        {failed ? (
          <input
            id="auth-profile"
            className="input mono"
            spellCheck={false}
            value={value}
            onChange={(e) => onChange(e.target.value)}
          />
        ) : (
          <select id="auth-profile" className="input mono" value={value} onChange={(e) => onChange(e.target.value)}>
            <option value="">{t('settings:authProfiles.editor.choose')}</option>
            {value && !known && profiles.data && <option value={value}>{t('settings:authProfiles.editor.missing', { name: value })}</option>}
            {list.map((p) => (
              <option key={p.id} value={p.name}>
                {p.name}
              </option>
            ))}
          </select>
        )}
      </div>
      {failed && <div className="alert warn">{t('settings:authProfiles.editor.loadFailed')}</div>}
      {profiles.data && list.length === 0 && <div className="alert warn">{t('settings:authProfiles.editor.none')}</div>}
      {profiles.data && value.trim() !== '' && !known && (
        <div className="alert warn">{t('settings:authProfiles.editor.notFound', { name: value.trim() })}</div>
      )}
      {known && (
        <div className="hint">
          {vars.length > 0 ? (
            <>
              {t('settings:authProfiles.editor.vars')}{' '}
              {vars.map((v, i) => (
                <span key={v}>
                  {i > 0 ? ', ' : ''}
                  <code>{`{{${v}}}`}</code>
                </span>
              ))}
            </>
          ) : (
            t('settings:authProfiles.editor.noVars')
          )}
        </div>
      )}
      <div className="hint">
        <Trans t={t} i18nKey="settings:authProfiles.editor.hint" values={{ example: '{{token}}' }} />
      </div>
    </div>
  );
}

const AUTH_TYPES_SHOWN = ['none', 'login', 'bearer', 'basic', 'profile'] as const;

/** The `auth:` block: how iterations authenticate (types.go Auth). */
function AuthSection({ auth, mutate, dataEnabled }: { auth: FormAuth; mutate: Mutator; dataEnabled: boolean }) {
  const { t } = useTranslation(['tests', 'common', 'settings']);
  const ma = (fn: (a: FormAuth) => void) => mutate((f) => fn(f.auth));
  const preview = authHeaderPreview(auth);
  // {{env.KEY}} comes from the environment, not from the CSV file.
  const loginVars =
    auth.type === 'login'
      ? [...auth.login.body.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)].map((x) => x[1]).filter((v) => !v.startsWith('env.'))
      : [];
  return (
    <Section
      id="sec-auth"
      title={t('form.authentication')}
      extra={
        <div className="segmented" role="radiogroup" aria-label={t('form.authType')}>
          {AUTH_TYPES_SHOWN.map((ty) => (
            <button
              key={ty}
              className={auth.type === ty ? 'on' : ''}
              role="radio"
              aria-checked={auth.type === ty}
              onClick={() =>
                ma((a) => {
                  a.type = ty;
                  if (ty === 'login' && !a.login.path) a.login = defaultLoginStep();
                })
              }
            >
              {t(`form.authKind.${ty}`)}
            </button>
          ))}
        </div>
      }
    >
      {auth.type === 'none' ? (
        <div className="hint">
          <Trans t={t} i18nKey="form.authNoneHint" components={{ b: <strong /> }} />
        </div>
      ) : (
        <div className="stack" style={{ gap: 12 }}>
          {auth.type === 'login' && (
            <>
              <div className="form-grid">
                <div className="field span-6">
                  <label>{t('form.scope')}</label>
                  <select
                    className="input"
                    value={auth.scope || 'per_user'}
                    onChange={(e) => ma((a) => void (a.scope = e.target.value as FormAuth['scope']))}
                  >
                    <option value="per_user">{t('form.scopePerUser')}</option>
                    <option value="shared">{t('form.scopeShared')}</option>
                  </select>
                </div>
                <div className="field span-3">
                  <label>{t('form.refresh')}</label>
                  <input
                    className={`input mono ${durOk(auth.refresh) ? '' : 'invalid'}`}
                    placeholder={t('form.never')}
                    value={auth.refresh}
                    title={t('form.refreshTitle')}
                    onChange={(e) => ma((a) => void (a.refresh = e.target.value))}
                  />
                </div>
                <div className="hint span-3" style={{ alignSelf: 'end', paddingBottom: 6 }}>
                  {t('form.refreshHint')}
                </div>
              </div>
              <StepEditor
                step={auth.login}
                m={(fn) => ma((a) => fn(a.login))}
                label="login"
                httpOnly
                nameOptional
              />
              {auth.login.extract.length === 0 && auth.inject && (
                <div className="alert warn">
                  {t('form.loginNeedsExtract')}
                </div>
              )}
              {loginVars.length > 0 && !dataEnabled && (
                <div className="alert warn">
                  <Trans
                    t={t}
                    i18nKey="form.loginNeedsCsv"
                    values={{ example: `{{${loginVars[0]}}}` }}
                    components={{ code: <code /> }}
                  />
                </div>
              )}
            </>
          )}
          {auth.type === 'profile' && <ProfilePicker value={auth.profile} onChange={(name) => ma((a) => void (a.profile = name))} />}
          {auth.type === 'bearer' && (
            <div className="field">
              <label>{t('form.token')}</label>
              <input
                className="input mono"
                placeholder={t('form.tokenPlaceholder', { example: '{{api_key}}' })}
                value={auth.token}
                onChange={(e) => ma((a) => void (a.token = e.target.value))}
              />
            </div>
          )}
          {auth.type === 'basic' && (
            <div className="form-grid">
              <div className="field span-6">
                <label>{t('form.username')}</label>
                <input
                  className="input mono"
                  placeholder="{{user}}"
                  value={auth.username}
                  onChange={(e) => ma((a) => void (a.username = e.target.value))}
                />
              </div>
              <div className="field span-6">
                <label>{t('form.password')}</label>
                <input
                  className="input mono"
                  placeholder="{{pass}}"
                  value={auth.password}
                  onChange={(e) => ma((a) => void (a.password = e.target.value))}
                />
              </div>
            </div>
          )}
          <div className="form-grid">
            <div className="field span-4">
              <label>{t('form.header')}</label>
              <input
                className="input mono"
                placeholder="Authorization"
                value={auth.header}
                onChange={(e) => ma((a) => void (a.header = e.target.value))}
              />
            </div>
            {auth.type !== 'basic' && (
              <div className="field span-5">
                <label>{t('form.valueTemplate')}</label>
                <input
                  className="input mono"
                  placeholder={auth.type === 'bearer' ? 'Bearer <token>' : 'Bearer {{token}}'}
                  value={auth.value}
                  onChange={(e) => ma((a) => void (a.value = e.target.value))}
                />
                {auth.type === 'profile' && <div className="hint">{t('settings:authProfiles.editor.valueHint')}</div>}
              </div>
            )}
            {(auth.type !== 'profile' || auth.value.trim() !== '' || !auth.inject) && (
              <div className="span-3" style={{ alignSelf: 'end', paddingBottom: 7 }}>
                <label className="checkbox" title={t('form.injectTitle')}>
                  <input type="checkbox" checked={auth.inject} onChange={(e) => ma((a) => void (a.inject = e.target.checked))} />
                  {t('form.inject')}
                </label>
              </div>
            )}
          </div>
          {preview && (
            <div className="auth-preview">
              <span className="label" style={{ margin: 0 }}>
                {auth.inject ? t('form.sentWithEvery') : t('form.notInjected')}
              </span>
              <code>
                {preview.header}: {preview.value}
              </code>
              {!auth.inject && auth.type === 'login' && (
                <span className="hint">{t('form.useExtracted', { example: '{{token}}' })}</span>
              )}
            </div>
          )}
        </div>
      )}
    </Section>
  );
}
