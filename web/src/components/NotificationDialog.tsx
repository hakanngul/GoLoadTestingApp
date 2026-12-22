import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { APIError, api } from '../api/client';
import type { NotificationChannel, NotificationKind } from '../api/types';
import {
  EVENT_OPTIONS,
  channelToForm,
  emptyNotificationForm,
  formToRequest,
  toggleEvent,
  validateForm,
  type NotificationForm,
} from '../lib/notifications';
import { errorsFor, fieldErrors } from '../lib/schedule';
import { ErrorAlert, FieldErrors, Icon, Modal } from './ui';

/** Creates or edits a notification channel (Slack incoming webhook, Slack app or generic webhook). */
export function NotificationDialog({
  channel,
  onClose,
  onSaved,
}: {
  channel?: NotificationChannel;
  onClose: () => void;
  onSaved: (c: NotificationChannel) => void;
}) {
  const { t } = useTranslation(['settings', 'common']);
  const editing = channel !== undefined;
  const [form, setForm] = useState<NotificationForm>(() => (channel ? channelToForm(channel) : emptyNotificationForm()));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [fe, setFe] = useState<Record<string, string[]>>({});
  const set = (patch: Partial<NotificationForm>) => setForm((f) => ({ ...f, ...patch }));

  const save = async () => {
    setError(null);
    const errs = validateForm(form, editing, channel?.kind);
    if (Object.keys(errs).length > 0) {
      setFe(Object.fromEntries(Object.entries(errs).map(([k, v]) => [k, [v]])));
      return;
    }
    setFe({});
    setBusy(true);
    try {
      const req = formToRequest(form);
      onSaved(channel ? await api.updateNotification(channel.id, req) : await api.createNotification(req));
    } catch (e) {
      if (e instanceof APIError && e.details.length > 0) setFe(fieldErrors(e.details));
      setError(e);
      setBusy(false);
    }
  };

  const kind = form.kind;
  const slack = kind === 'slack';
  const app = kind === 'slack_app';
  const keepsSecret = editing && (channel.kind === 'slack_app') === app;
  const KINDS: [NotificationKind, string][] = [
    ['slack', t('settings:notifications.dialog.kindSlack')],
    ['slack_app', t('settings:notifications.dialog.kindSlackApp')],
    ['webhook', t('settings:notifications.dialog.kindWebhook')],
  ];
  return (
    <Modal
      title={
        <span className="row" style={{ gap: 8 }}>
          <Icon name="bell" size={15} />
          {editing ? t('settings:notifications.dialog.editTitle') : t('settings:notifications.dialog.newTitle')}
        </span>
      }
      onClose={onClose}
      width={560}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('common:actions.cancel')}
          </button>
          <button className="btn primary" onClick={save} disabled={busy}>
            <Icon name="check" size={13} />{' '}
            {busy ? t('common:actions.saving') : editing ? t('common:actions.saveChanges') : t('settings:notifications.dialog.add')}
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 16 }}>
        <div className="field">
          <label htmlFor="notif-name">{t('settings:notifications.dialog.name')}</label>
          <input
            id="notif-name"
            className={`input ${errorsFor(fe, 'name').length ? 'invalid' : ''}`}
            maxLength={100}
            placeholder={t('settings:notifications.dialog.namePlaceholder')}
            value={form.name}
            onChange={(e) => set({ name: e.target.value })}
            autoFocus
          />
          <FieldErrors msgs={errorsFor(fe, 'name')} />
        </div>

        <div className="field">
          <label>{t('settings:notifications.dialog.type')}</label>
          <div className="segmented" role="tablist" aria-label={t('settings:notifications.dialog.typeLabel')}>
            {KINDS.map(([k, label]) => (
              <button key={k} className={kind === k ? 'on' : ''} onClick={() => set({ kind: k })} role="tab" aria-selected={kind === k}>
                {label}
              </button>
            ))}
          </div>
          <div className="hint">
            {slack ? (
              t('settings:notifications.dialog.slackHint')
            ) : app ? (
              <Trans t={t} i18nKey="settings:notifications.dialog.appHint" components={{ b: <b />, code: <code /> }} />
            ) : (
              <Trans
                t={t}
                i18nKey="settings:notifications.dialog.webhookHint"
                values={{ example: '{"event": "run_finished", "run": {…}}' }}
                components={{ code: <code /> }}
              />
            )}
          </div>
        </div>

        {app ? (
          <>
            <div className="field">
              <label htmlFor="notif-channel">{t('settings:notifications.dialog.slackChannelId')}</label>
              <input
                id="notif-channel"
                className={`input mono ${errorsFor(fe, 'slack_channel').length ? 'invalid' : ''}`}
                spellCheck={false}
                placeholder="C0123ABCDEF"
                value={form.slack_channel}
                onChange={(e) => set({ slack_channel: e.target.value })}
              />
              <FieldErrors msgs={errorsFor(fe, 'slack_channel')} />
              <div className="hint">{t('settings:notifications.dialog.slackChannelHint')}</div>
            </div>
            <div className="field">
              <label htmlFor="notif-token">{t('settings:notifications.dialog.botToken')}</label>
              <input
                id="notif-token"
                className={`input ${errorsFor(fe, 'slack_token').length ? 'invalid' : ''}`}
                type="password"
                autoComplete="off"
                spellCheck={false}
                placeholder={keepsSecret ? t('settings:notifications.dialog.keepEmpty', { masked: channel.url_masked }) : 'xoxb-…'}
                value={form.slack_token}
                onChange={(e) => set({ slack_token: e.target.value })}
              />
              <FieldErrors msgs={errorsFor(fe, 'slack_token')} />
              <div className="hint">{t('settings:notifications.dialog.botTokenHint')}</div>
            </div>
          </>
        ) : (
          <div className="field">
            <label htmlFor="notif-url">
              {slack ? t('settings:notifications.dialog.slackUrl') : t('settings:notifications.dialog.webhookUrl')}
            </label>
            <input
              id="notif-url"
              className={`input ${errorsFor(fe, 'url').length ? 'invalid' : ''}`}
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={
                keepsSecret
                  ? t('settings:notifications.dialog.keepEmpty', { masked: channel.url_masked })
                  : slack
                    ? 'https://hooks.slack.com/services/…'
                    : 'https://'
              }
              value={form.url}
              onChange={(e) => set({ url: e.target.value })}
            />
            <FieldErrors msgs={errorsFor(fe, 'url')} />
            <div className="hint">{t('settings:notifications.dialog.urlHint')}</div>
          </div>
        )}

        <div className="field">
          <label>{t('settings:notifications.dialog.notifyWhen')}</label>
          <div className="stack" style={{ gap: 6 }}>
            {EVENT_OPTIONS.map((o) => (
              <label key={o.value} className="checkbox" title={o.hint}>
                <input
                  type="checkbox"
                  checked={form.events.includes(o.value)}
                  onChange={() => set({ events: toggleEvent(form.events, o.value) })}
                />{' '}
                {o.label}
              </label>
            ))}
          </div>
          <FieldErrors msgs={errorsFor(fe, 'events')} />
        </div>

        <div className="stack" style={{ gap: 6 }}>
          <label className="checkbox">
            <input type="checkbox" checked={form.only_failures} onChange={(e) => set({ only_failures: e.target.checked })} />{' '}
            {t('settings:notifications.dialog.onlyFailures')}
          </label>
          <label className="checkbox">
            <input type="checkbox" checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} />{' '}
            {t('settings:notifications.dialog.enabled')}
          </label>
        </div>

        <ErrorAlert error={error} title={t('settings:notifications.dialog.saveFailed')} />
      </div>
    </Modal>
  );
}
