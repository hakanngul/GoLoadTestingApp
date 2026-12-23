import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { APIError, api } from '../api/client';
import type { AuthExtractFrom, AuthProfileView } from '../api/types';
import {
  EXTRACT_SOURCES,
  LOGIN_METHODS,
  copyFromBase,
  emptyAccountRow,
  emptyProfileForm,
  emptySecretRow,
  ensureAccountRows,
  envTabs,
  errorsUnder,
  formToRequest,
  patchVariant,
  profileToForm,
  pruneBlankRows,
  resolveLoginUrl,
  saveErrorFields,
  setVariantEnabled,
  tabErrors,
  validateProfileForm,
  type AccountRow,
  type ProfileForm,
  type SecretRow,
} from '../lib/authProfiles';
import { leadingEnvKey, replaceBasePart, urlChips } from '../lib/environments';
import { useAsync } from '../lib/hooks';
import { KVEditor } from './KVEditor';
import { ErrorAlert, FieldErrors, Icon, Modal } from './ui';
import '../pages/authprofiles.css';
import '../pages/environments.css';

/** The part of the form the environment tabs edit: the base fields, or one variant's. */
interface TabFields {
  url: string;
  accounts: AccountRow[];
  secretVars: SecretRow[];
}

/** Creates or edits an auth profile (Settings › Auth profiles). */
export function AuthProfileDialog({
  profile,
  onClose,
  onSaved,
}: {
  profile?: AuthProfileView;
  onClose: () => void;
  onSaved: (p: AuthProfileView) => void;
}) {
  const { t } = useTranslation(['settings', 'common']);
  const editing = profile !== undefined;
  const [form, setForm] = useState<ProfileForm>(() => (profile ? profileToForm(profile) : emptyProfileForm()));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [fe, setFe] = useState<Record<string, string[]>>({});
  const set = (patch: Partial<ProfileForm>) => setForm((f) => ({ ...f, ...patch }));
  // The environments setting gives the tabs, the url chips and the resolved addresses; the dialog works without it (base tab only).
  const envCfg = useAsync(() => api.getEnvironments(), []);
  const [active, setActive] = useState('');
  const tabs = envTabs(envCfg.data, form.envs);
  const tab = tabs.find((x) => x.key === active) ?? tabs[0];
  const baseTab = tabs[0];
  const variant = tab.base ? undefined : form.envs[tab.key];
  const tabOn = tab.base || variant?.enabled === true;
  // What the tab edits, and how a change goes back into the form.
  const cur: TabFields = tab.base ? form : (variant ?? { url: '', accounts: [], secretVars: [] });
  const setCur = (patch: Partial<TabFields>) => (tab.base ? set(patch) : setForm((f) => patchVariant(f, tab.key, patch)));
  const pre = tab.base ? '' : `environments.${tab.key}.`;
  const urlKey = tab.base ? 'login.url' : `${pre}url`;
  const chips = urlChips(envCfg.data);
  const resolved = resolveLoginUrl(envCfg.data, tab.key, form.url, cur.url);
  const ownUrl = cur.url.trim();
  const errs = (...keys: string[]) => errorsUnder(fe, ...keys);
  const bad = (...keys: string[]) => (errs(...keys).length > 0 ? 'invalid' : '');

  const save = async () => {
    setError(null);
    const clean = pruneBlankRows(form);
    setForm(ensureAccountRows(clean));
    const problems = validateProfileForm(clean);
    if (Object.keys(problems).length > 0) {
      setFe(problems);
      // Show the first tab with a problem when the open one has none.
      if (tabErrors(problems, active).length === 0) {
        const bad = tabs.find((x) => tabErrors(problems, x.key).length > 0);
        if (bad) setActive(bad.key);
      }
      return;
    }
    setFe({});
    setBusy(true);
    try {
      const req = formToRequest(clean);
      onSaved(profile ? await api.updateAuthProfile(profile.id, req) : await api.createAuthProfile(req));
    } catch (e) {
      if (e instanceof APIError) setFe(saveErrorFields(e.status, e.message, e.details));
      setError(e);
      setBusy(false);
    }
  };

  const sourceLabel: Record<AuthExtractFrom, string> = {
    json: t('settings:authProfiles.dialog.extractFromJson'),
    header: t('settings:authProfiles.dialog.extractFromHeader'),
    regex: t('settings:authProfiles.dialog.extractFromRegex'),
  };
  const exprPlaceholder: Record<AuthExtractFrom, string> = {
    json: 'data.token',
    header: 'X-Auth-Token',
    regex: 'token=(\\w+)',
  };
  const tokens = { username: '{{username}}', password: '{{password}}', name: '{{name}}', var: '{{var}}' };

  return (
    <Modal
      title={
        <span className="row" style={{ gap: 8 }}>
          <Icon name="key" size={15} />
          {editing ? t('settings:authProfiles.dialog.editTitle') : t('settings:authProfiles.dialog.newTitle')}
        </span>
      }
      onClose={onClose}
      width={760}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('common:actions.cancel')}
          </button>
          <button className="btn primary" onClick={save} disabled={busy}>
            <Icon name="check" size={13} />{' '}
            {busy ? t('common:actions.saving') : editing ? t('common:actions.saveChanges') : t('settings:authProfiles.dialog.create')}
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 16 }}>
        <div className="form-grid">
          <div className="field span-5">
            <label htmlFor="ap-name">{t('settings:authProfiles.dialog.name')}</label>
            <input
              id="ap-name"
              className={`input mono ${bad('name')}`}
              maxLength={100}
              spellCheck={false}
              placeholder={t('settings:authProfiles.dialog.namePlaceholder')}
              value={form.name}
              onChange={(e) => set({ name: e.target.value })}
              autoFocus
            />
            <FieldErrors msgs={errs('name')} />
            <div className="hint">{t('settings:authProfiles.dialog.nameHint')}</div>
          </div>
          <div className="field span-7">
            <label htmlFor="ap-desc">{t('settings:authProfiles.dialog.description')}</label>
            <input
              id="ap-desc"
              className="input"
              placeholder={t('settings:authProfiles.dialog.descriptionPlaceholder')}
              value={form.description}
              onChange={(e) => set({ description: e.target.value })}
            />
          </div>
        </div>

        <section className="ap-section">
          <h3>{t('settings:authProfiles.dialog.loginSection')}</h3>
          <div className="form-grid">
            <div className="field span-3">
              <label htmlFor="ap-method">{t('settings:authProfiles.dialog.method')}</label>
              <select id="ap-method" className={`input ${bad('login.method')}`} value={form.method} onChange={(e) => set({ method: e.target.value })}>
                {LOGIN_METHODS.map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
              <FieldErrors msgs={errs('login.method')} />
            </div>
          </div>

          <div className="sub-block">
            <div className="label">{t('settings:authProfiles.dialog.headers')}</div>
            <KVEditor
              rows={form.headers}
              onChange={(headers) => set({ headers })}
              keyPlaceholder={t('settings:authProfiles.dialog.headerName')}
              valuePlaceholder={t('settings:authProfiles.dialog.headerValue')}
              addLabel={t('settings:authProfiles.dialog.addHeader')}
            />
          </div>

          <div className="sub-block">
            <div className="label">{t('settings:authProfiles.dialog.body')}</div>
            <textarea
              className="input"
              rows={Math.min(8, Math.max(3, form.body.split('\n').length))}
              spellCheck={false}
              value={form.body}
              onChange={(e) => set({ body: e.target.value })}
            />
            <div className="hint">
              <Trans t={t} i18nKey="settings:authProfiles.dialog.bodyHint" values={tokens} components={{ code: <code /> }} />
            </div>
          </div>

          <div className="sub-block">
            <div className="label">
              {t('settings:authProfiles.dialog.extract')}
              <button className="btn sm ghost" onClick={() => set({ extract: [...form.extract, { var: '', from: 'json', expr: '' }] })}>
                <Icon name="plus" size={12} /> {t('settings:authProfiles.dialog.addExtract')}
              </button>
            </div>
            {form.extract.map((x, i) => (
              <div className="row" key={i} style={{ marginBottom: 6 }}>
                <input
                  className="input mono"
                  style={{ flex: '0 0 22%' }}
                  placeholder={t('settings:authProfiles.dialog.extractVar')}
                  value={x.var}
                  onChange={(e) => set({ extract: form.extract.map((r, j) => (j === i ? { ...r, var: e.target.value } : r)) })}
                />
                <select
                  className="input"
                  style={{ flex: '0 0 120px' }}
                  value={x.from}
                  onChange={(e) => set({ extract: form.extract.map((r, j) => (j === i ? { ...r, from: e.target.value as AuthExtractFrom } : r)) })}
                >
                  {EXTRACT_SOURCES.map((o) => (
                    <option key={o} value={o}>
                      {sourceLabel[o]}
                    </option>
                  ))}
                </select>
                <input
                  className="input mono"
                  placeholder={exprPlaceholder[x.from]}
                  value={x.expr}
                  onChange={(e) => set({ extract: form.extract.map((r, j) => (j === i ? { ...r, expr: e.target.value } : r)) })}
                />
                <button
                  className="btn ghost icon sm"
                  onClick={() => set({ extract: form.extract.filter((_, j) => j !== i) })}
                  aria-label={t('settings:authProfiles.dialog.removeRow')}
                  title={t('common:actions.remove')}
                >
                  <Icon name="x" size={14} />
                </button>
              </div>
            ))}
            <FieldErrors msgs={errs('login.extract')} />
            <div className="hint">
              <Trans t={t} i18nKey="settings:authProfiles.dialog.extractHint" values={tokens} components={{ code: <code /> }} />
            </div>
          </div>

          <div className="form-grid">
            <div className="field span-3">
              <label htmlFor="ap-expect">{t('settings:authProfiles.dialog.expectStatus')}</label>
              <input
                id="ap-expect"
                className={`input mono num ${bad('login.expect_status')}`}
                inputMode="numeric"
                value={form.expectStatus}
                onChange={(e) => set({ expectStatus: e.target.value })}
              />
              <FieldErrors msgs={errs('login.expect_status')} />
            </div>
            <div className="hint span-9" style={{ alignSelf: 'end', paddingBottom: 6 }}>
              {t('settings:authProfiles.dialog.expectStatusHint')}
            </div>
          </div>
        </section>

        <section className="ap-section">
          <h3>{t('settings:authProfiles.dialog.envSection')}</h3>
          <div className="hint">{t('settings:authProfiles.dialog.envHint')}</div>
          {tabs.length > 1 ? (
            <div className="tabs" role="tablist" aria-label={t('settings:authProfiles.dialog.envTabsAria')}>
              {tabs.map((x) => {
                const n = tabErrors(fe, x.key).length;
                const tag = x.base
                  ? t('settings:authProfiles.dialog.baseTag')
                  : !x.known
                    ? t('settings:authProfiles.dialog.unknownTag')
                    : x.disabled
                      ? t('settings:authProfiles.dialog.disabledTag')
                      : '';
                return (
                  <button
                    key={x.key}
                    type="button"
                    role="tab"
                    aria-selected={tab.key === x.key}
                    className={tab.key === x.key ? 'on' : ''}
                    onClick={() => setActive(x.key)}
                  >
                    {x.label}
                    {tag && <span className="muted small-text"> · {tag}</span>}
                    {!x.base && form.envs[x.key]?.enabled && <span className="dot ok" style={{ marginLeft: 6 }} aria-hidden="true" />}
                    {n > 0 && (
                      <span className="tab-count bad" style={{ marginLeft: 6 }}>
                        {n}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ) : null}

          <div className="stack" style={{ gap: 12 }} key={tab.key} role="tabpanel">
            {!tab.base && (
              <>
                <div className="row" style={{ gap: 10 }}>
                  <button
                    type="button"
                    className={`switch ${tabOn ? 'on' : ''}`}
                    role="switch"
                    aria-checked={tabOn}
                    aria-label={t('settings:authProfiles.dialog.useInEnv')}
                    onClick={() => setForm((f) => setVariantEnabled(f, tab.key, !tabOn))}
                  >
                    <span className="switch-knob" />
                  </button>
                  <span>{t('settings:authProfiles.dialog.useInEnv')}</span>
                  <span className="spacer" />
                  {tabOn && (
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => setForm((f) => copyFromBase(f, tab.key))}
                      title={t('settings:authProfiles.dialog.copyFromBaseTitle', { env: baseTab.label })}
                    >
                      {t('settings:authProfiles.dialog.copyFromBase', { env: baseTab.label })}
                    </button>
                  )}
                </div>
                {!tab.known && <div className="hint">{t('settings:authProfiles.dialog.unknownHint')}</div>}
                <FieldErrors msgs={fe[`environments.${tab.key}`] ?? []} />
                {!tabOn && <div className="hint">{t('settings:authProfiles.dialog.useInEnvOff', { env: tab.label })}</div>}
              </>
            )}

            {tabOn && (
              <>
                <div className="field">
                  <label htmlFor="ap-url">
                    {tab.base ? t('settings:authProfiles.dialog.url') : t('settings:authProfiles.dialog.urlOwn', { env: tab.label })}
                  </label>
                  <input
                    id="ap-url"
                    className={`input mono ${bad(urlKey)}`}
                    spellCheck={false}
                    placeholder={
                      tab.base
                        ? 'https://api.example.com/auth/login'
                        : ownUrl === '' && resolved.url !== '' && resolved.foreignHost === ''
                          ? resolved.url
                          : form.url.trim() === ''
                            ? t('settings:authProfiles.dialog.urlPlaceholderNone')
                            : 'https://api.example.com/auth/login'
                    }
                    value={cur.url}
                    onChange={(e) => setCur({ url: e.target.value })}
                  />
                  <FieldErrors msgs={errs(urlKey)} />
                  <div className="hint">
                    {tab.base
                      ? t('settings:authProfiles.dialog.urlHint')
                      : t('settings:authProfiles.dialog.urlOwnHint', { env: tab.label })}
                  </div>
                  {resolved.missing.length > 0 ? (
                    <div className="field-err">
                      {t('settings:authProfiles.dialog.urlMissing', {
                        refs: resolved.missing.map((k) => `{{env.${k}}}`).join(', '),
                        env: tab.label,
                      })}
                    </div>
                  ) : resolved.foreignHost !== '' ? (
                    <div className="field-err">{t('settings:authProfiles.dialog.urlForeign', { host: resolved.foreignHost, env: tab.label })}</div>
                  ) : resolved.url !== '' && ownUrl !== '' && resolved.url !== ownUrl ? (
                    <div className="hint mono">{t('settings:authProfiles.dialog.urlResolved', { url: resolved.url })}</div>
                  ) : null}
                  {chips.length > 0 && (
                    <div className="env-chips">
                      <div className="hint">{t('settings:authProfiles.dialog.chipsHint')}</div>
                      <div className="env-chip-row" role="group" aria-label={t('settings:authProfiles.dialog.chips')}>
                        {chips.map((c) => {
                          const on = leadingEnvKey(cur.url) === c.key;
                          const tip = [c.value || t('settings:authProfiles.dialog.chipNoBase'), c.description].filter(Boolean).join(' · ');
                          return (
                            <button
                              key={c.key}
                              type="button"
                              className={`env-chip mono ${on ? 'on' : ''}`}
                              title={tip}
                              aria-pressed={on}
                              // An empty variant URL starts from the base URL so its path is kept.
                              onClick={() => setCur({ url: replaceBasePart(ownUrl !== '' || tab.base ? cur.url : form.url, c.ref) })}
                            >
                              {c.ref}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                <div className="stack" style={{ gap: 8 }}>
                  <h3 className="ap-subhead">
                    {t('settings:authProfiles.dialog.accountsSection')}
                    <button className="btn sm ghost" onClick={() => setCur({ accounts: [...cur.accounts, emptyAccountRow()] })}>
                      <Icon name="plus" size={12} /> {t('settings:authProfiles.dialog.addAccount')}
                    </button>
                  </h3>
                  <div className="hint">{t('settings:authProfiles.dialog.accountsHint')}</div>
                  <FieldErrors msgs={fe[`${pre}accounts`] ?? []} />
                  {cur.accounts.map((a, i) => {
                    const rowErrs = errs(`${pre}accounts[${i}]`);
                    return (
                      <div className="stack" style={{ gap: 4 }} key={i}>
                        <div className="row">
                          <input
                            className={`input mono ${rowErrs.length ? 'invalid' : ''}`}
                            style={{ flex: '0 0 40%' }}
                            autoComplete="off"
                            spellCheck={false}
                            aria-label={t('settings:authProfiles.dialog.username')}
                            placeholder={t('settings:authProfiles.dialog.username')}
                            value={a.username}
                            onChange={(e) => setCur({ accounts: cur.accounts.map((r, j) => (j === i ? { ...r, username: e.target.value } : r)) })}
                          />
                          <input
                            className={`input mono ${rowErrs.length ? 'invalid' : ''}`}
                            type="password"
                            autoComplete="new-password"
                            aria-label={t('settings:authProfiles.dialog.password')}
                            placeholder={a.masked ? t('settings:authProfiles.dialog.passwordKeep') : t('settings:authProfiles.dialog.password')}
                            value={a.password}
                            onChange={(e) => setCur({ accounts: cur.accounts.map((r, j) => (j === i ? { ...r, password: e.target.value } : r)) })}
                          />
                          <button
                            className="btn ghost icon sm"
                            onClick={() => setCur({ accounts: cur.accounts.filter((_, j) => j !== i) })}
                            aria-label={t('settings:authProfiles.dialog.removeRow')}
                            title={t('common:actions.remove')}
                          >
                            <Icon name="x" size={14} />
                          </button>
                        </div>
                        <FieldErrors msgs={rowErrs} />
                      </div>
                    );
                  })}
                </div>

                <div className="stack" style={{ gap: 8 }}>
                  <h3 className="ap-subhead">
                    {t('settings:authProfiles.dialog.secretsSection')}
                    <button className="btn sm ghost" onClick={() => setCur({ secretVars: [...cur.secretVars, emptySecretRow()] })}>
                      <Icon name="plus" size={12} /> {t('settings:authProfiles.dialog.addSecret')}
                    </button>
                  </h3>
                  <div className="hint">
                    <Trans t={t} i18nKey="settings:authProfiles.dialog.secretsHint" values={tokens} components={{ code: <code /> }} />
                  </div>
                  <FieldErrors msgs={fe[`${pre}secret_vars`] ?? []} />
                  {cur.secretVars.map((sv, i) => {
                    const rowErrs = errs(`${pre}secret_vars[${i}]`);
                    return (
                      <div className="stack" style={{ gap: 4 }} key={i}>
                        <div className="row">
                          <input
                            className={`input mono ${rowErrs.length ? 'invalid' : ''}`}
                            style={{ flex: '0 0 40%' }}
                            autoComplete="off"
                            spellCheck={false}
                            aria-label={t('settings:authProfiles.dialog.secretName')}
                            placeholder={t('settings:authProfiles.dialog.secretName')}
                            value={sv.name}
                            onChange={(e) => setCur({ secretVars: cur.secretVars.map((r, j) => (j === i ? { ...r, name: e.target.value } : r)) })}
                          />
                          <input
                            className={`input mono ${rowErrs.length ? 'invalid' : ''}`}
                            type="password"
                            autoComplete="new-password"
                            aria-label={t('settings:authProfiles.dialog.secretValue')}
                            placeholder={sv.masked ? t('settings:authProfiles.dialog.secretKeep') : t('settings:authProfiles.dialog.secretValue')}
                            value={sv.value}
                            onChange={(e) => setCur({ secretVars: cur.secretVars.map((r, j) => (j === i ? { ...r, value: e.target.value } : r)) })}
                          />
                          <button
                            className="btn ghost icon sm"
                            onClick={() => setCur({ secretVars: cur.secretVars.filter((_, j) => j !== i) })}
                            aria-label={t('settings:authProfiles.dialog.removeRow')}
                            title={t('common:actions.remove')}
                          >
                            <Icon name="x" size={14} />
                          </button>
                        </div>
                        <FieldErrors msgs={rowErrs} />
                      </div>
                    );
                  })}
                  <div className="hint">{t('settings:authProfiles.dialog.secretsNote')}</div>
                </div>
              </>
            )}
          </div>
        </section>

        <section className="ap-section">
          <h3>{t('settings:authProfiles.dialog.failureSection')}</h3>
          <div className="form-grid">
            <div className="field span-6">
              <label htmlFor="ap-pstatus">{t('settings:authProfiles.dialog.permanentStatus')}</label>
              <input
                id="ap-pstatus"
                className={`input mono ${bad('failure.permanent_status')}`}
                spellCheck={false}
                placeholder="429, 423"
                value={form.permanentStatus}
                onChange={(e) => set({ permanentStatus: e.target.value })}
              />
              <FieldErrors msgs={errs('failure.permanent_status')} />
              <div className="hint">{t('settings:authProfiles.dialog.permanentStatusHint')}</div>
            </div>
            <div className="field span-6">
              <label htmlFor="ap-pbody">{t('settings:authProfiles.dialog.permanentBody')}</label>
              <textarea
                id="ap-pbody"
                className={`input ${bad('failure.permanent_body')}`}
                rows={2}
                spellCheck={false}
                placeholder="captchaRequired"
                value={form.permanentBody}
                onChange={(e) => set({ permanentBody: e.target.value })}
              />
              <FieldErrors msgs={errs('failure.permanent_body')} />
              <div className="hint">{t('settings:authProfiles.dialog.permanentBodyHint')}</div>
            </div>
            <div className="field span-4">
              <label htmlFor="ap-retries">{t('settings:authProfiles.dialog.retries')}</label>
              <input
                id="ap-retries"
                className={`input mono num ${bad('failure.retries')}`}
                inputMode="numeric"
                value={form.retries}
                onChange={(e) => set({ retries: e.target.value })}
              />
              <FieldErrors msgs={errs('failure.retries')} />
              <div className="hint">{t('settings:authProfiles.dialog.retriesHint')}</div>
            </div>
            <div className="field span-4">
              <label htmlFor="ap-between">{t('settings:authProfiles.dialog.betweenAccounts')}</label>
              <input
                id="ap-between"
                className={`input mono num ${bad('failure.between_accounts_ms')}`}
                inputMode="numeric"
                value={form.betweenAccountsMs}
                onChange={(e) => set({ betweenAccountsMs: e.target.value })}
              />
              <FieldErrors msgs={errs('failure.between_accounts_ms')} />
            </div>
            <div className="field span-4">
              <label htmlFor="ap-skip">{t('settings:authProfiles.dialog.skipSeconds')}</label>
              <input
                id="ap-skip"
                className={`input mono num ${bad('failure.skip_seconds')}`}
                inputMode="numeric"
                value={form.skipSeconds}
                onChange={(e) => set({ skipSeconds: e.target.value })}
              />
              <FieldErrors msgs={errs('failure.skip_seconds')} />
              <div className="hint">{t('settings:authProfiles.dialog.skipSecondsHint')}</div>
            </div>
            <div className="field span-4">
              <label htmlFor="ap-ttl">{t('settings:authProfiles.dialog.ttl')}</label>
              <input
                id="ap-ttl"
                className={`input mono num ${bad('ttl_seconds')}`}
                inputMode="numeric"
                value={form.ttlSeconds}
                onChange={(e) => set({ ttlSeconds: e.target.value })}
              />
              <FieldErrors msgs={errs('ttl_seconds')} />
              <div className="hint">{t('settings:authProfiles.dialog.ttlHint')}</div>
            </div>
          </div>
        </section>

        <ErrorAlert error={error} title={t('settings:authProfiles.dialog.saveFailed')} />
      </div>
    </Modal>
  );
}
