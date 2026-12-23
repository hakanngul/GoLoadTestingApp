import { useEffect, useRef, useState } from 'react';
import { t } from '../i18n/index.ts';
import { applyTheme, loadThemePref, saveThemePref, watchSystemTheme, type ThemePref } from '../lib/theme';
import { Icon } from './ui';

const OPTIONS: { pref: ThemePref; icon: string }[] = [
  { pref: 'system', icon: 'monitor' },
  { pref: 'light', icon: 'sun' },
  { pref: 'dark', icon: 'moon' },
];

/** System | Light | Dark switch (sidebar footer). */
export function ThemeToggle() {
  const [pref, setPref] = useState<ThemePref>(loadThemePref);
  const ref = useRef(pref);
  ref.current = pref;

  useEffect(() => {
    applyTheme(pref);
  }, [pref]);
  useEffect(() => watchSystemTheme(() => ref.current), []);

  const choose = (p: ThemePref) => {
    saveThemePref(p);
    setPref(p);
  };

  return (
    <div className="theme-toggle" role="radiogroup" aria-label={t('nav:theme.group')}>
      {OPTIONS.map((o) => {
        const label = t(`nav:theme.${o.pref}`);
        return (
          <button
            key={o.pref}
            role="radio"
            aria-checked={pref === o.pref}
            aria-label={label}
            title={label}
            className={pref === o.pref ? 'on' : ''}
            onClick={() => choose(o.pref)}
          >
            <Icon name={o.icon} size={13} />
          </button>
        );
      })}
    </div>
  );
}
