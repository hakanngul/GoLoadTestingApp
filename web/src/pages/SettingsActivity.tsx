import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api/client';
import type { AuditEntry } from '../api/types';
import { EmptyState, ErrorAlert, Loading } from '../components/ui';
import { trServer } from '../i18n/server.ts';
import { fmtDateTime, timeAgo } from '../lib/format';
import { auditLabel } from '../lib/settings';

const PAGE = 50;

/** Settings > Activity: the audit log of changes made through the API, newest first. */
export function SettingsActivity() {
  const { t } = useTranslation(['settings', 'common']);
  const [rows, setRows] = useState<AuditEntry[] | null>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);

  const load = async (offset: number) => {
    setBusy(true);
    setErr(null);
    try {
      const page = await api.listAudit(PAGE, offset);
      setRows((cur) => (offset === 0 ? page : [...(cur ?? []), ...page]));
      setMore(page.length === PAGE);
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void load(0);
  }, []);

  if (rows === null) return err ? <ErrorAlert error={err} title={t('activity.loadFailed')} /> : <Loading />;
  return (
    <>
      <div className="card">
        {rows.length === 0 ? (
          <EmptyState title={t('activity.emptyTitle')}>{t('activity.empty')}</EmptyState>
        ) : (
          <div className="table-wrap">
            <table className="t">
              <thead>
                <tr>
                  <th>{t('activity.when')}</th>
                  <th>{t('activity.who')}</th>
                  <th>{t('activity.what')}</th>
                  <th>{t('activity.details')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((e) => (
                  <tr key={e.id}>
                    <td className="text-2" title={fmtDateTime(e.at)}>
                      {timeAgo(e.at)}
                    </td>
                    <td>{e.actor}</td>
                    <td className="name-cell">
                      {auditLabel(e.action)}
                      {e.target && <div className="sub muted">{e.target}</div>}
                    </td>
                    <td className="text-2">{trServer(e.detail)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <ErrorAlert error={err} title={t('activity.loadMoreFailed')} />
      {more && (
        <div className="settings-actions">
          <button className="btn" onClick={() => void load(rows.length)} disabled={busy}>
            {busy ? t('common:misc.loading') : t('activity.loadMore')}
          </button>
        </div>
      )}
      <p className="hint" style={{ marginTop: 10 }}>
        {t('activity.footnote')}
      </p>
    </>
  );
}
