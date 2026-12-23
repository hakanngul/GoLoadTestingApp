// UI text of the nav area. Turkish: ../tr/nav.ts (same keys).
const nav = {
  menu: {
    dashboard: 'Dashboard',
    tests: 'Tests',
    suites: 'Suites',
    runs: 'Runs',
    schedules: 'Schedules',
    reports: 'Reports',
    reportsOverview: 'Overview',
    capacity: 'Capacity',
    runReport: 'Run report',
    settings: 'Settings',
  },
  signOut: 'Sign out',
  api: {
    connecting: 'connecting…',
    version: 'API {{version}}',
    reachable: 'API reachable',
    unreachable: 'API unreachable',
  },
  sidebar: {
    expand: 'Expand sidebar',
    collapse: 'Collapse sidebar',
    collapseLabel: 'Collapse',
    openNav: 'Open navigation',
  },
  readOnly: '<b>Read-only access.</b> You can view everything, but not start runs or change anything.',
  notFound: {
    title: 'Page not found',
    back: 'Back to tests',
  },
  theme: {
    group: 'Colour theme',
    system: 'System theme',
    light: 'Light theme',
    dark: 'Dark theme',
  },
} as const;

export default nav;
