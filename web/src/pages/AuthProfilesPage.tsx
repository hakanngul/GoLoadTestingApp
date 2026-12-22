import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { api, errorText } from '../api/client';
import type { AuthProfileStatus, AuthProfileView } from '../api/types';
import { AuthProfileDialog } from '../components/AuthProfileDialog';
import { ConfirmDialog, EmptyState, ErrorAlert, Icon, Loading } from '../components/ui';
import { actionableBadges, envStatusLines, loginHost, profileEnvBadges, tryResultText, type EnvBadge } from '../lib/authProfiles';
import { useAsync } from '../lib/hooks';
import { useCan } from '../lib/me';
import './authprofiles.css';

/** Outcome of the last "Try login" click per profile. */
type TryState = { busy: true } | { busy: false; ok: boolean; message: string };

/** "dev: text" for a non-base environment, the text alone for the base one. */
function envPrefix(env: EnvBadge, text: string): string {
  return env.base ? text : `${env.name}: ${text}`;
}

/** Settings › Auth profiles: shared logins that tests refer to by name (docs/auth-profiles.md). */
export function AuthProfilesPage() {
  const { t } = useTranslation(['settings', 'common']);
  const profiles = useAsync(() => api.listAuthProfiles(), []);
  // The environments name the badges; without them (not loadable) only the base environment and the variants show.
  const envCfg = useAsync(() => api.getEnvironments(), []);
  // Changing, trying and forgetting a profile is admin only (routeScope); members only look.
  const canEdit = useCan('admin');
  const [editing, setEditing] = useState<AuthProfileView | 'new' | null>(null);
  const [deleting, setDeleting] = useState<AuthProfileView | null>(null);
  const [delBusy, setDelBusy] = useState(false);
  const [delErr, setDelErr] = useState<unknown>(null);
  const [busyId, setBusyId] = useState('');
  const [actionErr, setActionErr] = useState<unknown>(null);
  const [tries, setTries] = useState<Record<string, TryState>>({});
  // The environment "Try login" and "Forget" act on, by profile id ('' = the base environment).
  const [picked, setPicked] = useState<Record<string, string>>({});

  const list = profiles.data ?? [];

  /** Stores the cache state of one environment ('' = base) of a profile. */
  const setStatus = (id: string, env: string, status: AuthProfileStatus) =>
    profiles.setData(
      list.map((p) => (p.id === id ? (env === '' ? { ...p, status } : { ...p, env_status: { ...p.env_status, [env]: status } }) : p)),
    );

  const tryLogin = async (p: AuthProfileView, env: EnvBadge) => {
    setTries((prev) => ({ ...prev, [p.id]: { busy: true } }));
    let state: TryState;
    try {
      const r = await api.testAuthProfile(p.id, env.base ? undefined : env.name);
      state = { busy: false, ok: r.ok, message: envPrefix(env, tryResultText(r)) };
      setStatus(p.id, env.key, r.status);
    } catch (e) {
      state = { busy: false, ok: false, message: envPrefix(env, errorText(e).message) };
    }
    setTries((prev) => ({ ...prev, [p.id]: state }));
  };

  /** Forgets the login of one environment. Without the environments setting the base name is unknown and every environment's login goes. */
  const forget = async (p: AuthProfileView, env: EnvBadge) => {
    setBusyId(p.id);
    setActionErr(null);
    try {
      const up = await api.forgetAuthProfile(p.id, env.name || undefined);
      profiles.setData(list.map((x) => (x.id === up.id ? up : x)));
      setTries((prev) => {
        const { [p.id]: _gone, ...rest } = prev;
        return rest;
      });
    } catch (e) {
      setActionErr(e);
    } finally {
      setBusyId('');
    }
  };

  const doDelete = async () => {
    if (!deleting) return;
    setDelBusy(true);
    setDelErr(null);
    try {
      await api.deleteAuthProfile(deleting.id);
      setDeleting(null);
      profiles.reload();
    } catch (e) {
      setDelErr(e);
    } finally {
      setDelBusy(false);
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-sub">{t('settings:authProfiles.sub')}</div>
        </div>
        <span className="spacer" />
        {canEdit && (
          <button className="btn primary" onClick={() => setEditing('new')}>
            <Icon name="plus" size={14} /> {t('settings:authProfiles.newProfile')}
          </button>
        )}
      </div>
      {!canEdit && (
        <div className="alert info" role="status" style={{ marginBottom: 12 }}>
          {t('settings:authProfiles.readOnly')}
        </div>
      )}

      {profiles.error && !profiles.data ? <ErrorAlert error={profiles.error} title={t('settings:authProfiles.loadFailed')} /> : null}
      <ErrorAlert error={actionErr} title={t('settings:authProfiles.actionFailed')} />

      <div className="card">
        {profiles.loading && !profiles.data ? (
          <Loading />
        ) : list.length === 0 ? (
          <EmptyState title={t('settings:authProfiles.emptyTitle')}>
            {t('settings:authProfiles.empty')}{' '}
            {canEdit && (
              <button className="linklike" onClick={() => setEditing('new')}>
                {t('settings:authProfiles.newProfile')}
              </button>
            )}
          </EmptyState>
        ) : (
          <div className="table-wrap">
            <table className="t">
              <thead>
                <tr>
                  <th>{t('settings:authProfiles.colName')}</th>
                  <th>{t('settings:authProfiles.colLogin')}</th>
                  <th>{t('settings:authProfiles.colAccounts')}</th>
                  <th>{t('settings:authProfiles.colCache')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.map((p) => {
                  const attempt = tries[p.id];
                  const badges = profileEnvBadges(p, envCfg.data);
                  const targets = actionableBadges(badges);
                  const sel = targets.find((b) => b.key === picked[p.id]) ?? targets[0];
                  return (
                    <tr key={p.id}>
                      <td className="name-cell">
                        {p.name}
                        {p.description ? <div className="sub muted">{p.description}</div> : null}
                      </td>
                      <td className="text-2" title={p.login.url}>
                        <code>{p.login.method || 'POST'}</code> {loginHost(p.login.url) || p.login.url}
                      </td>
                      <td className="text-2">{t('settings:authProfiles.accountsCount', { count: p.accounts?.length ?? 0 })}</td>
                      <td>
                        <div className="ap-envs">
                          {badges.map((b) => (
                            <div className="ap-env" key={b.key}>
                              <span>
                                <span className={`badge plain ${b.tone}`} title={t(`settings:authProfiles.env.stateTitle.${b.state}`)}>
                                  {b.text}
                                </span>
                              </span>
                              <div className="ap-status">
                                {envStatusLines(b).map((l) => (
                                  <div key={l.label} className={l.tone === 'bad' ? 'bad ap-err' : undefined}>
                                    <b>{l.label}:</b> {l.value}
                                  </div>
                                ))}
                              </div>
                            </div>
                          ))}
                        </div>
                        {attempt && !attempt.busy && (
                          <div className={`small-text ap-try ${attempt.ok ? 'good' : 'bad'}`} role="status">
                            {attempt.message}
                          </div>
                        )}
                      </td>
                      <td className="actions">
                        {canEdit && (
                          <>
                        {targets.length > 1 && (
                          <select
                            className="input ap-env-pick"
                            value={sel.key}
                            aria-label={t('settings:authProfiles.env.pickAria', { name: p.name })}
                            title={t('settings:authProfiles.env.pick')}
                            onChange={(e) => setPicked((prev) => ({ ...prev, [p.id]: e.target.value }))}
                          >
                            {targets.map((b) => (
                              <option key={b.key} value={b.key}>
                                {b.name || t('settings:authProfiles.env.base')}
                              </option>
                            ))}
                          </select>
                        )}
                        <button
                          className="btn sm"
                          onClick={() => tryLogin(p, sel)}
                          disabled={attempt?.busy === true}
                          title={t('settings:authProfiles.tryLoginTitle')}
                        >
                          {attempt?.busy ? t('settings:authProfiles.trying') : t('settings:authProfiles.tryLogin')}
                        </button>
                        <button
                          className="btn sm"
                          onClick={() => forget(p, sel)}
                          disabled={busyId === p.id || !sel.status.cached}
                          title={t('settings:authProfiles.forgetTitle')}
                        >
                          {t('settings:authProfiles.forget')}
                        </button>
                        <button
                          className="btn sm ghost icon"
                          onClick={() => setEditing(p)}
                          title={t('common:actions.edit')}
                          aria-label={t('settings:authProfiles.editAria', { name: p.name })}
                        >
                          <Icon name="edit" size={14} />
                        </button>
                        <button
                          className="btn sm ghost icon danger"
                          onClick={() => {
                            setDelErr(null);
                            setDeleting(p);
                          }}
                          title={t('common:actions.delete')}
                          aria-label={t('settings:authProfiles.deleteAria', { name: p.name })}
                        >
                          <Icon name="trash" size={14} />
                        </button>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card ap-usage" style={{ marginTop: 12, padding: 14 }}>
        <div className="label" style={{ marginBottom: 6 }}>
          {t('settings:authProfiles.usage.title')}
        </div>
        <pre className="mono" style={{ margin: '0 0 8px', fontSize: 12 }}>
          {`auth:\n  profile: <name>\nsteps:\n  - name: me\n    path: /v1/me\n    headers:\n      token: "{{token}}"\n      Authorization: "{{basic_auth}}"`}
        </pre>
        <p className="hint" style={{ margin: 0 }}>
          <Trans
            t={t}
            i18nKey="settings:authProfiles.usage.text"
            values={{ token: '{{token}}', basic_auth: '{{basic_auth}}' }}
            components={{ code: <code /> }}
          />
        </p>
      </div>

      {editing && (
        <AuthProfileDialog
          profile={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            profiles.reload();
          }}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title={t('settings:authProfiles.deleteTitle')}
          message={
            <Trans
              t={t}
              i18nKey="settings:authProfiles.deleteMessage"
              values={{ name: deleting.name }}
              components={{ strong: <strong /> }}
            />
          }
          busy={delBusy}
          error={delErr}
          onConfirm={doDelete}
          onCancel={() => setDeleting(null)}
        />
      )}
    </>
  );
}
