// Result card of a "Find the limit" (stress) run, built from the structured
// fields of Summary.breakpoint (its `message` is English only, so it is not shown).
import { useTranslation } from 'react-i18next';
import type { Breakpoint } from '../api/types';
import { fmtInt, fmtMs, fmtRps, fmtSeconds } from '../lib/format';
import { breakpointLevel, breakpointReason, breakpointUnit, generatorCpuPct } from '../lib/stress';
import { Icon, Kpi } from './ui';

const VERDICT_TONE: Record<Breakpoint['verdict'], string> = {
  broke: 'warn',
  not_reached: 'good',
  generator_limited: 'warn',
  stopped: 'plain',
};

export function BreakpointCard({ breakpoint: b }: { breakpoint: Breakpoint }) {
  const { t } = useTranslation('runs');
  const level = fmtInt(breakpointLevel(b));
  const unit = breakpointUnit(b);
  const verdict = VERDICT_TONE[b.verdict] ? b.verdict : 'stopped';

  if (verdict === 'generator_limited') {
    const cpu = generatorCpuPct(b);
    return (
      <div className="alert warn" role="status" data-testid="breakpoint-card" data-verdict={verdict}>
        <div className="alert-title">
          <Icon name="alert" size={13} /> {t('run.breakpoint.title')} · {t('run.breakpoint.generatorTitle')}
        </div>
        <div style={{ marginTop: 4, lineHeight: 1.5 }}>
          {cpu === null ? t('run.breakpoint.generatorBodyNoCpu') : t('run.breakpoint.generatorBody', { cpu })}
        </div>
        <div className="muted" style={{ marginTop: 4 }}>
          {t('run.breakpoint.generatorSummary', { level, unit, rps: fmtRps(b.peak_rps) })}
        </div>
      </div>
    );
  }

  return (
    <div className="card" data-testid="breakpoint-card" data-verdict={verdict}>
      <div className="card-head">
        <h2>{t('run.breakpoint.title')}</h2>
        <span className={`badge ${VERDICT_TONE[verdict]}`}>{t(`run.breakpoint.verdict.${verdict}`)}</span>
      </div>
      <div className="card-body stack" style={{ gap: 12 }}>
        {verdict === 'broke' && (
          <>
            <div className="kpis">
              <Kpi label={t('run.breakpoint.lastHealthy')} value={`≈ ${level}`} unit={unit} tone="warn" />
              <Kpi label="RPS" value={fmtRps(b.rps)} sub={t('run.breakpoint.atThatLevel')} />
              <Kpi label="p95" value={fmtMs(b.p95_ms)} sub={t('run.breakpoint.atThatLevel')} />
              <Kpi label={t('run.breakpoint.bestRps')} value={fmtRps(b.peak_rps)} sub={t('run.breakpoint.bestRpsSub')} />
            </div>
            <dl className="dl">
              <dt>{t('run.breakpoint.whatBroke')}</dt>
              <dd>{breakpointReason(b) || '—'}</dd>
              {typeof b.at_s === 'number' && (
                <>
                  <dt>{t('run.breakpoint.when')}</dt>
                  <dd>{t('run.breakpoint.whenValue', { at: fmtSeconds(b.at_s) })}</dd>
                </>
              )}
            </dl>
          </>
        )}
        {verdict === 'not_reached' && (
          <>
            <div>{t('run.breakpoint.notReached', { ceiling: fmtInt(b.ceiling), unit })}</div>
            <div className="kpis">
              <Kpi label={t('run.breakpoint.reached')} value={`≈ ${level}`} unit={unit} />
              <Kpi label={t('run.breakpoint.bestRps')} value={fmtRps(b.peak_rps)} sub={t('run.breakpoint.bestRpsSub')} />
            </div>
            <div className="hint">{t('run.breakpoint.notReachedHint')}</div>
          </>
        )}
        {verdict === 'stopped' && (
          <>
            <div>
              <strong>{t('run.breakpoint.stoppedTitle')}</strong>
              <div className="hint">{t('run.breakpoint.stoppedHint')}</div>
            </div>
            <div className="kpis">
              <Kpi label={t('run.breakpoint.highestHealthy')} value={`≈ ${level}`} unit={unit} />
              <Kpi label={t('run.breakpoint.bestRps')} value={fmtRps(b.peak_rps)} sub={t('run.breakpoint.bestRpsSub')} />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
