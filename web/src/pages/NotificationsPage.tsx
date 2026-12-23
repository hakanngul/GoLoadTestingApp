import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { api, errorText } from '../api/client';
import type { NotificationChannel } from '../api/types';
import { NotificationDialog } from '../components/NotificationDialog';
import { ConfirmDialog, EmptyState, ErrorAlert, Icon, Loading } from '../components/ui';
import { trServer } from '../i18n/server.ts';
import { useAsync } from '../lib/hooks';
import { KIND_LABEL, describeEvents, toggleRequest } from '../lib/notifications';

/** Outcome of the last "Send test" click per channel. */
type TestState = { busy: true } | { busy: false; ok: boolean; message: string };

/**
 * Notification channels. `embedded` renders it as a Settings tab: no page
 * title, just the description and the "New channel" button.
 */
export function NotificationsPage({ embedded = false }: { embedded?: boolean } = {}) {
  const { t } = useTranslation(['settings', 'common']);
  const channels = useAsync(() => api.listNotifications(), []);
  const [editing, setEditing] = useState<NotificationChannel | 'new' | null>(null);
  const [deleting, setDeleting] = useState<NotificationChannel | null>(null);
  const [delBusy, setDelBusy] = useState(false);
  const [delErr, setDelErr] = useState<unknown>(null);
  const [busyId, setBusyId] = useState('');
  const [actionErr, setActionErr] = useState<unknown>(null);
  const [tests, setTests] = useState<Record<string, TestState>>({});

  const list = channels.data ?? [];

  const toggle = async (c: NotificationChannel) => {
    setBusyId(c.id);
    setActionErr(null);
    try {
      const up = await api.updateNotification(c.id, toggleRequest(c));
      channels.setData(list.map((x) => (x.id === c.id ? up : x)));
    } catch (e) {
      setActionErr(e);
    } finally {
      setBusyId('');
    }
  };

  const sendTest = async (c: NotificationChannel) => {
    setTests((prev) => ({ ...prev, [c.id]: { busy: true } }));
    let state: TestState;
    try {
      const r = await api.testNotification(c.id);
      state = r.ok
        ? { busy: false, ok: true, message: t('settings:notifications.testSent') }
        : { busy: false, ok: false, message: r.error ? trServer(r.error) : t('settings:notifications.deliveryFailed') };
    } catch (e) {
      state = { busy: false, ok: false, message: errorText(e).message };
    }
    setTests((prev) => ({ ...prev, [c.id]: state }));
  };

  const doDelete = async () => {
    if (!deleting) return;
    setDelBusy(true);
    setDelErr(null);
    try {
      await api.deleteNotification(deleting.id);
      setDeleting(null);
      channels.reload();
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
          {embedded ? null : <h1>{t('settings:notifications.title')}</h1>}
          <div className="page-sub">{t('settings:notifications.sub')}</div>
        </div>
        <span className="spacer" />
        <button className="btn primary" onClick={() => setEditing('new')}>
          <Icon name="plus" size={14} /> {t('settings:notifications.newChannel')}
        </button>
      </div>

      {channels.error && !channels.data ? <ErrorAlert error={channels.error} title={t('settings:notifications.loadFailed')} /> : null}
      <ErrorAlert error={actionErr} title={t('settings:notifications.updateFailed')} />

      <div className="card">
        {channels.loading && !channels.data ? (
          <Loading />
        ) : list.length === 0 ? (
          <EmptyState title={t('settings:notifications.emptyTitle')}>
            {t('settings:notifications.empty')}{' '}
            <button className="linklike" onClick={() => setEditing('new')}>
              {t('settings:notifications.newChannel')}
            </button>
          </EmptyState>
        ) : (
          <div className="table-wrap">
            <table className="t">
              <thead>
                <tr>
                  <th>{t('settings:notifications.colChannel')}</th>
                  <th>{t('settings:notifications.colEvents')}</th>
                  <th>{t('settings:notifications.colOnlyFailures')}</th>
                  <th>{t('settings:notifications.colEnabled')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.map((c) => {
                  const test = tests[c.id];
                  return (
                    <tr key={c.id}>
                      <td className="name-cell">
                        {c.name}
                        <div className="sub muted">
                          {KIND_LABEL[c.kind]}
                          {c.slack_channel ? (
                            <>
                              {' '}
                              · <code>{c.slack_channel}</code>
                            </>
                          ) : null}{' '}
                          · <code>{c.url_masked}</code>
                        </div>
                      </td>
                      <td className="text-2">{describeEvents(c.events)}</td>
                      <td className="text-2">{c.only_failures ? t('common:misc.yes') : t('common:misc.no')}</td>
                      <td>
                        <button
                          className={`switch ${c.enabled ? 'on' : ''}`}
                          role="switch"
                          aria-checked={c.enabled}
                          aria-label={t(c.enabled ? 'settings:notifications.disableAria' : 'settings:notifications.enableAria', {
                            name: c.name,
                          })}
                          disabled={busyId === c.id}
                          onClick={() => toggle(c)}
                        >
                          <span className="switch-knob" />
                        </button>
                      </td>
                      <td className="actions">
                        {test && !test.busy && (
                          <span className={`small-text ${test.ok ? 'good' : 'bad'}`} role="status" style={{ marginRight: 8 }}>
                            {test.message}
                          </span>
                        )}
                        <button
                          className="btn sm"
                          onClick={() => sendTest(c)}
                          disabled={test?.busy === true}
                          title={t('settings:notifications.sendTestTitle')}
                        >
                          {test?.busy ? t('common:actions.sending') : t('settings:notifications.sendTest')}
                        </button>
                        <button className="btn sm ghost icon" onClick={() => setEditing(c)} title={t('common:actions.edit')} aria-label={t('settings:notifications.editAria', { name: c.name })}>
                          <Icon name="edit" size={14} />
                        </button>
                        <button
                          className="btn sm ghost icon danger"
                          onClick={() => {
                            setDelErr(null);
                            setDeleting(c);
                          }}
                          title={t('common:actions.delete')}
                          aria-label={t('settings:notifications.deleteAria', { name: c.name })}
                        >
                          <Icon name="trash" size={14} />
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
        <Trans t={t} i18nKey="settings:notifications.footnote" components={{ b: <b /> }} />
      </p>

      {editing && (
        <NotificationDialog
          channel={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            channels.reload();
          }}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title={t('settings:notifications.deleteTitle')}
          message={
            <Trans
              t={t}
              i18nKey="settings:notifications.deleteMessage"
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
