// Shared helpers of the core dashboard widgets: the loading / error gate and
// small formatters. Not a widget itself.
import type { ReactNode } from 'react';
import { errorText } from '../../../api/client';
import { t } from '../../../i18n/index.ts';
import { DashEmpty, DashSkeleton } from '../DashCommon';
import type { DashboardModel } from '../types';
import './core.css';

/** Error rate (fraction) above which a value is shown in the "bad" colour. */
export const ERROR_RATE_BAD = 0.01;

/**
 * Body of a widget while there is nothing to draw yet: a skeleton while the
 * first load runs, a message with Retry when it failed. null when the widget
 * has data and should render itself.
 */
export function gateBody(model: DashboardModel, lines = 3): ReactNode | null {
  if (model.raw) return null;
  if (model.error && !model.loading) {
    return (
      <DashEmpty
        title={t('dashboard:kit.couldNotLoad')}
        action={
          <button type="button" className="btn sm" onClick={model.refresh}>
            {t('common:actions.retry')}
          </button>
        }
      >
        <span>{errorText(model.error).message}</span>
      </DashEmpty>
    );
  }
  return <DashSkeleton lines={lines} />;
}

/** Error rate as text with the bad colour class when above 1%. */
export function errorRateClass(rate: number | null): string {
  return rate !== null && rate > ERROR_RATE_BAD ? 'core-bad' : '';
}

/** RFC 3339 time a run ended (or started, when it has not finished). */
export function runEndIso(run: { started_at: string; finished_at?: string }): string {
  return run.finished_at ?? run.started_at;
}
