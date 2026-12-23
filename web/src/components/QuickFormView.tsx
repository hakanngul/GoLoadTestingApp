import type { ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import type { FileInfo } from '../api/types';
import { fmtBytes, fmtSeconds } from '../lib/format';
import {
  DUR_UNITS,
  QUICK_METHODS,
  TOKEN_PATH_PICKS,
  durSeconds,
  quickIssues,
  splitUrl,
  templateVars,
  type CredMode,
  type Dur,
  type DurUnit,
  type QuickAuthType,
  type QuickForm,
  type QuickMethod,
} from '../lib/quick';
import { stagesToProfile, type ScenarioForm } from '../lib/scenario';
import { ProfileChart } from './charts';
import { EnvUrlChips } from './EnvUrlChips';
import { TestNameFields } from './TestNameFields';
import { KVEditor } from './KVEditor';
import { FieldErr, Icon } from './ui';

type QMutator = (fn: (q: QuickForm) => void) => void;

function Card({ title, sub, extra, children }: { title: string; sub?: string; extra?: ReactNode; children: ReactNode }) {
  return (
    <div className="card quick-card">
      <div className="card-head">
        <h2>{title}</h2>
        {sub && <span className="muted" style={{ fontSize: 12 }}>{sub}</span>}
        <span className="spacer" />
        {extra}
      </div>
      <div className="card-body">{children}</div>
    </div>
  );
}

function DurInput({
  value,
  onChange,
  placeholder,
  disabled,
  ariaLabel,
}: {
  value: Dur;
  onChange: (d: Dur) => void;
  placeholder?: string;
  disabled?: boolean;
  ariaLabel: string;
}) {
  const { t } = useTranslation(['tests', 'common']);
  const bad = value.value.trim() !== '' && !(Number(value.value) >= 0);
  return (
    <div className="dur-input">
      <input
        className={`input num ${bad ? 'invalid' : ''}`}
        type="number"
        min={0}
        step="any"
        aria-label={ariaLabel}
        placeholder={placeholder}
        disabled={disabled}
        value={value.value}
        onChange={(e) => onChange({ ...value, value: e.target.value })}
      />
      <select
        className="input"
        aria-label={t('quick.unitOf', { label: ariaLabel })}
        disabled={disabled}
        value={value.unit}
        onChange={(e) => onChange({ ...value, unit: e.target.value as DurUnit })}
      >
        {DUR_UNITS.map((u) => (
          <option key={u} value={u}>
            {t(`quick.unit.${u}`)}
          </option>
        ))}
      </select>
    </div>
  );
}


/** Shows what a login response must look like for a dot path, e.g. data.token. */
function exampleResponse(path: string): string {
  const parts = path.trim().split('.').filter(Boolean);
  if (parts.length === 0 || parts.some((p) => !/^[\w-]+$/.test(p))) return '';
  let out = '"eyJhbGciOi…"';
  for (let i = parts.length - 1; i >= 0; i--) out = `{"${parts[i]}": ${out}}`;
  return out;
}

export function QuickFormView({
  quick,
  set,
  form,
  files,
  saved,
  onShowFiles,
}: {
  quick: QuickForm;
  set: QMutator;
  /** The generated full form (for the profile preview). */
  form: ScenarioForm;
  files: FileInfo[];
  /** False for a new, unsaved test (files can be attached after saving). */
  saved: boolean;
  onShowFiles: () => void;
}) {
  const { t } = useTranslation(['tests', 'common']);
  const issues = quickIssues(quick);
  const split = splitUrl(quick.url, form.target.base_url);
  const unit = quick.mode === 'vus' ? 'VUs' : 'req/s';
  const profile = stagesToProfile(form.load.stages);
  const a = quick.auth;
  const csvVars = a.type === 'login' && a.credMode === 'csv' ? templateVars(a.bodyTemplate) : [];
  const needsCsv = csvVars.length > 0;
  const csvFile = files.find((f) => f.name === a.csvFile.trim());
  const host = split.ok ? split.base.replace(/\/+$/, '') : 'https://your-host';
  const totalS = [quick.rampUp, quick.hold, ...(quick.rampDownOn ? [quick.rampDown] : [])]
    .map(durSeconds)
    .reduce((x, y) => x + (Number.isFinite(y) ? y : 0), 0);

  return (
    <div className="stack quick-form" style={{ gap: 12 }}>
      {/* ---------------- request ---------------- */}
      <Card title={t('quick.request')} sub={t('quick.requestSub')}>
        <div className="form-grid">
          <div className="field span-12">
            <TestNameFields
              idPrefix="q-name"
              value={quick.name}
              namePlaceholder={t('quick.testNamePlaceholder')}
              onChange={(v) => set((q) => void (q.name = v))}
            />
          </div>
          <div className="field span-2">
            <label htmlFor="q-method">{t('quick.method')}</label>
            <select
              id="q-method"
              className="input mono"
              value={quick.method}
              onChange={(e) => set((q) => void (q.method = e.target.value as QuickMethod))}
            >
              {QUICK_METHODS.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </div>
          <div className="field span-10">
            <label htmlFor="q-url">URL</label>
            <input
              id="q-url"
              className={`input mono ${issues.url ? 'invalid' : ''}`}
              placeholder="https://api.example.com/v1/products?page=1"
              value={quick.url}
              autoFocus={!quick.url}
              onChange={(e) => set((q) => void (q.url = e.target.value))}
            />
            {issues.url ? (
              <FieldErr msg={issues.url} />
            ) : split.ok && quick.url.trim() ? (
              <div className="hint url-split">
                <Trans
                  t={t}
                  i18nKey="quick.urlSplit"
                  values={{ host: split.base, path: split.path }}
                  components={{ code: <code /> }}
                />
              </div>
            ) : (
              <div className="hint">{t('quick.urlHint', { vars: '{{variables}}' })}</div>
            )}
            <EnvUrlChips value={quick.url} onPick={(url) => set((q) => void (q.url = url))} />
          </div>
          {quick.method !== 'GET' && (
            <div className="field span-12">
              <label htmlFor="q-body">
                {t('quick.jsonBody')} <span className="label-opt">{t('common:misc.optional')}</span>
              </label>
              <textarea
                id="q-body"
                className={`input mono ${issues.body ? 'invalid' : ''}`}
                rows={Math.min(8, Math.max(3, quick.body.split('\n').length))}
                placeholder='{"name": "Widget", "price": 9.5}'
                value={quick.body}
                onChange={(e) => set((q) => void (q.body = e.target.value))}
              />
              {issues.body ? (
                <FieldErr msg={issues.body} />
              ) : (
                <div className="hint">
                  <Trans t={t} i18nKey="quick.bodyHint" components={{ code: <code /> }} />
                </div>
              )}
            </div>
          )}
        </div>
        <details className="quick-more" open={quick.headers.length > 0 ? true : undefined}>
          <summary>
            {t('quick.headers')} <span className="muted">({quick.headers.length})</span>
            <span className="hint" style={{ fontWeight: 400 }}>
              — {t('quick.headersHint')}
            </span>
          </summary>
          <div style={{ paddingTop: 8 }}>
            <KVEditor rows={quick.headers} onChange={(rows) => set((q) => void (q.headers = rows))} />
          </div>
        </details>
      </Card>

      {/* ---------------- load ---------------- */}
      <Card
        title={t('quick.load')}
        extra={
          <div className="segmented" role="radiogroup" aria-label={t('quick.loadType')}>
            {(
              [
                ['vus', t('quick.modeVus')],
                ['rps', t('quick.modeRps')],
              ] as const
            ).map(([m, label]) => (
              <button
                key={m}
                role="radio"
                aria-checked={quick.mode === m}
                className={quick.mode === m ? 'on' : ''}
                onClick={() => set((q) => void (q.mode = m))}
              >
                {label}
              </button>
            ))}
          </div>
        }
      >
        <div className="quick-load">
          <div className="quick-load-fields">
            <div className="field">
              <label htmlFor="q-target">{quick.mode === 'vus' ? t('quick.modeVus') : t('quick.modeRps')}</label>
              <div className="row" style={{ gap: 6 }}>
                <input
                  id="q-target"
                  className={`input num ${issues.target ? 'invalid' : ''}`}
                  type="number"
                  min={1}
                  style={{ width: 110 }}
                  value={quick.target}
                  onChange={(e) => set((q) => void (q.target = e.target.value))}
                />
                <span className="muted">{unit}</span>
              </div>
              <div className="hint">
                {quick.mode === 'vus' ? t('quick.hintVus') : t('quick.hintRps')}
              </div>
            </div>
            <div className="field">
              <label>{t('quick.rampUp')}</label>
              <DurInput ariaLabel={t('quick.rampUp')} value={quick.rampUp} onChange={(d) => set((q) => void (q.rampUp = d))} />
            </div>
            <div className="field">
              <label>{t('quick.hold')}</label>
              <DurInput ariaLabel={t('quick.hold')} value={quick.hold} onChange={(d) => set((q) => void (q.hold = d))} />
            </div>
            <div className="field">
              <label className="checkbox label-check">
                <input
                  type="checkbox"
                  checked={quick.rampDownOn}
                  onChange={(e) => set((q) => void (q.rampDownOn = e.target.checked))}
                />
                {t('quick.rampDown')}
              </label>
              <DurInput
                ariaLabel={t('quick.rampDown')}
                disabled={!quick.rampDownOn}
                value={quick.rampDown}
                onChange={(d) => set((q) => void (q.rampDown = d))}
              />
            </div>
          </div>
          <div className="quick-preview">
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 2 }}>
              <span className="label" style={{ margin: 0 }}>
                {t('quick.preview')}
              </span>
              <span className="muted num" style={{ fontSize: 12 }}>
                {t('quick.peak', { peak: profile.peak, unit, time: fmtSeconds(totalS) })}
              </span>
            </div>
            <ProfileChart points={profile.points} unit={unit} height={150} />
          </div>
        </div>
      </Card>

      {/* ---------------- thresholds ---------------- */}
      <Card title={t('quick.thresholds')} sub={t('quick.thresholdsSub')}>
        <div className="criteria">
          <label className="criterion">
            <input type="checkbox" checked={quick.checkStatus} onChange={(e) => set((q) => void (q.checkStatus = e.target.checked))} />
            <span>{t('quick.statusIs')}</span>
            <input
              className="input num"
              style={{ width: 80 }}
              disabled={!quick.checkStatus}
              value={quick.status}
              aria-label={t('quick.expectedStatus')}
              onChange={(e) => set((q) => void (q.status = e.target.value))}
            />
            <span className="hint">{t('quick.otherStatuses')}</span>
          </label>
          <label className="criterion">
            <input type="checkbox" checked={quick.checkP95} onChange={(e) => set((q) => void (q.checkP95 = e.target.checked))} />
            <span>{t('quick.p95Faster')}</span>
            <input
              className="input num"
              type="number"
              min={0}
              style={{ width: 90 }}
              disabled={!quick.checkP95}
              value={quick.p95Ms}
              aria-label={t('quick.p95Limit')}
              onChange={(e) => set((q) => void (q.p95Ms = e.target.value))}
            />
            <span className="muted">ms</span>
          </label>
          <label className="criterion">
            <input type="checkbox" checked={quick.checkErrors} onChange={(e) => set((q) => void (q.checkErrors = e.target.checked))} />
            <span>{t('quick.errorBelow')}</span>
            <input
              className="input num"
              type="number"
              min={0}
              max={100}
              step="any"
              style={{ width: 90 }}
              disabled={!quick.checkErrors}
              value={quick.errorPct}
              aria-label={t('quick.errorLimit')}
              onChange={(e) => set((q) => void (q.errorPct = e.target.value))}
            />
            <span className="muted">%</span>
          </label>
        </div>
      </Card>

      {/* ---------------- auth ---------------- */}
      <Card
        title={t('quick.authentication')}
        sub={a.type === 'none' ? t('common:misc.optional') : undefined}
        extra={
          <div className="segmented" role="radiogroup" aria-label={t('quick.authentication')}>
            {(
              [
                ['none', t('quick.authNone')],
                ['bearer', t('quick.authBearer')],
                ['login', t('quick.authLogin')],
              ] as [QuickAuthType, string][]
            ).map(([ty, label]) => (
              <button
                key={ty}
                role="radio"
                aria-checked={a.type === ty}
                className={a.type === ty ? 'on' : ''}
                onClick={() => set((q) => void (q.auth.type = ty))}
              >
                {label}
              </button>
            ))}
          </div>
        }
      >
        {a.type === 'none' && (
          <div className="hint">
            <Trans t={t} i18nKey="quick.authNoneHint" components={{ b: <strong /> }} />
          </div>
        )}

        {a.type === 'bearer' && (
          <div className="stack" style={{ gap: 10 }}>
            <div className="field">
              <label htmlFor="q-token">{t('quick.token')}</label>
              <input
                id="q-token"
                className="input mono"
                placeholder="eyJhbGciOiJIUzI1NiIs…"
                value={a.token}
                onChange={(e) => set((q) => void (q.auth.token = e.target.value))}
              />
            </div>
            <HeaderPreview value={`Bearer ${a.token ? (a.token.length > 24 ? a.token.slice(0, 24) + '…' : a.token) : '<token>'}`} />
          </div>
        )}

        {a.type === 'login' && (
          <div className="stack" style={{ gap: 14 }}>
            <div className="form-grid">
              <div className="field span-2">
                <label htmlFor="q-login-method">{t('quick.method')}</label>
                <select
                  id="q-login-method"
                  className="input mono"
                  value={a.loginMethod}
                  onChange={(e) => set((q) => void (q.auth.loginMethod = e.target.value as 'POST' | 'PUT'))}
                >
                  <option>POST</option>
                  <option>PUT</option>
                </select>
              </div>
              <div className="field span-10">
                <label htmlFor="q-login-path">{t('quick.loginUrl')}</label>
                <div className={`input-addon ${issues.loginPath ? 'invalid' : ''}`}>
                  <span className="addon mono" title={t('quick.sameHost')}>
                    {host}
                  </span>
                  <input
                    id="q-login-path"
                    className="input mono"
                    placeholder="/api/login"
                    value={a.loginPath}
                    onChange={(e) => set((q) => void (q.auth.loginPath = e.target.value))}
                  />
                </div>
                <FieldErr msg={issues.loginPath} />
              </div>
            </div>

            <div className="field">
              <label>{t('quick.credentials')}</label>
              <div className="choice-row">
                {(
                  [
                    ['csv', t('quick.credCsv'), t('quick.credCsvDesc')],
                    ['fixed', t('quick.credFixed'), t('quick.credFixedDesc')],
                  ] as [CredMode, string, string][]
                ).map(([m, title, desc]) => (
                  <button
                    key={m}
                    className={`choice ${a.credMode === m ? 'on' : ''}`}
                    role="radio"
                    aria-checked={a.credMode === m}
                    onClick={() =>
                      set((q) => {
                        q.auth.credMode = m;
                        q.auth.scope = m === 'fixed' ? 'shared' : 'per_user';
                      })
                    }
                  >
                    <span className="choice-dot" />
                    <span>
                      <strong>{title}</strong>
                      <span className="hint">{desc}</span>
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {a.credMode === 'csv' ? (
              <div className="form-grid">
                <div className="field span-7">
                  <label htmlFor="q-login-body">{t('quick.loginBody')}</label>
                  <textarea
                    id="q-login-body"
                    className={`input mono ${issues.loginBody ? 'invalid' : ''}`}
                    rows={3}
                    value={a.bodyTemplate}
                    onChange={(e) => set((q) => void (q.auth.bodyTemplate = e.target.value))}
                  />
                  {issues.loginBody ? (
                    <FieldErr msg={issues.loginBody} />
                  ) : (
                    <div className="hint">
                      {csvVars.length ? (
                        <>
                          {csvVars.map((v, i) => (
                            <span key={v}>
                              {i > 0 && ', '}
                              <code>{`{{${v}}}`}</code>
                            </span>
                          ))}{' '}
                          {t('quick.filledFromCsv', { count: csvVars.length })}
                        </>
                      ) : (
                        t('quick.noVariables', { vars: '{{variables}}' })
                      )}
                    </div>
                  )}
                </div>
                <div className="field span-5">
                  <label htmlFor="q-csv">{t('quick.usersFile')}</label>
                  <input
                    id="q-csv"
                    className={`input mono ${issues.csv ? 'invalid' : ''}`}
                    value={a.csvFile}
                    disabled={!needsCsv}
                    placeholder="users.csv"
                    onChange={(e) => set((q) => void (q.auth.csvFile = e.target.value))}
                  />
                  <FieldErr msg={issues.csv} />
                  {needsCsv && (
                    <div className={`csv-hint ${csvFile ? 'ok' : ''}`}>
                      <Icon name={csvFile ? 'check' : 'file'} size={14} />
                      <div>
                        {csvFile ? (
                          <>
                            <Trans
                              t={t}
                              i18nKey="quick.csvAttached"
                              values={{ name: csvFile.name, size: fmtBytes(csvFile.size) }}
                              components={{ mono: <strong className="mono" /> }}
                            />
                          </>
                        ) : saved ? (
                          <>
                            <Trans
                              t={t}
                              i18nKey="quick.csvUpload"
                              values={{ name: a.csvFile || 'users.csv' }}
                              components={{
                                mono: <strong className="mono" />,
                                files: <button className="linklike" onClick={onShowFiles} />,
                              }}
                            />
                          </>
                        ) : (
                          <>
                            <Trans
                              t={t}
                              i18nKey="quick.csvCreateUpload"
                              values={{ name: a.csvFile || 'users.csv' }}
                              components={{
                                mono: <strong className="mono" />,
                                files: <button className="linklike" onClick={onShowFiles} />,
                              }}
                            />
                          </>
                        )}
                        <div className="hint">
                          <Trans
                            t={t}
                            i18nKey="quick.csvFormat"
                            values={{ cols: csvVars.join(',') }}
                            components={{ code: <code /> }}
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="form-grid">
                <div className="field span-3">
                  <label htmlFor="q-ufield">{t('quick.usernameField')}</label>
                  <input
                    id="q-ufield"
                    className="input mono"
                    value={a.userField}
                    onChange={(e) => set((q) => void (q.auth.userField = e.target.value))}
                  />
                </div>
                <div className="field span-3">
                  <label htmlFor="q-user">{t('quick.username')}</label>
                  <input
                    id="q-user"
                    className="input mono"
                    value={a.username}
                    onChange={(e) => set((q) => void (q.auth.username = e.target.value))}
                  />
                </div>
                <div className="field span-3">
                  <label htmlFor="q-pfield">{t('quick.passwordField')}</label>
                  <input
                    id="q-pfield"
                    className="input mono"
                    value={a.passField}
                    onChange={(e) => set((q) => void (q.auth.passField = e.target.value))}
                  />
                </div>
                <div className="field span-3">
                  <label htmlFor="q-pass">{t('quick.password')}</label>
                  <input
                    id="q-pass"
                    className="input mono"
                    type="password"
                    autoComplete="off"
                    value={a.password}
                    onChange={(e) => set((q) => void (q.auth.password = e.target.value))}
                  />
                </div>
                <div className="hint span-12">
                  {t('quick.plainTextWarning')}
                </div>
              </div>
            )}

            <div className="form-grid">
              <div className="field span-6">
                <label htmlFor="q-token-path">{t('quick.tokenInResponse')}</label>
                <input
                  id="q-token-path"
                  className="input mono"
                  value={a.tokenPath}
                  placeholder="token"
                  onChange={(e) => set((q) => void (q.auth.tokenPath = e.target.value))}
                />
                <div className="chips">
                  {TOKEN_PATH_PICKS.map((p) => (
                    <button
                      key={p}
                      className={`chip ${a.tokenPath.trim() === p ? 'on' : ''}`}
                      onClick={() => set((q) => void (q.auth.tokenPath = p))}
                    >
                      {p}
                    </button>
                  ))}
                </div>
                {exampleResponse(a.tokenPath) && (
                  <div className="hint">
                    <Trans
                      t={t}
                      i18nKey="quick.expectsJson"
                      values={{ example: exampleResponse(a.tokenPath) }}
                      components={{ code: <code /> }}
                    />
                  </div>
                )}
              </div>
              <div className="field span-6">
                <label>{t('quick.logIn')}</label>
                <select
                  className="input"
                  value={a.scope}
                  onChange={(e) => set((q) => void (q.auth.scope = e.target.value as 'per_user' | 'shared'))}
                >
                  <option value="per_user">{t('quick.oncePerUser')}</option>
                  <option value="shared">{t('quick.onceTotal')}</option>
                </select>
                <div className="row" style={{ gap: 8, marginTop: 6 }}>
                  <span className="hint" style={{ whiteSpace: 'nowrap' }}>
                    {t('quick.refresh')}
                  </span>
                  <DurInput
                    ariaLabel={t('quick.reLoginAfter')}
                    placeholder={t('form.never')}
                    value={a.refresh}
                    onChange={(d) => set((q) => void (q.auth.refresh = d))}
                  />
                </div>
              </div>
            </div>
            <HeaderPreview value="Bearer <token>" />
          </div>
        )}
      </Card>
    </div>
  );
}

function HeaderPreview({ value }: { value: string }) {
  const { t } = useTranslation(['tests', 'common']);
  return (
    <div className="auth-preview">
      <span className="label" style={{ margin: 0 }}>
        {t('quick.addedToEvery')}
      </span>
      <code>Authorization: {value}</code>
    </div>
  );
}
