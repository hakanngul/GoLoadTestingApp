import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api/client';
import { ErrorAlert, Icon, Loading, NotAllowed } from '../components/ui';
import { fmtDateTime } from '../lib/format';
import { useAsync } from '../lib/hooks';
import { useMe } from '../lib/me';
import { applyPalette, isPaletteId, loadPalette, PALETTES, savePalette, type PaletteId } from '../lib/palettes';
import { pickSettingsTab, settingsTabs } from '../lib/settingsTabs';
import { scopeAllows } from '../lib/tokens';

const SettingsGeneral = lazy(() => import('./SettingsGeneral').then((m) => ({ default: m.SettingsGeneral })));
const SettingsActivity = lazy(() => import('./SettingsActivity').then((m) => ({ default: m.SettingsActivity })));
const NotificationsPage = lazy(() => import('./NotificationsPage').then((m) => ({ default: m.NotificationsPage })));
const AuthProfilesPage = lazy(() => import('./AuthProfilesPage').then((m) => ({ default: m.AuthProfilesPage })));
const EnvironmentsPage = lazy(() => import('./EnvironmentsPage').then((m) => ({ default: m.EnvironmentsPage })));
const UsersPage = lazy(() => import('./UsersPage').then((m) => ({ default: m.UsersPage })));
const WorkersPage = lazy(() => import('./WorkersPage').then((m) => ({ default: m.WorkersPage })));
const SettingsCleanup = lazy(() => import('./SettingsCleanup').then((m) => ({ default: m.SettingsCleanup })));
const TokensPage = lazy(() => import('./TokensPage').then((m) => ({ default: m.TokensPage })));

/** Application settings: every tab for superadmins (and admin tokens); members see their tokens, auth profiles, environments and activity (lib/settingsTabs.ts). */
export function SettingsPage() {
  const { t } = useTranslation('settings');
  const { me, loading } = useMe();
  const [params, setParams] = useSearchParams();
  if (loading) return <Loading />;
  const tabs = settingsTabs(me?.scope);
  const tab = pickSettingsTab(tabs, params.get('tab'));
  if (!tab) {
    return (
      <NotAllowed title={t('page.title')}>{t('page.notAllowed')}</NotAllowed>
    );
  }
  const isAdmin = !me || scopeAllows(me.scope, 'admin');
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('page.title')}</h1>
          <div className="page-sub">{isAdmin ? t('page.sub') : t('page.subMember')}</div>
        </div>
      </div>
      <div className="tabs settings-tabs" role="tablist" aria-label={t('page.sectionsLabel')}>
        {tabs.map((id) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            className={tab === id ? 'on' : ''}
            onClick={() => setParams(id === tabs[0] ? {} : { tab: id }, { replace: true })}
          >
            {t(`tabs.${id}`)}
          </button>
        ))}
      </div>
      {tab === 'appearance' ? (
        <AppearanceTab />
      ) : (
        <Suspense fallback={<Loading />}>
          {tab === 'general' && <SettingsGeneral />}
          {tab === 'users' && <UsersPage embedded />}
          {tab === 'workers' && <WorkersPage embedded />}
          {tab === 'tokens' && <TokensPage embedded />}
          {tab === 'notifications' && <NotificationsPage embedded />}
          {tab === 'authProfiles' && <AuthProfilesPage />}
          {tab === 'environments' && <EnvironmentsPage />}
          {tab === 'activity' && <SettingsActivity />}
          {tab === 'cleanup' && <SettingsCleanup />}
        </Suspense>
      )}
    </>
  );
}

function AppearanceTab() {
  const { t } = useTranslation(['settings', 'common']);
  const settings = useAsync(() => api.getSettings(), []);
  const saved = settings.data?.palette;
  const [choice, setChoice] = useState<PaletteId | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [done, setDone] = useState(false);

  const current: PaletteId | null = choice ?? (isPaletteId(saved) ? saved : null);
  const dirty = choice !== null && choice !== saved;

  // Leaving the tab with an unsaved preview puts the saved palette back.
  const savedRef = useRef(saved);
  savedRef.current = saved;
  useEffect(
    () => () => {
      applyPalette(savedRef.current ?? loadPalette());
    },
    [],
  );

  const pick = (id: PaletteId) => {
    setChoice(id);
    setDone(false);
    applyPalette(id); // live preview
  };
  const revert = () => {
    setChoice(null);
    if (saved) applyPalette(saved);
  };
  const save = async () => {
    if (!choice) return;
    setBusy(true);
    setErr(null);
    try {
      const up = await api.updateSettings({ palette: choice });
      settings.setData(up);
      savePalette(isPaletteId(up.palette) ? up.palette : 'yellow');
      applyPalette(up.palette);
      setChoice(null);
      setDone(true);
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };

  if (settings.loading && !settings.data) return <Loading />;
  if (settings.error && !settings.data) return <ErrorAlert error={settings.error} title={t('shared.loadFailed')} />;

  return (
    <>
      <div className="card" style={{ padding: 16 }}>
        <h2 style={{ marginTop: 0 }}>{t('appearance.title')}</h2>
        <p className="hint" style={{ marginTop: 0 }}>
          {t('appearance.hint')}
        </p>
        <div className="palette-grid" role="radiogroup" aria-label={t('appearance.title')}>
          {PALETTES.filter((p) => !settings.data || settings.data.palettes.includes(p.id)).map((p) => (
            <button
              key={p.id}
              role="radio"
              aria-checked={current === p.id}
              className="palette-card"
              onClick={() => pick(p.id)}
            >
              <span className="palette-swatch" aria-hidden="true" title={t('appearance.lightTheme')}>
                {p.swatch.light.map((c) => (
                  <span key={c} style={{ background: c }} />
                ))}
              </span>
              <span className="palette-swatch" aria-hidden="true" title={t('appearance.darkTheme')}>
                {p.swatch.dark.map((c) => (
                  <span key={c} style={{ background: c }} />
                ))}
              </span>
              <span className="palette-name">
                {p.label}
                {saved === p.id && <span className="badge plain info">{t('appearance.current')}</span>}
              </span>
              <span className="palette-desc">{p.description}</span>
            </button>
          ))}
        </div>
        <ErrorAlert error={err} title={t('appearance.saveFailed')} />
        <div className="settings-actions">
          <button className="btn primary" onClick={save} disabled={!dirty || busy}>
            {busy ? t('common:actions.saving') : t('appearance.save')}
          </button>
          <button className="btn" onClick={revert} disabled={!dirty || busy}>
            {t('common:actions.cancel')}
          </button>
          {done && (
            <span className="small-text good" role="status">
              <Icon name="check" size={14} /> {t('shared.saved')}
            </span>
          )}
        </div>
        {settings.data?.updated_at && (
          <p className="hint" style={{ marginBottom: 0 }}>
            {settings.data.updated_by
              ? t('appearance.lastChangedBy', { when: fmtDateTime(settings.data.updated_at), who: settings.data.updated_by })
              : t('appearance.lastChanged', { when: fmtDateTime(settings.data.updated_at) })}
          </p>
        )}
      </div>
    </>
  );
}
