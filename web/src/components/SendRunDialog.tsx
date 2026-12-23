import { useState } from 'react';
import { api } from '../api/client';
import type { Run } from '../api/types';
import { t } from '../i18n/index.ts';
import { useAsync } from '../lib/hooks';
import { KIND_LABEL } from '../lib/notifications';
import { EmptyState, ErrorAlert, Icon, Loading, Modal } from './ui';

/**
 * Sends a finished run to a notification channel now. Slack app channels
 * get the HTML report attached; Slack webhooks get links to the run and its
 * report. Anyone who may start runs can send; channels are managed by
 * superadmins in Settings → Notifications.
 */
export function SendRunDialog({ run, onClose, onSent }: { run: Run; onClose: () => void; onSent: (channel: string) => void }) {
  const targets = useAsync(() => api.notifyTargets(), []);
  const list = targets.data ?? [];
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const chosen = list.find((c) => c.id === pick) ?? (list.length === 1 ? list[0] : undefined);

  const send = async () => {
    if (!chosen) return;
    setBusy(true);
    setError(null);
    try {
      await api.sendRun(run.id, chosen.id);
      onSent(chosen.name);
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  };

  return (
    <Modal
      title={
        <span className="row" style={{ gap: 8 }}>
          <Icon name="bell" size={15} /> {t('runs:send.title')}
        </span>
      }
      onClose={onClose}
      width={480}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('common:actions.cancel')}
          </button>
          <button className="btn primary" onClick={send} disabled={busy || !chosen}>
            <Icon name="share" size={13} /> {busy ? t('common:actions.sending') : t('common:actions.send')}
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 14 }}>
        {targets.loading && !targets.data ? (
          <Loading />
        ) : targets.error ? (
          <ErrorAlert error={targets.error} title={t('runs:send.channelsFailed')} />
        ) : list.length === 0 ? (
          <EmptyState title={t('runs:send.noChannelsTitle')}>{t('runs:send.noChannels')}</EmptyState>
        ) : (
          <div className="field">
            <label htmlFor="send-channel">{t('runs:send.channel')}</label>
            <select id="send-channel" className="input" value={chosen?.id ?? ''} onChange={(e) => setPick(e.target.value)}>
              {!chosen && <option value="">{t('runs:send.choose')}</option>}
              {list.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} · {KIND_LABEL[c.kind]}
                </option>
              ))}
            </select>
            <div className="hint">
              {chosen?.kind === 'slack_app'
                ? t('runs:send.hintSlackApp')
                : chosen?.kind === 'slack'
                  ? t('runs:send.hintSlack')
                  : chosen
                    ? t('runs:send.hintOther')
                    : ''}
            </div>
          </div>
        )}
        <ErrorAlert error={error} title={t('runs:send.failed')} />
      </div>
    </Modal>
  );
}
