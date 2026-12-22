import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { APIError, api } from '../api/client';
import type { APIToken } from '../api/types';
import { errorsFor, fieldErrors } from '../lib/schedule';
import {
  EXPIRY_OPTIONS,
  PRESETS,
  SCOPES,
  SCOPE_INFO,
  ciSnippet,
  emptyTokenForm,
  mcpSnippet,
  tokenRequest,
  validateTokenForm,
  type TokenForm,
} from '../lib/tokens';
import { ErrorAlert, Icon, Modal } from './ui';
import { useMe } from '../lib/me';
import { scopeAllows } from '../lib/tokens';

/** Copies text with the async clipboard API, falling back to execCommand. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function CopyBox({ text, label, mono = true }: { text: string; label: string; mono?: boolean }) {
  const { t } = useTranslation(['settings', 'common']);
  const [state, setState] = useState<'idle' | 'ok' | 'fail'>('idle');
  const copy = async () => {
    setState((await copyText(text)) ? 'ok' : 'fail');
    window.setTimeout(() => setState('idle'), 2000);
  };
  return (
    <div className="row" style={{ gap: 8, alignItems: 'stretch', flexWrap: 'nowrap' }}>
      <pre className="code grow" style={{ margin: 0, overflowX: 'auto', userSelect: 'all' }} aria-label={label}>
        {mono ? <code>{text}</code> : text}
      </pre>
      <button className="btn sm" onClick={copy}>
        <Icon name={state === 'ok' ? 'check' : 'copy'} size={13} />{' '}
        {state === 'ok' ? t('common:actions.copied') : state === 'fail' ? t('settings:tokenDialog.pressCopy') : t('common:actions.copy')}
      </button>
    </div>
  );
}

/** Creates an API token; after creation shows the secret exactly once. */
export function TokenDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (t: APIToken) => void }) {
  const { t } = useTranslation(['settings', 'common']);
  const [form, setForm] = useState<TokenForm>(emptyTokenForm);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [fe, setFe] = useState<Record<string, string[]>>({});
  const [created, setCreated] = useState<{ token: APIToken; secret: string } | null>(null);
  const set = (patch: Partial<TokenForm>) => setForm((f) => ({ ...f, ...patch }));
  // A token cannot have more access than its creator.
  const { me } = useMe();
  const scopes = SCOPES.filter((s) => !me || scopeAllows(me.scope, s));

  const save = async () => {
    setError(null);
    const errs = validateTokenForm(form);
    if (Object.keys(errs).length > 0) {
      setFe(Object.fromEntries(Object.entries(errs).map(([k, v]) => [k, [v]])));
      return;
    }
    setFe({});
    setBusy(true);
    try {
      const r = await api.createToken(tokenRequest(form));
      setCreated(r);
      onCreated(r.token);
    } catch (e) {
      if (e instanceof APIError && e.details.length > 0) setFe(fieldErrors(e.details));
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const origin = window.location.origin;

  if (created) {
    return (
      <Modal
        title={
          <span className="row" style={{ gap: 8 }}>
            <Icon name="key" size={15} /> {t('tokenDialog.createdTitle')}
          </span>
        }
        onClose={onClose}
        width={620}
        footer={
          <button className="btn primary" onClick={onClose}>
            {t('common:actions.done')}
          </button>
        }
      >
        <div className="stack" style={{ gap: 14 }}>
          <div className="alert warn" role="alert">
            <div className="alert-title">{t('tokenDialog.copyNow')}</div>
            {t('tokenDialog.copyNowBody')}
          </div>
          <div className="field">
            <div className="label">
              <Trans
                t={t}
                i18nKey="tokenDialog.secretFor"
                values={{ name: created.token.name, scope: SCOPE_INFO[created.token.scope].label.toLowerCase() }}
                components={{ b: <b /> }}
              />
            </div>
            <CopyBox text={created.secret} label={t('tokenDialog.secretLabel')} />
          </div>
          <div className="field">
            <div className="label">{t('tokenDialog.mcpTitle')}</div>
            <CopyBox text={mcpSnippet(origin)} label={t('tokenDialog.mcpLabel')} />
            <div className="hint">
              <Trans t={t} i18nKey="tokenDialog.mcpHint" components={{ code: <code /> }} />
            </div>
          </div>
          <div className="field">
            <div className="label">{t('tokenDialog.ciTitle')}</div>
            <CopyBox text={ciSnippet(origin)} label={t('tokenDialog.ciLabel')} />
            <div className="hint">
              <Trans t={t} i18nKey="tokenDialog.ciHint" components={{ code: <code /> }} />
            </div>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      title={
        <span className="row" style={{ gap: 8 }}>
          <Icon name="key" size={15} /> {t('tokenDialog.newTitle')}
        </span>
      }
      onClose={onClose}
      width={600}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('common:actions.cancel')}
          </button>
          <button className="btn primary" onClick={save} disabled={busy}>
            <Icon name="check" size={13} /> {busy ? t('tokenDialog.creating') : t('tokenDialog.create')}
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 16 }}>
        <div className="field">
          <label htmlFor="tok-name">{t('tokenDialog.name')}</label>
          <input
            id="tok-name"
            className={`input ${errorsFor(fe, 'name').length ? 'invalid' : ''}`}
            maxLength={100}
            placeholder={t('tokenDialog.namePlaceholder')}
            value={form.name}
            onChange={(e) => set({ name: e.target.value })}
          />
          {errorsFor(fe, 'name').map((m, i) => (
            <div key={i} className="field-err">
              {m}
            </div>
          ))}
          <div className="hint">{t('tokenDialog.nameHint')}</div>
        </div>

        <div className="field">
          <div className="label" id="tok-scope-l">
            {t('tokenDialog.access')}
          </div>
          <div className="stack" style={{ gap: 8 }} role="radiogroup" aria-labelledby="tok-scope-l">
            {scopes.map((s) => (
              <label key={s} htmlFor={`tok-scope-${s}`} className={`scope-card ${form.scope === s ? 'on' : ''}`}>
                <input
                  id={`tok-scope-${s}`}
                  type="radio"
                  name="tok-scope"
                  checked={form.scope === s}
                  onChange={() => set({ scope: s })}
                />{' '}
                {SCOPE_INFO[s].label}
                <span className="small-text text-2" style={{ display: 'block' }}>
                  {SCOPE_INFO[s].description}
                </span>
              </label>
            ))}
          </div>
          {errorsFor(fe, 'scope').map((m, i) => (
            <div key={i} className="field-err">
              {m}
            </div>
          ))}
          <div className="hint">
            {t('tokenDialog.recommended')}{' '}
            {PRESETS.map((p, i) => (
              <span key={p.label}>
                {i > 0 ? ' · ' : ''}
                {p.label}: <b>{p.scope}</b>
              </span>
            ))}
          </div>
        </div>

        <div className="field">
          <label htmlFor="tok-exp">{t('tokenDialog.expires')}</label>
          <select id="tok-exp" className="input" value={form.expiresDays} onChange={(e) => set({ expiresDays: Number(e.target.value) })}>
            {EXPIRY_OPTIONS.map((o) => (
              <option key={o.days} value={o.days}>
                {o.label}
              </option>
            ))}
          </select>
          {errorsFor(fe, 'expires').map((m, i) => (
            <div key={i} className="field-err">
              {m}
            </div>
          ))}
        </div>

        <ErrorAlert error={error} title={t('tokenDialog.createFailed')} />
      </div>
    </Modal>
  );
}
