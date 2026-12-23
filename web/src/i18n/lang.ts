// The UI language, kept in the browser (localStorage "goload.lang"). This
// module has no dependencies so plain helpers (lib/format.ts) can read the
// language without loading i18next.

export type Lang = 'en' | 'tr';

export const LANGS: { code: Lang; label: string; short: string }[] = [
  { code: 'en', label: 'English', short: 'EN' },
  { code: 'tr', label: 'Türkçe', short: 'TR' },
];

const KEY = 'goload.lang';

function isLang(v: unknown): v is Lang {
  return v === 'en' || v === 'tr';
}

/** Saved choice, else the browser language (Turkish → tr), else en. */
function detect(): Lang {
  if (typeof window === 'undefined') return 'en'; // node tests
  try {
    const saved = window.localStorage.getItem(KEY);
    if (isLang(saved)) return saved;
  } catch {
    /* storage disabled */
  }
  const nav = typeof navigator !== 'undefined' ? (navigator.languages?.[0] ?? navigator.language ?? '') : '';
  return nav.toLowerCase().startsWith('tr') ? 'tr' : 'en';
}

let current: Lang = detect();

export function getLang(): Lang {
  return current;
}

/** Stores lang; i18n.changeLang also switches i18next. */
export function storeLang(lang: Lang): void {
  current = lang;
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(KEY, lang);
  } catch {
    /* storage disabled: the choice lasts for this page only */
  }
  document.documentElement.lang = lang;
}

/** Locale for numbers: tr-TR uses 1.234,5. */
export function numberLocale(): string {
  return current === 'tr' ? 'tr-TR' : 'en-US';
}

/** Locale for dates and times. */
export function dateLocale(): string {
  return current === 'tr' ? 'tr-TR' : 'en-GB';
}

/** Writes a number produced with toFixed in the current language (decimal comma in Turkish). */
export function localDecimal(s: string): string {
  return current === 'tr' ? s.replace('.', ',') : s;
}
