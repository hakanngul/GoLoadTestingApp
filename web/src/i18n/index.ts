// i18next setup. Components: `const { t } = useTranslation('runs')` and
// `t('title')`, or `t('common:actions.save')` for another namespace. Plain
// helpers (lib/*.ts): `import { t } from '../i18n/index.ts'`. Keys are type
// checked against the English modules in ../locales/en.
//
// Interpolation is `{{name}}`; plurals use `key_one` / `key_other` with a
// `count` option. Changing the language re-mounts the app (see LangRoot in
// main.tsx), so text computed outside React updates too.
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { en } from '../locales/en/index.ts';
import { tr } from '../locales/tr/index.ts';
import { getLang, storeLang, type Lang } from './lang.ts';

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'common';
    resources: typeof en;
  }
}

void i18next.use(initReactI18next).init({
  resources: { en, tr },
  lng: getLang(),
  fallbackLng: 'en',
  ns: Object.keys(en),
  defaultNS: 'common',
  interpolation: { escapeValue: false }, // React escapes
  initAsync: false,
  returnNull: false,
});

if (typeof document !== 'undefined') document.documentElement.lang = getLang();

export const i18n = i18next;

/** Translates outside components (always the current language). */
export const t = i18next.t.bind(i18next);

/** Switches the UI language and remembers it in this browser. */
export function changeLang(lang: Lang): void {
  storeLang(lang);
  void i18next.changeLanguage(lang);
}

export { getLang, type Lang } from './lang.ts';
