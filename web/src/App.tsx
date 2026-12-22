import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Trans } from 'react-i18next';
import { Navigate, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { api, clearToken, getToken, onUnauthorized } from './api/client';
import { LangToggle } from './components/LangToggle';
import { t } from './i18n/index.ts';
import { ThemeToggle } from './components/ThemeToggle';
import { BrandLogo, Icon, Loading } from './components/ui';
import { useAsync } from './lib/hooks';
import { MeProvider, useMe } from './lib/me';
import { applyPalette, loadPalette, savePalette } from './lib/palettes';
import { legacyRedirect } from './lib/routes';
import { settingsTabs } from './lib/settingsTabs';
import { scopeAllows } from './lib/tokens';
import { ROLE_INFO, isSessionToken } from './lib/accounts';
import { NotFound } from './pages/NotFound';
import { SignInPage } from './pages/SignInPage';
import './components/dashboard/sidebar.css';

// Route-level code splitting: recharts (Run, Compare, editor profile preview)
// and the YAML parser load only with the pages that need them.
const DashboardPage = lazy(() => import('./pages/DashboardPage').then((m) => ({ default: m.DashboardPage })));
const TestsPage = lazy(() => import('./pages/TestsPage').then((m) => ({ default: m.TestsPage })));
const TestEditorPage = lazy(() => import('./pages/TestEditorPage').then((m) => ({ default: m.TestEditorPage })));
const RunsPage = lazy(() => import('./pages/RunsPage').then((m) => ({ default: m.RunsPage })));
const RunPage = lazy(() => import('./pages/RunPage').then((m) => ({ default: m.RunPage })));
const ComparePage = lazy(() => import('./pages/ComparePage').then((m) => ({ default: m.ComparePage })));
const ReportsPage = lazy(() => import('./pages/ReportsPage').then((m) => ({ default: m.ReportsPage })));
const CapacityPage = lazy(() => import('./pages/CapacityPage').then((m) => ({ default: m.CapacityPage })));
const TestReportPage = lazy(() => import('./pages/TestReportPage').then((m) => ({ default: m.TestReportPage })));
const RunReportPage = lazy(() => import('./pages/RunReportPage').then((m) => ({ default: m.RunReportPage })));
const SchedulesPage = lazy(() => import('./pages/SchedulesPage').then((m) => ({ default: m.SchedulesPage })));
const SuitesPage = lazy(() => import('./pages/SuitesPage').then((m) => ({ default: m.SuitesPage })));
const SuitePage = lazy(() => import('./pages/SuitePage').then((m) => ({ default: m.SuitePage })));
const SuiteRunPage = lazy(() => import('./pages/SuiteRunPage').then((m) => ({ default: m.SuiteRunPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const AccountPage = lazy(() => import('./pages/AccountPage').then((m) => ({ default: m.AccountPage })));

// The dashboard has its own sidebar treatment (components/dashboard/sidebar.css):
// a collapsible icon-only mode and an off-canvas drawer on narrow screens.
const SIDEBAR_KEY = 'goload.dashboard.sidebar';

function loadSidebarCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_KEY) === 'collapsed';
  } catch {
    return false;
  }
}

function saveSidebarCollapsed(collapsed: boolean) {
  try {
    localStorage.setItem(SIDEBAR_KEY, collapsed ? 'collapsed' : 'expanded');
  } catch {
    /* storage unavailable: the choice lasts for this page view only */
  }
}

/**
 * Auth gate: any API call answered with 401 swaps the whole UI for the
 * sign-in screen. After a successful sign-in the shell is remounted (new
 * `key`) so every page reloads its data with the new token.
 */
export function App() {
  const [needAuth, setNeedAuth] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const [hasToken, setHasToken] = useState(() => getToken() !== null);

  useEffect(() => onUnauthorized(() => setNeedAuth(true)), []);

  const signedIn = useCallback(() => {
    setHasToken(true);
    setNeedAuth(false);
    setEpoch((e) => e + 1);
  }, []);
  const signOut = useCallback(async () => {
    // End the server-side session too (best effort).
    if (isSessionToken(getToken())) await api.logout().catch(() => undefined);
    clearToken();
    setHasToken(false);
    setNeedAuth(true);
  }, []);

  if (needAuth) return <SignInPage onSignedIn={signedIn} />;
  return (
    <MeProvider key={epoch}>
      <Shell hasToken={hasToken} onSignOut={signOut} />
    </MeProvider>
  );
}

/** Sends an old URL to its new home (see lib/routes.ts). */
function LegacyRedirect() {
  const loc = useLocation();
  const { me, loading } = useMe();
  // /tokens depends on who is signed in, so wait for the identity.
  if (loading) return <Loading />;
  const isAdmin = me ? scopeAllows(me.scope, 'admin') : false;
  return <Navigate to={legacyRedirect(loc.pathname, loc.search, isAdmin) ?? '/'} replace />;
}

function Shell({ hasToken, onSignOut }: { hasToken: boolean; onSignOut: () => void | Promise<void> }) {
  const loc = useLocation();
  // The instance palette picked by a superadmin (Settings > Appearance).
  // The cached one is already applied by index.html; this refreshes it.
  useEffect(() => {
    applyPalette(loadPalette());
    let alive = true;
    api
      .getAppearance()
      .then((a) => {
        if (!alive) return;
        savePalette(applyPalette(a.palette));
      })
      .catch(() => undefined); // keep the cached palette
    return () => {
      alive = false;
    };
  }, []);
  const { me } = useMe();
  const canSettings = me ? settingsTabs(me.scope).length > 0 : false;
  const user = me?.kind === 'user' ? me.user : undefined;
  const health = useAsync(() => api.health(), [], 15000);
  const up = health.data?.status === 'ok';

  const isDash = loc.pathname === '/';
  const inReports = loc.pathname.startsWith('/reports') || loc.pathname.startsWith('/run-report');
  const [collapsed, setCollapsed] = useState(loadSidebarCollapsed);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const sidebarRef = useRef<HTMLElement>(null);
  const burgerRef = useRef<HTMLButtonElement>(null);
  // Tooltips for the icon-only dashboard sidebar; other pages keep their markup.
  const tip = (label: string) => (isDash ? label : undefined);
  const toggleCollapsed = () => {
    saveSidebarCollapsed(!collapsed);
    setCollapsed(!collapsed);
  };
  // Navigating closes the drawer.
  useEffect(() => {
    setDrawerOpen(false);
  }, [loc.pathname]);
  useEffect(() => {
    if (!drawerOpen) return;
    sidebarRef.current?.querySelector<HTMLElement>('a')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setDrawerOpen(false);
      burgerRef.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [drawerOpen]);

  const shellClass = ['app', isDash && 'dash-shell', isDash && collapsed && 'collapsed', isDash && drawerOpen && 'drawer-open']
    .filter(Boolean)
    .join(' ');
  return (
    <div className={shellClass}>
      <aside className="sidebar no-print" id="app-sidebar" ref={sidebarRef}>
        <div className="sidebar-inner">
          <div className="brand">
            <BrandLogo />
            {isDash && (
              <span className="brand-mark" aria-hidden="true">
                N
              </span>
            )}
          </div>
          <nav className="nav">
            <NavLink to="/" end title={tip(t('nav:menu.dashboard'))}>
              <Icon name="gauge" /> <span className="nav-label">{t('nav:menu.dashboard')}</span>
            </NavLink>
            <NavLink to="/tests" title={tip(t('nav:menu.tests'))}>
              <Icon name="tests" /> <span className="nav-label">{t('nav:menu.tests')}</span>
            </NavLink>
            <NavLink to="/suites" className={({ isActive }) => (isActive || loc.pathname.startsWith('/suite-runs') ? 'active' : '')} title={tip(t('nav:menu.suites'))}>
              <Icon name="suite" /> <span className="nav-label">{t('nav:menu.suites')}</span>
            </NavLink>
            <NavLink to="/runs" title={tip(t('nav:menu.runs'))}>
              <Icon name="runs" /> <span className="nav-label">{t('nav:menu.runs')}</span>
            </NavLink>
            <NavLink to="/schedules" title={tip(t('nav:menu.schedules'))}>
              <Icon name="calendar" /> <span className="nav-label">{t('nav:menu.schedules')}</span>
            </NavLink>
            {/* Reports: a group with its pages below it; the group link opens the overview. */}
            <NavLink
              to="/reports"
              className={() => `nav-group ${inReports ? 'section-active' : ''}`}
              title={tip(t('nav:menu.reports'))}
            >
              <Icon name="reports" /> <span className="nav-label">{t('nav:menu.reports')}</span>
            </NavLink>
            <div className="nav-sub" role="group" aria-label={t('nav:menu.reports')}>
              <NavLink
                to="/reports"
                end
                className={({ isActive }) => (isActive || loc.pathname.startsWith('/reports/tests') ? 'active' : '')}
                title={tip(t('nav:menu.reportsOverview'))}
              >
                <Icon name="file" size={14} /> <span className="nav-label">{t('nav:menu.reportsOverview')}</span>
              </NavLink>
              <NavLink to="/reports/capacity" title={tip(t('nav:menu.capacity'))}>
                <Icon name="gauge" size={14} /> <span className="nav-label">{t('nav:menu.capacity')}</span>
              </NavLink>
              <NavLink to="/run-report" title={tip(t('nav:menu.runReport'))}>
                <Icon name="activity" size={14} /> <span className="nav-label">{t('nav:menu.runReport')}</span>
              </NavLink>
            </div>
            {canSettings && (
              <NavLink to="/settings" title={tip(t('nav:menu.settings'))}>
                <Icon name="settings" /> <span className="nav-label">{t('nav:menu.settings')}</span>
              </NavLink>
            )}
          </nav>
          <div className="sidebar-bottom">
            {user && (
              <NavLink to="/account" className="nav-btn" title={isDash ? `${user.full_name} (${ROLE_INFO[user.role].label}) · ${user.email}` : user.email}>
                <Icon name="user" />
                <span className="sidebar-user" style={{ padding: 0 }}>
                  <span className="su-name">{user.full_name}</span>
                  <span className="su-role">{ROLE_INFO[user.role].label}</span>
                </span>
              </NavLink>
            )}
            {hasToken && (
              <button className="nav-btn" onClick={onSignOut} title={tip(t('nav:signOut'))}>
                <Icon name="logout" /> <span className="nav-label">{t('nav:signOut')}</span>
              </button>
            )}
            <div className="sidebar-foot" title={health.error ? t('nav:api.unreachable') : t('nav:api.reachable')}>
              <span className={`dot ${health.loading ? '' : up ? 'ok' : 'down'}`} />
              <span className="sidebar-foot-text">
                {health.loading ? t('nav:api.connecting') : up ? t('nav:api.version', { version: health.data?.version ?? '' }) : t('nav:api.unreachable')}
              </span>
              <span className="grow" />
              <LangToggle />
              <ThemeToggle />
            </div>
            {isDash && (
              <button
                type="button"
                className="nav-btn sidebar-collapse"
                onClick={toggleCollapsed}
                aria-label={collapsed ? t('nav:sidebar.expand') : t('nav:sidebar.collapse')}
                aria-expanded={!collapsed}
                aria-controls="app-sidebar"
                title={collapsed ? t('nav:sidebar.expand') : t('nav:sidebar.collapse')}
              >
                <Icon name="chevron" />
                <span className="nav-label" aria-hidden="true">
                  {t('nav:sidebar.collapseLabel')}
                </span>
              </button>
            )}
          </div>
        </div>
      </aside>
      {isDash && drawerOpen && <div className="dash-backdrop no-print" onClick={() => setDrawerOpen(false)} aria-hidden="true" />}
      <main className="main">
        {isDash && (
          <button
            type="button"
            ref={burgerRef}
            className="dash-burger no-print"
            onClick={() => setDrawerOpen(true)}
            aria-label={t('nav:sidebar.openNav')}
            aria-expanded={drawerOpen}
            aria-controls="app-sidebar"
          >
            <svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
              <path d="M2.5 4h11M2.5 8h11M2.5 12h11" />
            </svg>
          </button>
        )}
        {me?.scope === 'read' && (
          <div className="alert info readonly-banner no-print" role="status" style={{ marginBottom: 16 }}>
            <Trans t={t} i18nKey="nav:readOnly" components={{ b: <b /> }} />
          </div>
        )}
        <Suspense fallback={<Loading />}>
          <Routes>
            <Route path="/" element={<DashboardPage />} />
            <Route path="/tests" element={<TestsPage />} />
            <Route path="/tests/new" element={<TestEditorPage />} />
            <Route path="/tests/:id" element={<TestEditorPage />} />
            <Route path="/runs" element={<RunsPage />} />
            <Route path="/runs/:id" element={<RunPage />} />
            <Route path="/suites" element={<SuitesPage />} />
            <Route path="/suites/:id" element={<SuitePage />} />
            <Route path="/suite-runs/:id" element={<SuiteRunPage />} />
            <Route path="/schedules" element={<SchedulesPage />} />
            <Route path="/reports" element={<ReportsPage />} />
            <Route path="/run-report" element={<RunReportPage />} />
            <Route path="/run-report/:id" element={<RunReportPage />} />
            <Route path="/reports/capacity" element={<CapacityPage />} />
            <Route path="/reports/tests/:id" element={<TestReportPage />} />
            <Route path="/compare" element={<ComparePage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/account" element={<AccountPage />} />
            {/* Pages that moved into Settings / Account keep their old URLs working. */}
            {['/dashboard', '/notifications', '/users', '/workers', '/tokens', '/reports2', '/reports2/runs/:id', '/newreports', '/newreports/tests/:id', '/newreports/runs/:id'].map((p) => (
              <Route key={p} path={p} element={<LegacyRedirect />} />
            ))}
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>
      </main>
    </div>
  );
}
