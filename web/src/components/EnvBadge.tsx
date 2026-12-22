import { useTranslation } from 'react-i18next';
import { api } from '../api/client';
import { useAsync } from '../lib/hooks';

/**
 * The environment a run was started in. Runs from before environments have
 * none and show nothing. A run outside the default environment (e.g. "dev")
 * is shown in the warn tone so it stands out; while the default is unknown
 * (not loaded yet, or the request failed) every badge is neutral.
 */
export function EnvBadge({ name, defaultName }: { name: string | undefined; defaultName?: string }) {
  const { t } = useTranslation('runs');
  const env = (name ?? '').trim();
  if (!env) return null;
  const isDefault = defaultName !== undefined && env === defaultName;
  const tone = defaultName !== undefined && !isDefault ? 'warn' : 'info';
  return (
    <span
      className={`badge plain ${tone}`}
      title={t(isDefault ? 'env.badgeTitleDefault' : 'env.badgeTitle', { name: env })}
    >
      {env}
    </span>
  );
}

/** Name of the default environment; undefined until loaded (or when it cannot be read). */
export function useDefaultEnvironment(): string | undefined {
  const cfg = useAsync(() => api.getEnvironments(), []);
  return cfg.data?.default;
}
