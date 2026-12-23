// English UI text, one module per namespace. Add a key here and the same
// key to ../tr (the Turkish modules are typed against these).
import auth from './auth.ts';
import common from './common.ts';
import dashboard from './dashboard.ts';
import nav from './nav.ts';
import reports from './reports.ts';
import runs from './runs.ts';
import settings from './settings.ts';
import suites from './suites.ts';
import tests from './tests.ts';

export const en = { common, nav, dashboard, tests, suites, runs, reports, settings, auth };
export type Namespace = keyof typeof en;
