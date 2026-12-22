import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { APIError, api } from '../api/client';
import type { APIToken } from '../api/types';
import { McpSetupCard } from '../components/McpSetupCard';
import { TokenDialog } from '../components/TokenDialog';
import { ConfirmDialog, EmptyState, ErrorAlert, Icon, Loading, NotAllowed, PageHeader } from '../components/ui';
import { fmtDateTime, timeAgo } from '../lib/format';
import { useAsync } from '../lib/hooks';
import { useMe } from '../lib/me';
import { SCOPE_INFO, expiryLabel, fmtPrefix, isExpired, lastUsedLabel, scopeAllows } from '../lib/tokens';

function AuthDisabledCard() {
  const { t } = useTranslation('settings');
  return (
    <div className="card">
      <EmptyState title={t('tokens.offTitle')}>
        <Trans t={t} i18nKey="tokens.off" components={{ code: <code /> }} />
      </EmptyState>
    </div>
  );
}

function ScopeBadge({ scope }: { scope: APIToken['scope'] }) {
  const tone = scope === 'admin' ? 'bad' : scope === 'write' ? 'warn' : scope === 'run' ? 'info' : '';
  return (
    <span className={`badge plain ${tone}`} title={SCOPE_INFO[scope].description}>
      {scope}
    </span>
  );
}

/** `embedded` renders it as a section of Settings or Account: no page title. */
export function TokensPage({ embedded = false }: { embedded?: boolean } = {}) {
  const { t } = useTranslation('settings');
  const { me, loading: meLoading } = useMe();
  if (meLoading) return <Loading />;
  if (me && me.kind === 'none') {
    return (
      <>
        {embedded ? null : <PageHeader title={t('tokens.title')} />}
        <AuthDisabledCard />
      </>
    );
  }
  if (me && !scopeAllows(me.scope, 'admin') && me.kind !== 'user') {
    return (
      <NotAllowed title={t('tokens.title')} embedded={embedded}>
        <Trans t={t} i18nKey="tokens.needsAdmin" values={{ scope: me.scope }} components={{ b: <b /> }} />
      </NotAllowed>
    );
  }
  return <TokensList embedded={embedded} />;
}

function TokensList({ embedded }: { embedded: boolean }) {
  const { t } = useTranslation('settings');
  const { me } = useMe();
  // Members see only their own tokens; everyone else sees all with owners.
  const ownOnly = me?.kind === 'user' && me.user?.role === 'member';
  const tokens = useAsync(() => api.listTokens(), []);
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<APIToken | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);

  const list = tokens.data ?? [];
  const authOff = tokens.error instanceof APIError && tokens.error.status === 409;

  const revoke = async () => {
    if (!revoking) return;
    setBusy(true);
    setErr(null);
    try {
      await api.deleteToken(revoking.id);
      setRevoking(null);
      tokens.reload();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          {embedded ? null : <h1>{t('tokens.title')}</h1>}
          <div className="page-sub">
            {t('tokens.sub')}
            {ownOnly ? ` · ${t('tokens.ownOnly')}` : ''}
          </div>
        </div>
        <span className="spacer" />
        {!authOff && (
          <button className="btn primary" onClick={() => setCreating(true)}>
            <Icon name="plus" size={14} /> {t('tokens.newToken')}
          </button>
        )}
      </div>

      {authOff ? (
        <AuthDisabledCard />
      ) : (
        <>
          {tokens.error && !tokens.data ? <ErrorAlert error={tokens.error} title={t('tokens.loadFailed')} /> : null}
          <div className="card">
            {tokens.loading && !tokens.data ? (
              <Loading />
            ) : list.length === 0 ? (
              <EmptyState title={t('tokens.emptyTitle')}>
                {t('tokens.empty')}{' '}
                <button className="linklike" onClick={() => setCreating(true)}>
                  {t('tokens.newToken')}
                </button>
              </EmptyState>
            ) : (
              <div className="table-wrap">
                <table className="t">
                  <thead>
                    <tr>
                      <th>{t('tokens.colName')}</th>
                      <th>{t('tokens.colScope')}</th>
                      {!ownOnly && <th>{t('tokens.colOwner')}</th>}
                      <th>{t('tokens.colToken')}</th>
                      <th>{t('tokens.colCreated')}</th>
                      <th>{t('tokens.colLastUsed')}</th>
                      <th>{t('tokens.colExpires')}</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {list.map((tk) => {
                      const expired = isExpired(tk.expires_at);
                      return (
                        <tr key={tk.id}>
                          <td className="name-cell">{tk.name}</td>
                          <td>
                            <ScopeBadge scope={tk.scope} />
                          </td>
                          {!ownOnly && <td className="text-2">{tk.owner_email ?? t('tokens.masterToken')}</td>}
                          <td>
                            <code>{fmtPrefix(tk.prefix)}</code>
                          </td>
                          <td className="text-2" title={fmtDateTime(tk.created_at)}>
                            {timeAgo(tk.created_at)}
                          </td>
                          <td className="text-2" title={tk.last_used_at ? fmtDateTime(tk.last_used_at) : undefined}>
                            {lastUsedLabel(tk.last_used_at, (iso) => timeAgo(iso))}
                          </td>
                          <td className={expired ? 'bad' : 'text-2'} title={tk.expires_at ? fmtDateTime(tk.expires_at) : undefined}>
                            {expiryLabel(tk.expires_at)}
                          </td>
                          <td className="actions">
                            <button
                              className="btn sm ghost danger"
                              onClick={() => {
                                setErr(null);
                                setRevoking(tk);
                              }}
                              aria-label={t('tokens.revokeAria', { name: tk.name })}
                            >
                              <Icon name="trash" size={14} /> {t('tokens.revoke')}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          <p className="hint" style={{ marginTop: 10 }}>
            {t('tokens.footnote')}
          </p>
          <McpSetupCard />
        </>
      )}

      {creating && (
        <TokenDialog
          onClose={() => setCreating(false)}
          onCreated={() => {
            tokens.reload();
          }}
        />
      )}
      {revoking && (
        <ConfirmDialog
          title={t('tokens.revokeTitle')}
          message={<Trans t={t} i18nKey="tokens.revokeMessage" values={{ name: revoking.name }} components={{ strong: <strong /> }} />}
          busy={busy}
          error={err}
          onConfirm={revoke}
          onCancel={() => setRevoking(null)}
        />
      )}
    </>
  );
}
