import { useState, type ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { api } from '../api/client';
import type { RetentionPreview, Settings, UpdateSettingsRequest } from '../api/types';
import { ConfirmDialog, ErrorAlert, Icon, Loading } from '../components/ui';
import { fmtDateTime } from '../lib/format';
import { useAsync } from '../lib/hooks';
import { allowlistText, allowsAll, describeRetention, parseAllowlistInput, sameEntries } from '../lib/settings';

/** Where a value comes from: saved in this screen, or the flag / environment the server started with. */
function SourceBadge({ source }: { source: 'ui' | 'startup' }) {
  const { t } = useTranslation('settings');
  return source === 'ui' ? (
    <span className="badge plain info" title={t('shared.sourceUiTitle')}>
      {t('shared.sourceUi')}
    </span>
  ) : (
    <span className="badge plain" title={t('shared.sourceStartupTitle')}>
      {t('shared.sourceStartup')}
    </span>
  );
}

/**
 * Shared behaviour of one settings card: runs the save, keeps the busy /
 * error / "Saved" state and hands the fresh settings back.
 */
function useSave(onSaved: (s: Settings) => void) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [done, setDone] = useState(false);
  const save = async (req: UpdateSettingsRequest) => {
    setBusy(true);
    setErr(null);
    setDone(false);
    try {
      onSaved(await api.updateSettings(req));
      setDone(true);
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  return { busy, err, done, save, reset: () => setDone(false) };
}

function Card({ title, source, children }: { title: string; source: 'ui' | 'startup'; children: ReactNode }) {
  return (
    <div className="card settings-card">
      <div className="settings-card-head">
        <h2>{title}</h2>
        <SourceBadge source={source} />
      </div>
      {children}
    </div>
  );
}

function Actions({ dirty, busy, done, onSave, onCancel }: { dirty: boolean; busy: boolean; done: boolean; onSave: () => void; onCancel: () => void }) {
  const { t } = useTranslation(['settings', 'common']);
  return (
    <div className="settings-actions">
      <button className="btn primary" onClick={onSave} disabled={!dirty || busy}>
        {busy ? t('common:actions.saving') : t('common:actions.save')}
      </button>
      <button className="btn" onClick={onCancel} disabled={!dirty || busy}>
        {t('common:actions.cancel')}
      </button>
      {done && !dirty && (
        <span className="small-text good" role="status">
          <Icon name="check" size={14} /> {t('shared.saved')}
        </span>
      )}
    </div>
  );
}

/** Settings > General: data retention, public URL and the target allowlist. */
export function SettingsGeneral() {
  const { t } = useTranslation('settings');
  const settings = useAsync(() => api.getSettings(), []);
  if (settings.loading && !settings.data) return <Loading />;
  if (settings.error && !settings.data) return <ErrorAlert error={settings.error} title={t('shared.loadFailed')} />;
  const s = settings.data;
  if (!s) return null;
  const apply = (up: Settings) => settings.setData(up);
  return (
    <div className="stack" style={{ gap: 16 }}>
      {!s.runtime_available && (
        <div className="alert info" role="status">
          {t('general.readOnly')}
        </div>
      )}
      <AllowlistCard s={s} onSaved={apply} />
      <RetentionCard s={s} onSaved={apply} />
      <PublicUrlCard s={s} onSaved={apply} />
      {s.updated_at && (
        <p className="hint" style={{ margin: 0 }}>
          {s.updated_by
            ? t('general.lastChangeBy', { when: fmtDateTime(s.updated_at), who: s.updated_by })
            : t('general.lastChange', { when: fmtDateTime(s.updated_at) })}
        </p>
      )}
    </div>
  );
}

function AllowlistCard({ s, onSaved }: { s: Settings; onSaved: (s: Settings) => void }) {
  const { t } = useTranslation('settings');
  const [text, setText] = useState<string | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);
  const { busy, err, done, save, reset } = useSave((up) => {
    onSaved(up);
    setText(null);
    setConfirmAll(false);
  });
  const entries = parseAllowlistInput(text ?? allowlistText(s.allowlist));
  const dirty = text !== null && !sameEntries(entries, s.allowlist);
  const star = allowsAll(entries);
  const problem = entries.length === 0 ? t('general.allowlist.needEntry') : star && !confirmAll ? t('general.allowlist.needConfirm') : '';
  return (
    <Card title={t('general.allowlist.title')} source={s.sources.allowlist}>
      <p className="hint" style={{ marginTop: 0 }}>
        <Trans t={t} i18nKey="general.allowlist.hint" components={{ code: <code /> }} />
      </p>
      <textarea
        className="input mono"
        rows={Math.min(10, Math.max(4, entries.length + 1))}
        spellCheck={false}
        aria-label={t('general.allowlist.title')}
        value={text ?? allowlistText(s.allowlist)}
        disabled={!s.runtime_available}
        onChange={(e) => {
          setText(e.target.value);
          reset();
        }}
      />
      {star && (
        <label className="checkbox" style={{ marginTop: 8 }}>
          <input type="checkbox" checked={confirmAll} onChange={(e) => setConfirmAll(e.target.checked)} />{' '}
          <Trans t={t} i18nKey="general.allowlist.confirmAll" components={{ b: <b /> }} />
        </label>
      )}
      <ErrorAlert error={err} title={t('general.allowlist.saveFailed')} />
      {dirty && problem && (
        <p className="hint bad" role="alert" style={{ marginBottom: 0 }}>
          {problem}
        </p>
      )}
      <Actions
        dirty={dirty && !problem}
        busy={busy}
        done={done}
        onSave={() => save({ allowlist: entries, confirm_allow_all: star && confirmAll })}
        onCancel={() => {
          setText(null);
          setConfirmAll(false);
        }}
      />
    </Card>
  );
}

const QUICK_RETENTION = ['30d', '90d', '180d', '365d', ''];

function RetentionCard({ s, onSaved }: { s: Settings; onSaved: (s: Settings) => void }) {
  const { t } = useTranslation('settings');
  const [value, setValue] = useState<string | null>(null);
  const [preview, setPreview] = useState<RetentionPreview | null>(null);
  const [previewErr, setPreviewErr] = useState<unknown>(null);
  const [confirm, setConfirm] = useState<RetentionPreview | null>(null);
  const { busy, err, done, save, reset } = useSave((up) => {
    onSaved(up);
    setValue(null);
    setPreview(null);
    setConfirm(null);
  });
  const cur = value ?? s.retention;
  const dirty = value !== null && value.trim() !== s.retention;

  const edit = (v: string) => {
    setValue(v);
    setPreview(null);
    setPreviewErr(null);
    reset();
  };
  const runPreview = async (): Promise<RetentionPreview | null> => {
    setPreviewErr(null);
    try {
      const p = await api.previewRetention(cur.trim());
      setPreview(p);
      return p;
    } catch (e) {
      setPreviewErr(e);
      return null;
    }
  };
  // Saving a retention that deletes runs asks first.
  const startSave = async () => {
    const p = await runPreview();
    if (!p) return;
    if (p.count > 0) setConfirm(p);
    else await save({ retention: cur.trim() === '' ? '0' : cur.trim() });
  };

  return (
    <Card title={t('general.retention.title')} source={s.sources.retention}>
      <p className="hint" style={{ marginTop: 0 }}>
        <Trans
          t={t}
          i18nKey="general.retention.hint"
          values={{ current: describeRetention(s.retention) }}
          components={{ b: <b /> }}
        />
      </p>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <input
          className="input"
          style={{ maxWidth: 220 }}
          aria-label={t('general.retention.label')}
          placeholder={t('general.retention.placeholder')}
          spellCheck={false}
          value={cur}
          disabled={!s.runtime_available}
          onChange={(e) => edit(e.target.value)}
        />
        {QUICK_RETENTION.map((q) => (
          <button key={q || 'forever'} className="btn sm" disabled={!s.runtime_available} onClick={() => edit(q)}>
            {q || t('general.retention.forever')}
          </button>
        ))}
        <button className="btn sm" disabled={!s.runtime_available || cur.trim() === ''} onClick={() => void runPreview()}>
          {t('general.retention.preview')}
        </button>
      </div>
      <ErrorAlert error={previewErr} title={t('general.retention.previewFailed')} />
      {preview && (
        <p className="hint" role="status" style={{ marginBottom: 0 }}>
          {preview.retention === ''
            ? t('general.retention.previewNothing')
            : preview.count === 0
              ? t('general.retention.previewNone', { retention: preview.retention })
              : t('general.retention.previewSome', {
                  count: preview.count,
                  retention: preview.retention,
                  examples: preview.oldest
                    .slice(0, 3)
                    .map((r) => `${r.test_name} (${fmtDateTime(r.started_at)})`)
                    .join(', '),
                })}
        </p>
      )}
      <ErrorAlert error={err} title={t('general.retention.saveFailed')} />
      <Actions dirty={dirty} busy={busy} done={done} onSave={() => void startSave()} onCancel={() => edit(s.retention)} />
      {confirm && (
        <ConfirmDialog
          title={t('general.retention.confirmTitle')}
          confirmLabel={t('general.retention.confirmLabel')}
          message={
            <Trans
              t={t}
              i18nKey="general.retention.confirmMessage"
              count={confirm.count}
              values={{ retention: confirm.retention }}
              components={{ b: <b /> }}
            />
          }
          busy={busy}
          error={err}
          onConfirm={() => void save({ retention: cur.trim() })}
          onCancel={() => setConfirm(null)}
        />
      )}
    </Card>
  );
}

function PublicUrlCard({ s, onSaved }: { s: Settings; onSaved: (s: Settings) => void }) {
  const { t } = useTranslation('settings');
  const [value, setValue] = useState<string | null>(null);
  const { busy, err, done, save, reset } = useSave((up) => {
    onSaved(up);
    setValue(null);
  });
  const cur = value ?? s.public_url;
  const dirty = value !== null && value.trim().replace(/\/+$/, '') !== s.public_url;
  return (
    <Card title={t('general.publicUrl.title')} source={s.sources.public_url}>
      <p className="hint" style={{ marginTop: 0 }}>
        <Trans t={t} i18nKey="general.publicUrl.hint" components={{ code: <code /> }} />
      </p>
      <input
        className="input"
        style={{ maxWidth: 420 }}
        type="url"
        aria-label={t('general.publicUrl.title')}
        placeholder="https://goload.example.com"
        spellCheck={false}
        value={cur}
        disabled={!s.runtime_available}
        onChange={(e) => {
          setValue(e.target.value);
          reset();
        }}
      />
      <ErrorAlert error={err} title={t('general.publicUrl.saveFailed')} />
      <Actions dirty={dirty} busy={busy} done={done} onSave={() => save({ public_url: cur.trim() })} onCancel={() => setValue(null)} />
    </Card>
  );
}
