/**
 * Old URLs that moved when the menu shrank to seven items. Bookmarks and
 * links in notifications keep working through this table.
 *
 * Returns the new location (path plus query), or null when the path did not
 * move. `isAdmin` matters only for /tokens: admins manage tokens in
 * Settings, everyone else in Account.
 */
export function legacyRedirect(pathname: string, search: string, isAdmin: boolean): string | null {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  // The run report that was once called Reports 2, and the short-lived NewReports preview.
  const old = /^\/reports2\/runs\/([^/]+)$/.exec(path);
  if (old) return `/run-report/${old[1]}${search}`;
  const run = /^\/newreports\/runs\/([^/]+)$/.exec(path);
  if (run) return `/runs/${run[1]}${search}`;
  const test = /^\/newreports\/tests\/([^/]+)$/.exec(path);
  if (test) return `/reports/tests/${test[1]}${search}`;
  switch (path) {
    case '/reports2':
      return `/run-report${search}`;
    case '/newreports':
      return `/reports${search}`;
    case '/dashboard':
      return `/${search}`;
    case '/notifications':
      return '/settings?tab=notifications';
    case '/users':
      return '/settings?tab=users';
    case '/workers':
      return '/settings?tab=workers';
    case '/tokens':
      return isAdmin ? '/settings?tab=tokens' : '/account';
    default:
      return null;
  }
}
