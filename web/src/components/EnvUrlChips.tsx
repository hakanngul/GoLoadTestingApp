import { useTranslation } from 'react-i18next';
import { api } from '../api/client';
import { leadingEnvKey, replaceBasePart, urlChips } from '../lib/environments';
import { useAsync } from '../lib/hooks';
import '../pages/environments.css';

/**
 * Clickable {{env.KEY}} chips of the url variables (Settings › Environments)
 * under a URL / base_url field. A click puts the reference in place of the
 * base part of the field; the path stays. The tooltip shows the base
 * environment's address. Renders nothing when there are no url variables or
 * they cannot be loaded (the field works as before).
 */
export function EnvUrlChips({ value, onPick }: { value: string; onPick: (next: string) => void }) {
  const { t } = useTranslation('tests');
  const cfg = useAsync(() => api.getEnvironments(), []);
  const chips = urlChips(cfg.data);
  if (chips.length === 0) return null;
  const active = leadingEnvKey(value);
  return (
    <div className="env-chips">
      <div className="hint">{t('envChips.hint')}</div>
      <div className="env-chip-row" role="group" aria-label={t('envChips.label')}>
        {chips.map((c) => {
          const tip = [c.value || t('envChips.noBaseValue'), c.description].filter(Boolean).join(' · ');
          return (
            <button
              key={c.key}
              type="button"
              className={`env-chip mono ${active === c.key ? 'on' : ''}`}
              title={tip}
              aria-pressed={active === c.key}
              onClick={() => onPick(replaceBasePart(value, c.ref))}
            >
              {c.ref}
            </button>
          );
        })}
      </div>
    </div>
  );
}
