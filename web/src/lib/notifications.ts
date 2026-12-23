import type { NotificationChannel, NotificationEvent, NotificationKind, NotificationRequest } from '../api/types';
import { t } from '../i18n/index.ts';

// label / hint / KIND_LABEL entries are getters so they follow the UI
// language at read time (the objects are built once at module load).
export const EVENT_OPTIONS: { value: NotificationEvent; label: string; hint: string }[] = [
  {
    value: 'run_finished',
    get label() {
      return t('settings:notifications.events.runFinished.label');
    },
    get hint() {
      return t('settings:notifications.events.runFinished.hint');
    },
  },
  {
    value: 'suite_finished',
    get label() {
      return t('settings:notifications.events.suiteFinished.label');
    },
    get hint() {
      return t('settings:notifications.events.suiteFinished.hint');
    },
  },
];

export const KIND_LABEL: Record<NotificationKind, string> = {
  get slack() {
    return t('settings:notifications.kinds.slack');
  },
  get slack_app() {
    return t('settings:notifications.kinds.slackApp');
  },
  get webhook() {
    return t('settings:notifications.kinds.webhook');
  },
};

/** Editable state of the channel dialog. */
export interface NotificationForm {
  name: string;
  kind: NotificationKind;
  url: string;
  /** slack_app only. */
  slack_channel: string;
  slack_token: string;
  events: NotificationEvent[];
  only_failures: boolean;
  enabled: boolean;
}

export function emptyNotificationForm(): NotificationForm {
  return {
    name: '',
    kind: 'slack',
    url: '',
    slack_channel: '',
    slack_token: '',
    events: ['run_finished', 'suite_finished'],
    only_failures: false,
    enabled: true,
  };
}

/** The form for editing c: URL and token start empty (they are never sent to the browser). */
export function channelToForm(c: NotificationChannel): NotificationForm {
  return {
    name: c.name,
    kind: c.kind,
    url: '',
    slack_channel: c.slack_channel ?? '',
    slack_token: '',
    events: [...c.events],
    only_failures: c.only_failures,
    enabled: c.enabled,
  };
}

/** Why id is not a Slack channel id, or ''. */
export function slackChannelError(id: string): string {
  return /^[CGD][A-Z0-9]{6,}$/.test(id.trim()) ? '' : t('settings:notifications.validation.slackChannel');
}

/** Why tok is not a Slack bot token, or ''. */
export function slackTokenError(tok: string): string {
  return /^xox[bp]-[A-Za-z0-9-]{10,250}$/.test(tok.trim()) ? '' : t('settings:notifications.validation.slackToken');
}

/** "Run finished, Suite finished" in canonical order. */
export function describeEvents(events: NotificationEvent[]): string {
  const known = EVENT_OPTIONS.filter((o) => events.includes(o.value)).map((o) => o.label);
  return known.length > 0 ? known.join(', ') : t('common:misc.none');
}

/** Toggles ev in events, keeping the canonical order. */
export function toggleEvent(events: NotificationEvent[], ev: NotificationEvent): NotificationEvent[] {
  const next = events.includes(ev) ? events.filter((e) => e !== ev) : [...events, ev];
  return EVENT_OPTIONS.map((o) => o.value).filter((v) => next.includes(v));
}

/** Why url is not an acceptable webhook URL, or '' (https; http only for localhost). */
export function urlError(raw: string): string {
  const v = raw.trim();
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return t('settings:notifications.validation.urlFull');
  }
  if (u.protocol === 'https:') return '';
  if (u.protocol === 'http:') {
    const h = u.hostname.toLowerCase();
    if (h === 'localhost' || h === '127.0.0.1' || h === '[::1]') return '';
    return t('settings:notifications.validation.urlHttps');
  }
  return t('settings:notifications.validation.urlFull');
}

/**
 * Client-side validation mirroring the server. A blank URL or token is
 * fine when editing a channel of the same kind (the stored one is kept);
 * `storedKind` is the kind of the channel being edited. Keys are API field
 * names.
 */
export function validateForm(f: NotificationForm, editing: boolean, storedKind?: NotificationKind): Record<string, string> {
  const errors: Record<string, string> = {};
  const name = f.name.trim();
  if (name === '') errors.name = t('settings:notifications.validation.nameRequired');
  else if ([...name].length > 100) errors.name = t('settings:notifications.validation.nameTooLong');
  const keeps = editing && (storedKind === undefined || (storedKind === 'slack_app') === (f.kind === 'slack_app'));
  if (f.kind === 'slack_app') {
    const ce = slackChannelError(f.slack_channel);
    if (ce) errors.slack_channel = ce;
    if (f.slack_token.trim() === '') {
      if (!keeps) errors.slack_token = t('settings:notifications.validation.botTokenRequired');
    } else {
      const te = slackTokenError(f.slack_token);
      if (te) errors.slack_token = te;
    }
  } else if (f.url.trim() === '') {
    if (!keeps) errors.url = t('settings:notifications.validation.webhookRequired');
  } else {
    const e = urlError(f.url);
    if (e) errors.url = e;
  }
  if (f.events.length === 0) errors.events = t('settings:notifications.validation.pickEvent');
  return errors;
}

export function formToRequest(f: NotificationForm): NotificationRequest {
  const app = f.kind === 'slack_app';
  return {
    name: f.name.trim(),
    kind: f.kind,
    url: app ? '' : f.url.trim(),
    ...(app ? { slack_channel: f.slack_channel.trim(), slack_token: f.slack_token.trim() } : {}),
    events: f.events,
    only_failures: f.only_failures,
    enabled: f.enabled,
  };
}

/** Request that flips only the enabled flag of c (URL kept server-side). */
export function toggleRequest(c: NotificationChannel): NotificationRequest {
  return {
    name: c.name,
    kind: c.kind,
    url: '',
    ...(c.kind === 'slack_app' ? { slack_channel: c.slack_channel ?? '' } : {}),
    events: c.events,
    only_failures: c.only_failures,
    enabled: !c.enabled,
  };
}
