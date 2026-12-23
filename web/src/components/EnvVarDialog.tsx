import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { EnvVar, EnvVarType, EnvironmentConfig } from '../api/types';
import {
  ENV_KEY_RE,
  varTypeChoices,
  emptyVarForm,
  envRef,
  validateVarForm,
  varToForm,
  type VarForm,
} from '../lib/environments';
import { copyText } from './TokenDialog';
import { FieldErrors, Icon, Modal } from './ui';
import '../pages/environments.css';

/**
 * Adds a row to the table or edits one (key, type, description). It only
 * changes the draft of the table. Renaming a key renames it in every
 * environment's values; tests that use the old {{env.KEY}} are not touched.
 */
export function EnvVarDialog({
  cfg,
  variable,
  type,
  onClose,
  onApply,
}: {
  /** The draft configuration. */
  cfg: EnvironmentConfig;
  /** The row to edit; absent = add a new one. */
  variable?: EnvVar;
  /** Type of a new row. */
  type?: EnvVarType;
  onClose: () => void;
  onApply: (form: VarForm, oldKey?: string) => void;
}) {
  const { t } = useTranslation(['settings', 'common']);
  const editing = variable !== undefined;
  const [form, setForm] = useState<VarForm>(() => (variable ? varToForm(variable) : emptyVarForm(type ?? 'url')));
  const [fe, setFe] = useState<Record<string, string[]>>({});
  const [copied, setCopied] = useState<'idle' | 'ok' | 'fail'>('idle');

  const set = (patch: Partial<VarForm>) => setForm((f) => ({ ...f, ...patch }));
  const errs = (k: string) => fe[k] ?? [];
  const bad = (k: string) => (errs(k).length > 0 ? 'invalid' : '');
  const key = form.key.trim();
  const keyOk = ENV_KEY_RE.test(key);
  const renamed = editing && keyOk && key !== variable.key;
  const hasValues = editing && cfg.environments.some((e) => (e.values[variable.key] ?? '') !== '');
  const typeChanged = editing && form.type !== variable.type && hasValues;

  const apply = () => {
    const problems = validateVarForm(form, { oldKey: variable?.key, keys: cfg.variables.map((v) => v.key) });
    setFe(problems);
    if (Object.keys(problems).length > 0) return;
    onApply(form, variable?.key);
  };

  const copy = async () => {
    setCopied((await copyText(envRef(key))) ? 'ok' : 'fail');
    window.setTimeout(() => setCopied('idle'), 2000);
  };

  return (
    <Modal
      title={
        <span className="row" style={{ gap: 8 }}>
          <Icon name="edit" size={15} />
          {editing ? t('settings:environments.varDialog.editTitle') : t('settings:environments.varDialog.newTitle')}
        </span>
      }
      onClose={onClose}
      width={560}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('common:actions.cancel')}
          </button>
          <button className="btn primary" onClick={apply}>
            <Icon name="check" size={13} /> {editing ? t('settings:environments.dialog.apply') : t('settings:environments.varDialog.create')}
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 14 }}>
        <div className="form-grid">
          <div className="field span-7">
            <label htmlFor="env-var-key">{t('settings:environments.varDialog.key')}</label>
            <input
              id="env-var-key"
              className={`input mono ${bad('key')}`}
              maxLength={60}
              spellCheck={false}
              autoComplete="off"
              placeholder={t('settings:environments.varDialog.keyPlaceholder')}
              value={form.key}
              onChange={(e) => set({ key: e.target.value })}
              autoFocus
            />
            <FieldErrors msgs={errs('key')} />
            <div className="hint">{t('settings:environments.varDialog.keyHint')}</div>
          </div>
          <div className="field span-5">
            <label htmlFor="env-var-type">{t('settings:environments.varDialog.type')}</label>
            <select
              id="env-var-type"
              className="input"
              value={form.type}
              onChange={(e) => set({ type: e.target.value as EnvVarType })}
            >
              {varTypeChoices(variable?.type).map((ty) => (
                <option key={ty} value={ty}>
                  {t(`settings:environments.groups.${ty}.title`)}
                </option>
              ))}
            </select>
            <div className="hint">{t(`settings:environments.groups.${form.type}.sub`)}</div>
          </div>
          <div className="field span-12">
            <label htmlFor="env-var-desc">{t('settings:environments.varDialog.description')}</label>
            <input
              id="env-var-desc"
              className={`input ${bad('description')}`}
              placeholder={t('settings:environments.varDialog.descriptionPlaceholder')}
              value={form.description}
              onChange={(e) => set({ description: e.target.value })}
            />
            <FieldErrors msgs={errs('description')} />
          </div>
        </div>

        {renamed && <div className="alert warn">{t('settings:environments.varDialog.renameWarn', { old: envRef(variable.key), key: envRef(key) })}</div>}
        {typeChanged && <div className="alert warn">{t('settings:environments.varDialog.typeWarn')}</div>}

        <div className="field">
          <span className="label">{t('settings:environments.varDialog.usage')}</span>
          <div className="env-usage">
            <code>{keyOk ? envRef(key) : envRef(t('settings:environments.varDialog.keyPlaceholder'))}</code>
            <button className="btn sm" onClick={copy} disabled={!keyOk}>
              <Icon name={copied === 'ok' ? 'check' : 'copy'} size={13} />{' '}
              {copied === 'ok' ? t('common:actions.copied') : copied === 'fail' ? t('settings:tokenDialog.pressCopy') : t('common:actions.copy')}
            </button>
          </div>
          <div className="hint">{t('settings:environments.varDialog.usageHint')}</div>
        </div>
      </div>
    </Modal>
  );
}
