import { useEffect, useMemo, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { api } from '../api/client';
import type { EnvVar, EnvVarType, Environment, EnvironmentConfig } from '../api/types';
import { EnvironmentDialog } from '../components/EnvironmentDialog';
import { EnvVarDialog } from '../components/EnvVarDialog';
import { ConfirmDialog, ErrorAlert, FieldErr, Icon, Loading } from '../components/ui';
import {
  visibleVarTypes,
  addVariable,
  applyEnvForm,
  baseValueEdits,
  cellKey,
  cloneConfig,
  deleteVariable,
  envLabel,
  formToVar,
  isDirty,
  setValue,
  toPutBody,
  updateVariable,
  validateCells,
  valueOf,
  varsOfType,
  withoutEnv,
  type EnvForm,
  type VarForm,
} from '../lib/environments';
import { fmtDateTime } from '../lib/format';
import { useAsync } from '../lib/hooks';
import { useCan } from '../lib/me';
import './environments.css';

type Confirm = { kind: 'var'; key: string } | { kind: 'env'; name: string };

/**
 * Settings › Environments: ONE table. Each row is a key (a variable tests use
 * as {{env.KEY}}), each column an environment with its own value of every
 * key. Cells are edited in place on a copy of the configuration; the whole
 * configuration is saved at once (PUT) from the bar that appears with the
 * first edit. Only superadmins can change it.
 */
export function EnvironmentsPage() {
  const { t } = useTranslation(['settings', 'common']);
  const cfg = useAsync(() => api.getEnvironments(), []);
  const profiles = useAsync(() => api.listAuthProfiles(), []);
  const canEdit = useCan('admin');
  const saved = cfg.data;

  const [draft, setDraft] = useState<EnvironmentConfig | null>(null);
  const [busy, setBusy] = useState(false);
  const [saveErr, setSaveErr] = useState<unknown>(null);
  const [justSaved, setJustSaved] = useState(false);
  const [editEnv, setEditEnv] = useState<Environment | 'new' | null>(null);
  const [editVar, setEditVar] = useState<{ variable?: EnvVar; type?: EnvVarType } | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);

  // A freshly loaded (or saved) configuration becomes the draft.
  useEffect(() => {
    if (saved) setDraft(cloneConfig(saved));
  }, [saved]);

  const dirty = saved !== undefined && draft !== null && isDirty(saved, draft);
  const issues = useMemo(() => (draft ? validateCells(draft) : {}), [draft]);
  const issueCount = Object.keys(issues).length;
  const baseEdits = useMemo(() => (saved && draft ? baseValueEdits(saved, draft) : []), [saved, draft]);
  const profileNames = (profiles.data ?? []).map((p) => p.name);

  // Closing or reloading the page with unsaved edits asks first.
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);

  const edit = (f: (d: EnvironmentConfig) => EnvironmentConfig) => {
    setJustSaved(false);
    setDraft((d) => (d ? f(d) : d));
  };

  const save = async () => {
    if (!draft || issueCount > 0) return;
    setBusy(true);
    setSaveErr(null);
    try {
      cfg.setData(await api.putEnvironments(toPutBody(draft)));
      setJustSaved(true);
    } catch (e) {
      setSaveErr(e);
    } finally {
      setBusy(false);
    }
  };

  const discard = () => {
    if (saved) setDraft(cloneConfig(saved));
    setSaveErr(null);
  };

  const applyEnv = (form: EnvForm) => {
    edit((d) => applyEnvForm(d, form));
    setEditEnv(null);
  };
  const applyVar = (form: VarForm, oldKey?: string) => {
    const v = formToVar(form);
    edit((d) => (oldKey === undefined ? addVariable(d, v) : updateVariable(d, oldKey, v)));
    setEditVar(null);
  };
  const doConfirm = () => {
    if (confirm?.kind === 'var') edit((d) => deleteVariable(d, confirm.key));
    if (confirm?.kind === 'env') edit((d) => withoutEnv(d, confirm.name));
    setConfirm(null);
    setEditEnv(null);
  };

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-sub">{t('settings:environments.sub', { ref: '{{env.KEY}}' })}</div>
        </div>
        <span className="spacer" />
        {canEdit && (
          <button className="btn primary" onClick={() => setEditEnv('new')} disabled={!draft}>
            <Icon name="plus" size={14} /> {t('settings:environments.newEnv')}
          </button>
        )}
      </div>

      {cfg.error && !saved ? <ErrorAlert error={cfg.error} title={t('settings:environments.loadFailed')} /> : null}
      {saved && !saved.stored && (
        <div className="alert info" role="status" style={{ marginBottom: 12 }}>
          {t('settings:environments.defaultsNote')}
        </div>
      )}
      {!canEdit && (
        <div className="hint" style={{ marginBottom: 8 }}>
          {t('settings:environments.readOnly')}
        </div>
      )}
      {justSaved && !dirty && (
        <div className="alert good" role="status" style={{ marginBottom: 12 }}>
          {t('settings:environments.savedNote')}
        </div>
      )}

      <div className="card">
        <div className="card-head">
          <h2>{t('settings:environments.tableTitle')}</h2>
        </div>
        {cfg.loading && !draft ? (
          <Loading />
        ) : draft ? (
          <div className="env-matrix-wrap">
            <datalist id="env-profile-names">
              {profileNames.map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
            <table className="env-matrix">
              <thead>
                <tr>
                  <th className="env-key-col">{t('settings:environments.colKey')}</th>
                  {draft.environments.map((e) => (
                    <th key={e.name} className={`env-col ${e.enabled ? '' : 'env-col-off'}`} title={e.description || undefined}>
                      <div className="env-colhead">
                        <div className="env-colhead-main">
                          <div className="env-colhead-name">{envLabel(e)}</div>
                          {envLabel(e) !== e.name && <div className="env-colhead-sub mono">{e.name}</div>}
                          <span className="env-badges">
                            {e.base && (
                              <span className="badge plain info" title={t('settings:environments.baseTitle')}>
                                {t('settings:environments.base')}
                              </span>
                            )}
                            {draft.default === e.name && (
                              <span className="badge plain good" title={t('settings:environments.defaultTitle')}>
                                {t('settings:environments.default')}
                              </span>
                            )}
                            {!e.enabled && (
                              <span className="badge plain warn" title={t('settings:environments.disabledTitle')}>
                                {t('settings:environments.disabled')}
                              </span>
                            )}
                          </span>
                          {e.base && baseEdits.length > 0 && (
                            <div className="env-base-warn" role="status" title={t('settings:environments.baseEditedTitle', { keys: baseEdits.join(', ') })}>
                              ⚠ {t('settings:environments.baseEdited')}
                            </div>
                          )}
                        </div>
                        {canEdit && (
                          <button
                            className="btn sm ghost icon"
                            onClick={() => setEditEnv(e)}
                            title={t('settings:environments.editEnvTitle')}
                            aria-label={t('settings:environments.editAria', { name: envLabel(e) })}
                          >
                            <Icon name="edit" size={14} />
                          </button>
                        )}
                      </div>
                    </th>
                  ))}
                  <th className="env-act-col" />
                </tr>
              </thead>
              <tbody>
                {visibleVarTypes(draft).map((type) => {
                  const rows = varsOfType(draft, type);
                  return (
                    <GroupRows
                      key={type}
                      type={type}
                      rows={rows}
                      draft={draft}
                      saved={saved}
                      issues={issues}
                      canEdit={canEdit}
                      onAdd={() => setEditVar({ type })}
                      onEditVar={(v) => setEditVar({ variable: v })}
                      onDeleteVar={(v) => setConfirm({ kind: 'var', key: v.key })}
                      onCell={(envName, key, value) => edit((d) => setValue(d, envName, key, value))}
                    />
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>

      {canEdit && draft && (dirty || saveErr !== null) && (
        <div className="env-savebar" role="region" aria-label={t('settings:environments.unsaved')}>
          <div className="env-savebar-msg">
            <b>{t('settings:environments.unsaved')}</b>
            {issueCount > 0 && <span className="env-savebar-err"> · {t('settings:environments.cellErrors', { count: issueCount })}</span>}
            {saveErr !== null && <ErrorAlert error={saveErr} title={t('settings:environments.saveFailed')} />}
          </div>
          <button className="btn" onClick={discard} disabled={busy}>
            {t('settings:environments.discard')}
          </button>
          <button className="btn primary" onClick={save} disabled={busy || issueCount > 0 || !dirty}>
            <Icon name="check" size={13} /> {busy ? t('common:actions.saving') : t('settings:environments.save')}
          </button>
        </div>
      )}

      {saved?.updated_at && (
        <p className="hint">
          {saved.updated_by
            ? t('settings:environments.lastChangedBy', { when: fmtDateTime(saved.updated_at), who: saved.updated_by })
            : t('settings:environments.lastChanged', { when: fmtDateTime(saved.updated_at) })}
        </p>
      )}

      {editEnv && draft && (
        <EnvironmentDialog
          cfg={draft}
          env={editEnv === 'new' ? undefined : editEnv}
          canDelete={canEdit}
          onClose={() => setEditEnv(null)}
          onApply={applyEnv}
          onDelete={(name) => setConfirm({ kind: 'env', name })}
        />
      )}
      {editVar && draft && (
        <EnvVarDialog
          cfg={draft}
          variable={editVar.variable}
          type={editVar.type}
          onClose={() => setEditVar(null)}
          onApply={applyVar}
        />
      )}
      {confirm && draft && (
        <ConfirmDialog
          title={confirm.kind === 'var' ? t('settings:environments.deleteVarTitle') : t('settings:environments.deleteTitle')}
          message={
            <Trans
              t={t}
              i18nKey={confirm.kind === 'var' ? 'settings:environments.deleteVarMessage' : 'settings:environments.deleteMessage'}
              values={{ name: confirm.kind === 'var' ? confirm.key : confirm.name }}
              components={{ strong: <strong /> }}
            />
          }
          onConfirm={doConfirm}
          onCancel={() => setConfirm(null)}
        />
      )}
    </>
  );
}

/** The header row of a group and its variable rows. */
function GroupRows({
  type,
  rows,
  draft,
  saved,
  issues,
  canEdit,
  onAdd,
  onEditVar,
  onDeleteVar,
  onCell,
}: {
  type: EnvVarType;
  rows: EnvVar[];
  draft: EnvironmentConfig;
  saved: EnvironmentConfig | undefined;
  issues: Record<string, string>;
  canEdit: boolean;
  onAdd: () => void;
  onEditVar: (v: EnvVar) => void;
  onDeleteVar: (v: EnvVar) => void;
  onCell: (envName: string, key: string, value: string) => void;
}) {
  const { t } = useTranslation(['settings', 'common']);
  const cols = draft.environments.length + 2;
  return (
    <>
      <tr className="env-group-row">
        <td colSpan={cols}>
          <div className="env-group">
            <span className="env-group-title">{t(`settings:environments.groups.${type}.title`)}</span>
            <span className="env-group-sub">{t(`settings:environments.groups.${type}.sub`)}</span>
            {canEdit && (
              <button className="btn sm" onClick={onAdd}>
                <Icon name="plus" size={12} /> {t('settings:environments.groups.add')}
              </button>
            )}
          </div>
        </td>
      </tr>
      {rows.length === 0 && (
        <tr className="env-empty-row">
          <td colSpan={cols}>{t('settings:environments.groups.empty')}</td>
        </tr>
      )}
      {rows.map((v) => (
        <tr key={v.key}>
          <td className="env-key-col">
            <div className="env-key">
              <span className="env-key-name mono">{v.key}</span>
              <span className="tag" title={t(`settings:environments.groups.${v.type}.sub`)}>
                {t(`settings:environments.types.${v.type}`)}
              </span>
            </div>
            {v.description ? <div className="env-key-desc">{v.description}</div> : null}
          </td>
          {draft.environments.map((e) => {
            const id = cellKey(e.name, v.key);
            const raw = e.values[v.key] ?? '';
            const before = saved ? valueOf(saved.environments.find((x) => x.name === e.name), v.key) : '';
            const changed = saved !== undefined && raw.trim() !== before;
            return (
              <td key={e.name} className="env-cell">
                <input
                  className={`input mono ${issues[id] ? 'invalid' : ''} ${changed ? 'changed' : ''}`}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder="—"
                  title={raw === '' ? t('settings:environments.notAvailable') : undefined}
                  aria-label={t('settings:environments.cellAria', { key: v.key, env: envLabel(e) })}
                  aria-invalid={issues[id] ? true : undefined}
                  list={v.type === 'profile' ? 'env-profile-names' : undefined}
                  value={raw}
                  disabled={!canEdit}
                  onChange={(ev) => onCell(e.name, v.key, ev.target.value)}
                />
                <FieldErr msg={issues[id]} />
              </td>
            );
          })}
          <td className="env-act-col">
            {canEdit && (
              <>
                <button
                  className="btn sm ghost icon"
                  onClick={() => onEditVar(v)}
                  title={t('settings:environments.editVarTitle')}
                  aria-label={t('settings:environments.editVarAria', { key: v.key })}
                >
                  <Icon name="edit" size={14} />
                </button>
                <button
                  className="btn sm ghost icon danger"
                  onClick={() => onDeleteVar(v)}
                  title={t('common:actions.delete')}
                  aria-label={t('settings:environments.deleteVarAria', { key: v.key })}
                >
                  <Icon name="trash" size={14} />
                </button>
              </>
            )}
          </td>
        </tr>
      ))}
    </>
  );
}
