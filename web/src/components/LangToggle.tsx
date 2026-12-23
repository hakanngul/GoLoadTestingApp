import { useTranslation } from 'react-i18next';
import { changeLang } from '../i18n/index.ts';
import { LANGS, type Lang } from '../i18n/lang.ts';

/** EN | TR switch (sidebar footer, sign-in page). The choice is kept in this browser. */
export function LangToggle() {
  const { t, i18n } = useTranslation();
  const current = i18n.language as Lang;
  return (
    <div className="theme-toggle lang-toggle" role="radiogroup" aria-label={t('misc.language')}>
      {LANGS.map((l) => (
        <button
          key={l.code}
          role="radio"
          aria-checked={current === l.code}
          aria-label={l.label}
          title={l.label}
          lang={l.code}
          className={current === l.code ? 'on' : ''}
          onClick={() => current !== l.code && changeLang(l.code)}
        >
          {l.short}
        </button>
      ))}
    </div>
  );
}
