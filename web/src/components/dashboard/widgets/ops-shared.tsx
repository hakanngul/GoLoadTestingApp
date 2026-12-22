// Helpers shared by the operational widgets (ops.tsx and ops-*.tsx).
import type { ReactNode } from 'react';
import { t } from '../../../i18n/index.ts';
import { trServer } from '../../../i18n/server.ts';
import type { FocusRunData } from '../../../lib/dashboard';
import { DashCard, DashSkeleton } from '../DashCommon';
import type { DashboardModel } from '../types';

export function errText(e: unknown): string {
  if (e instanceof Error && e.message) return trServer(e.message);
  if (typeof e === 'string' && e) return trServer(e);
  return t('dashboard:kit.requestFailed');
}

/**
 * The loading / error card shown until the first data arrives. Returns null
 * once model.raw exists, so a widget renders its own content.
 */
export function gateCard(model: DashboardModel, title: ReactNode, icon: string): ReactNode | null {
  if (model.raw) return null;
  if (model.error && !model.loading) {
    return (
      <DashCard title={title} icon={icon}>
        <div className="ops-error" role="alert">
          <span>{t('dashboard:kit.couldNotLoadDetail', { error: errText(model.error) })}</span>
          <button type="button" className="btn sm" onClick={model.refresh}>
            {t('common:actions.retry')}
          </button>
        </div>
      </DashCard>
    );
  }
  return (
    <DashCard title={title} icon={icon}>
      <DashSkeleton lines={4} />
    </DashCard>
  );
}

/** "Test name · LIVE" / "Test name · last run" line for widgets that follow the focus run. */
export function FocusScope({ focus }: { focus: FocusRunData }) {
  return (
    <div className="ops-scope">
      <span className="ops-scope-name" title={focus.run.test_name}>
        {focus.run.test_name || t('dashboard:kit.unnamedTest')}
      </span>
      <span className={`dash-status ${focus.live ? 'info' : ''}`}>{focus.live ? t('dashboard:kit.live') : t('dashboard:kit.lastRun')}</span>
    </div>
  );
}
