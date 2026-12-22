import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Environment, EnvironmentConfig } from '../api/types';
import {
  deleteBlock,
  emptyEnvForm,
  envLabel,
  envToForm,
  validateEnvForm,
  type EnvForm,
} from '../lib/environments';
import { FieldErrors, Icon, Modal } from './ui';
import '../pages/environments.css';

/**
 * Creates an environment (a new column) or edits the settings of one (the
 * pencil of its column header: label, description, enabled, default). It only
 * changes the draft of the table; the page saves it with the other edits.
 */
export function EnvironmentDialog({
  cfg,
  env,
  canDelete,
  onClose,
  onApply,
  onDelete,
}: {
  /** The draft configuration. */
  cfg: EnvironmentConfig;
  /** The environment to edit; absent = create a new one. */
  env?: Environment;
  canDelete: boolean;
  onClose: () => void;
  onApply: (form: EnvForm) => void;
  onDelete: (name: string) => void;
}) {
  const { t } = useTranslation(['settings', 'common']);
  const editing = env !== undefined;
  const base = env?.base === true;
  const isDefault = env !== undefined && cfg.default === env.name;
  const [form, setForm] = useState<EnvForm>(() => (env ? envToForm(env, isDefault) : emptyEnvForm()));
  const [fe, setFe] = useState<Record<string, string[]>>({});

  const set = (patch: Partial<EnvForm>) => setForm((f) => ({ ...f, ...patch }));
  const errs = (k: string) => fe[k] ?? [];
  const bad = (k: string) => (errs(k).length > 0 ? 'invalid' : '');
  const block = env ? deleteBlock(cfg, env.name) : null;
  const blockText =
    block === 'base'
      ? t('settings:environments.deleteBase')
      : block === 'default'
        ? t('settings:environments.deleteDefault')
        : block === 'last'
          ? t('settings:environments.deleteLast')
          : undefined;

  const apply = () => {
    const otherNames = cfg.environments.filter((e) => e.name !== env?.name).map((e) => e.name);
    const problems = validateEnvForm(form, { isNew: !editing, base, otherNames });
    setFe(problems);
    if (Object.keys(problems).length > 0) return;
    onApply(form);
  };

  return (
    <Modal
      title={
        <span className="row" style={{ gap: 8 }}>
          <Icon name="server" size={15} />
          {editing ? t('settings:environments.dialog.editTitle', { name: envLabel(env) }) : t('settings:environments.dialog.newTitle')}
        </span>
      }
      onClose={onClose}
      width={640}
      footer={
        <>
          {editing && canDelete && (
            <button
              className="btn danger"
              onClick={() => onDelete(env.name)}
              disabled={blockText !== undefined}
              title={blockText ?? undefined}
              style={{ marginRight: 'auto' }}
            >
              <Icon name="trash" size={13} /> {t('settings:environments.dialog.delete')}
            </button>
          )}
          <button className="btn" onClick={onClose}>
            {t('common:actions.cancel')}
          </button>
          <button className="btn primary" onClick={apply}>
            <Icon name="check" size={13} />{' '}
            {editing ? t('settings:environments.dialog.apply') : t('settings:environments.dialog.create')}
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 16 }}>
        <div className="form-grid">
          <div className="field span-5">
            <label htmlFor="env-name">{t('settings:environments.dialog.name')}</label>
            <input
              id="env-name"
              className={`input mono ${bad('name')}`}
              maxLength={40}
              spellCheck={false}
              autoComplete="off"
              placeholder={t('settings:environments.dialog.namePlaceholder')}
              value={form.name}
              readOnly={editing}
              onChange={(e) => set({ name: e.target.value })}
              autoFocus={!editing}
            />
            <FieldErrors msgs={errs('name')} />
            {!editing && <div className="hint">{t('settings:environments.dialog.nameHint')}</div>}
          </div>
          <div className="field span-7">
            <label htmlFor="env-label">{t('settings:environments.dialog.label')}</label>
            <input
              id="env-label"
              className={`input ${bad('label')}`}
              maxLength={100}
              placeholder={t('settings:environments.dialog.labelPlaceholder')}
              value={form.label}
              onChange={(e) => set({ label: e.target.value })}
              autoFocus={editing}
            />
            <FieldErrors msgs={errs('label')} />
          </div>
          <div className="field span-12">
            <label htmlFor="env-desc">{t('settings:environments.dialog.description')}</label>
            <input
              id="env-desc"
              className={`input ${bad('description')}`}
              placeholder={t('settings:environments.dialog.descriptionPlaceholder')}
              value={form.description}
              onChange={(e) => set({ description: e.target.value })}
            />
            <FieldErrors msgs={errs('description')} />
          </div>
          {!editing && (
            <div className="field span-12">
              <label htmlFor="env-copy">{t('settings:environments.dialog.copyFrom')}</label>
              <select id="env-copy" className="input" value={form.copyFrom} onChange={(e) => set({ copyFrom: e.target.value })}>
                <option value="">{t('settings:environments.dialog.copyNone')}</option>
                {cfg.environments.map((e) => (
                  <option key={e.name} value={e.name}>
                    {envLabel(e)}
                  </option>
                ))}
              </select>
              <div className="hint">{t('settings:environments.dialog.copyHint')}</div>
            </div>
          )}
        </div>

        <div className="stack" style={{ gap: 8 }}>
          {base ? (
            <div className="hint">{t('settings:environments.dialog.baseHint')}</div>
          ) : (
            <label className="row" style={{ gap: 8 }}>
              <input type="checkbox" checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
              <span>
                <b>{t('settings:environments.dialog.enabled')}</b>
                <span className="hint" style={{ display: 'block' }}>
                  {t('settings:environments.dialog.enabledHint')}
                </span>
              </span>
            </label>
          )}
          <label className="row" style={{ gap: 8 }}>
            <input
              type="checkbox"
              checked={form.makeDefault}
              disabled={isDefault}
              onChange={(e) => set({ makeDefault: e.target.checked })}
            />
            <span>
              <b>{t('settings:environments.dialog.makeDefault')}</b>
              <span className="hint" style={{ display: 'block' }}>
                {isDefault ? t('settings:environments.dialog.isDefault') : t('settings:environments.dialog.makeDefaultHint')}
              </span>
            </span>
          </label>
          <FieldErrors msgs={errs('default')} />
        </div>

        <div className="hint">{t('settings:environments.dialog.draftHint')}</div>
      </div>
    </Modal>
  );
}
