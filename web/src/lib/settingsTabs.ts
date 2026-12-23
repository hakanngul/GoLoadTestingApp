// Which Settings tabs a caller sees. Superadmins (admin scope) see every
// tab; members (write scope) see only the shared, read-mostly ones: their
// own API tokens, auth profiles and environments (read-only) and the
// activity log. Read / run tokens do not open Settings at all.
import { scopeAllows, type Scope } from './tokens.ts';

export type SettingsTab =
  | 'appearance'
  | 'general'
  | 'users'
  | 'workers'
  | 'tokens'
  | 'notifications'
  | 'authProfiles'
  | 'environments'
  | 'activity'
  | 'cleanup';

export const ALL_SETTINGS_TABS: SettingsTab[] = [
  'appearance',
  'general',
  'users',
  'workers',
  'tokens',
  'notifications',
  'authProfiles',
  'environments',
  'activity',
  'cleanup',
];

export const MEMBER_SETTINGS_TABS: SettingsTab[] = ['tokens', 'authProfiles', 'environments', 'activity'];

/** Tabs visible with scope; empty = Settings is not available. */
export function settingsTabs(scope: Scope | undefined): SettingsTab[] {
  if (scope === undefined || scopeAllows(scope, 'admin')) return ALL_SETTINGS_TABS;
  if (scopeAllows(scope, 'write')) return MEMBER_SETTINGS_TABS;
  return [];
}

/** The tab to show for the ?tab= value q: q when visible, else the first visible tab. */
export function pickSettingsTab(tabs: SettingsTab[], q: string | null): SettingsTab | undefined {
  return tabs.find((t) => t === q) ?? tabs[0];
}
