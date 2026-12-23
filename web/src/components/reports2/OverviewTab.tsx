// Reports 2 > Overview: a single-screen dashboard. KPIs, the two main charts,
// SLOs, result summary, error breakdown, resources, top endpoints, error
// trend, VU profile, baseline comparison, recommendations and recent runs.
// The cards are the ones of the Performance / Diagnostics tabs in a compact
// variant where needed.
import { useMemo, type ReactNode } from 'react';
import type { TFunction } from 'i18next';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { CardPage } from '../cards/CardPage';
import { localDecimal } from '../../i18n/lang.ts';
import type { CardSpan } from '../../lib/pageLayout';
import { pageCatalog } from '../../lib/sharedCards';
import { Icon, StatusBadge } from '../ui';
import { RunLabel } from '../report';
import { fmtCompact, fmtDateTime, fmtInt, fmtMs, fmtPct, fmtRps, fmtSeconds, timeAgo } from '../../lib/format';
import { runName } from '../../lib/report';
import { referenceCaution, type Kpis, type Recommendation, type SloRow } from '../../lib/reports2';
import { ErrorTrendChart, LatencyPercentilesChart, RpsVusChart, VuProfileChart } from './R2Charts';
import { EndpointTable, ErrorBreakdownCard, ResourcesCard, SLICE_PARAM } from './DiagnosticsTab';
import {
  fmtSignedPct,
  fmtSignedPP,
  fmtSloValue,
  fmtTimeRange,
  fmtWholePct,
  Meter,
  r2Card,
  R2Card,
  R2Empty,
  type R2CardKey,
  type R2Model,
  type R2Reference,
} from './R2Common';

/** The card catalog; built when the tab renders so the text follows the language. */
function buildCatalog(t: TFunction<'reports'>) {
  const c = (id: string, key: R2CardKey, spans: CardSpan[], span: CardSpan) => r2Card(t, id, key, spans, span);
  return pageCatalog([
    c('r2-kpis', 'kpis', [12], 12),
    c('r2-rps-vus', 'rpsVus', [6, 8, 12], 6),
    c('r2-latency', 'latency', [6, 8, 12], 6),
    c('r2-slo', 'slo', [3, 4, 6], 3),
    c('r2-result', 'result', [3, 4, 6], 3),
    c('r2-errors', 'errors', [3, 4, 6, 12], 3),
    c('r2-resources', 'resources', [3, 4, 6], 3),
    c('r2-endpoints', 'topEndpoints', [6, 8, 12], 6),
    c('r2-error-trend', 'errorTrend', [3, 4, 6, 12], 3),
    c('r2-vu-profile', 'vuProfile', [3, 4, 6, 12], 3),
    c('r2-baseline', 'baseline', [4, 6, 8, 12], 6),
    c('r2-recs', 'recs', [4, 6, 8, 12], 6),
    c('r2-recent', 'recent', [6, 8, 12], 12),
  ]);
}

export function OverviewTab({ m, now }: { m: R2Model; now: number }) {
  const { t } = useTranslation('reports');
  const catalog = useMemo(() => buildCatalog(t), [t]);
  const [params, setParams] = useSearchParams();
  const diagnostics = (slice?: string) => {
    const next = new URLSearchParams(params);
    next.set('tab', 'diagnostics');
    if (slice) next.set(SLICE_PARAM, slice);
    else next.delete(SLICE_PARAM);
    return next;
  };
  return (
    <CardPage
      pageId="reports2.overview"
      catalog={catalog}
      own={{
        'r2-kpis': () => <KpiGrid m={m} />,
        'r2-rps-vus': () => <RpsVusChart rows={m.rows} />,
        'r2-latency': () => <LatencyPercentilesChart rows={m.rows} hasP90={m.hasP90} />,
        'r2-slo': () => <SloCard rows={m.slo} />,
        'r2-result': () => <ResultSummaryCard k={m.kpis} />,
        'r2-errors': () => <ErrorBreakdownCard m={m} onPick={(key) => setParams(diagnostics(key), { replace: true })} />,
        'r2-resources': () => <ResourcesCard m={m} compact />,
        'r2-endpoints': () => <EndpointTable rows={m.endpoints} limit={5} viewAllTo={`?${diagnostics().toString()}`} />,
        'r2-error-trend': () => <ErrorTrendChart rows={m.rows} height={200} totalErrors={m.kpis.errors} />,
        'r2-vu-profile': () => <VuProfileChart rows={m.rows} targetUnit={m.targetUnit} height={200} />,
        'r2-baseline': () => <BaselineCard reference={m.reference} runId={m.run.id} />,
        'r2-recs': () => <RecommendationsCard items={m.recommendations} />,
        'r2-recent': () => <RecentRunsCard runs={m.sameTest} currentId={m.run.id} now={now} />,
      }}
    />
  );
}

// ---------- KPIs ----------

function R2Kpi({
  icon,
  label,
  value,
  unit,
  sub,
  tone,
}: {
  icon: string;
  label: string;
  value: ReactNode;
  unit?: string;
  sub: ReactNode;
  tone?: 'good' | 'warn' | 'bad';
}) {
  return (
    <div className={`r2-kpi ${tone ?? ''}`}>
      <div className="r2-kpi-head">
        <span className="r2-kpi-icon">
          <Icon name={icon} size={14} />
        </span>
        <span className="r2-kpi-label">{label}</span>
      </div>
      <div className="r2-kpi-value num">
        {value}
        {unit && <span className="r2-kpi-unit">{unit}</span>}
      </div>
      <div className="r2-kpi-sub">{sub}</div>
    </div>
  );
}

function rateTone(errorRate: number): 'good' | 'warn' | 'bad' {
  return errorRate > 0.05 ? 'bad' : errorRate > 0.01 ? 'warn' : 'good';
}

export function KpiGrid({ m }: { m: R2Model }) {
  const { t } = useTranslation('reports');
  const k = m.kpis;
  const perMin = k.durationSec > 0 ? k.totalRequests / (k.durationSec / 60) : NaN;
  const tone = rateTone(k.errorRate);
  return (
    <div className="r2-kpis" aria-label={t('r2.cards.kpis.title')}>
      <R2Kpi icon="clock" label={t('r2.kpi.duration')} value={fmtSeconds(k.durationSec)} sub={fmtTimeRange(m.run, k.durationSec)} />
      <R2Kpi
        icon="reports"
        label={t('r2.kpi.totalRequests')}
        value={fmtInt(k.totalRequests)}
        sub={Number.isFinite(perMin) ? t('r2.kpi.perMin', { n: fmtCompact(perMin) }) : '—'}
      />
      <R2Kpi
        icon="activity"
        label={t('r2.kpi.avgRps')}
        value={fmtRps(k.avgRps)}
        unit={t('unit.reqPerSec')}
        sub={t('r2.kpi.peak', { n: fmtRps(k.peakRps) })}
      />
      <R2Kpi
        icon="check"
        label={t('r2.kpi.successRate')}
        value={k.totalRequests ? fmtPct(k.successRate) : '—'}
        tone={k.totalRequests ? tone : undefined}
        sub={t('r2.kpi.successSub', { ok: fmtInt(k.successes), total: fmtInt(k.totalRequests) })}
      />
      <R2Kpi
        icon="alert"
        label={t('metric.errorRate')}
        value={k.totalRequests ? (k.errorRate === 0 ? t('fmt.pct', { value: localDecimal('0.0') }) : fmtPct(k.errorRate)) : '—'}
        tone={k.totalRequests && tone !== 'good' ? tone : undefined}
        sub={t('charts.errorCount', { count: k.errors, n: fmtInt(k.errors) })}
      />
      <R2Kpi icon="gauge" label={t('r2.kpi.p95')} value={fmtMs(k.p95Ms)} sub={`P99 ${fmtMs(k.p99Ms)}`} />
    </div>
  );
}

// ---------- SLO ----------

export function SloCard({ rows }: { rows: SloRow[] }) {
  const { t } = useTranslation('reports');
  const passed = rows.filter((r) => r.passed).length;
  return (
    <R2Card
      title={t('r2.cards.slo.title')}
      icon="flag"
      extra={
        rows.length > 0 ? (
          <span className={`badge ${passed === rows.length ? 'good' : 'bad'}`}>
            {t('r2.slo.met', { passed, total: rows.length })}
          </span>
        ) : undefined
      }
    >
      {rows.length === 0 ? (
        <R2Empty>{t('r2.slo.none')}</R2Empty>
      ) : (
        <ul className="r2-slo">
          {rows.map((r, i) => {
            const tone = !r.passed ? 'bad' : r.used > 0.8 ? 'warn' : 'good';
            return (
              <li key={i} className="r2-slo-row">
                <span
                  className={`r2-slo-icon ${r.passed ? 'good' : 'bad'}`}
                  aria-label={r.passed ? t('r2.slo.metShort') : t('r2.slo.notMet')}
                  role="img"
                >
                  <Icon name={r.passed ? 'check' : 'x'} size={12} />
                </span>
                <div className="r2-slo-main">
                  <div className="r2-slo-top">
                    <span className="r2-slo-label">
                      {r.label}
                      {r.regression && <span className="badge plain info">{t('slo.vsBaseline')}</span>}
                    </span>
                    <span className={`num r2-slo-actual ${r.passed ? '' : 'bad'}`}>{fmtSloValue(r.metric, r.actual)}</span>
                  </div>
                  <Meter value={r.used} tone={tone} label={t('r2.slo.budgetAria', { label: r.label, pct: fmtWholePct(r.used) })} />
                  <div className="hint">
                    {t('r2.slo.budgetHint', { pct: fmtWholePct(r.used), target: fmtSloValue(r.metric, r.target) })}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </R2Card>
  );
}

// ---------- result summary ----------

export function ResultSummaryCard({ k }: { k: Kpis }) {
  const { t } = useTranslation('reports');
  const items: { label: string; value: string; tone?: string }[] = [
    { label: t('r2.result.successful'), value: fmtInt(k.successes), tone: 'good' },
    { label: t('r2.result.failed'), value: fmtInt(k.errors), tone: k.errors > 0 ? 'bad' : undefined },
    { label: t('r2.result.slowest'), value: fmtMs(k.maxMs) },
    { label: t('r2.result.mean'), value: fmtMs(k.meanMs) },
    { label: t('r2.result.median'), value: fmtMs(k.p50Ms) },
  ];
  return (
    <R2Card title={t('r2.cards.result.title')} icon="reports">
      <dl className="r2-summary">
        {items.map((it) => (
          <div key={it.label} className="r2-summary-row">
            <dt>{it.label}</dt>
            <dd className={`num ${it.tone ?? ''}`}>{it.value}</dd>
          </div>
        ))}
      </dl>
      {k.totalRequests > 0 && (
        <div className="r2-split" aria-hidden="true">
          <div className="r2-split-good" style={{ width: `${k.successRate * 100}%` }} />
          <div className="r2-split-bad" style={{ width: `${k.errorRate * 100}%` }} />
        </div>
      )}
    </R2Card>
  );
}

// ---------- baseline comparison ----------

function DiffTile({
  label,
  value,
  text,
  lowerIsBetter,
  eps,
}: {
  label: string;
  /** Signed change; null = not comparable. */
  value: number | null;
  text: string;
  lowerIsBetter: boolean;
  /** Below this the change counts as "no change". */
  eps: number;
}) {
  const { t } = useTranslation('reports');
  let tone = 'same';
  let icon = '';
  if (value !== null && Number.isFinite(value) && Math.abs(value) > eps) {
    icon = value > 0 ? 'up' : 'down';
    const better = lowerIsBetter ? value < 0 : value > 0;
    tone = better ? 'good' : 'bad';
  }
  return (
    <div className={`r2-diff ${tone}`}>
      <div className="r2-diff-label">{label}</div>
      <div className="r2-diff-value num">
        {icon && <Icon name={icon} size={13} />}
        {text}
      </div>
      <div className="r2-diff-hint">{lowerIsBetter ? t('r2.baseline.lowerBetter') : t('r2.baseline.higherBetter')}</div>
    </div>
  );
}

export function BaselineCard({ reference, runId }: { reference: R2Reference; runId: string }) {
  const { t } = useTranslation('reports');
  if (reference.state !== 'ready') {
    return (
      <R2Card title={t('r2.cards.baseline.title')} icon="compare">
        {reference.state === 'loading' ? (
          <div className="loading">
            <span className="spinner" /> {t('r2.baseline.loading')}
          </div>
        ) : reference.state === 'error' ? (
          <R2Empty title={t('r2.baseline.errorTitle')}>{t('r2.baseline.errorBody')}</R2Empty>
        ) : (
          <R2Empty title={t('r2.baseline.noneTitle')}>{t('r2.baseline.noneBody')}</R2Empty>
        )}
      </R2Card>
    );
  }
  const { diff, run: ref, source } = reference;
  return (
    <R2Card
      title={t('r2.cards.baseline.title')}
      icon="compare"
      extra={
        <Link className="btn ghost sm" to={`/compare?runs=${encodeURIComponent(`${ref.id},${runId}`)}`}>
          {t('r2.baseline.compare')}
        </Link>
      }
    >
      <div className="r2-diffs">
        <DiffTile label="RPS" value={diff.rps} text={fmtSignedPct(diff.rps)} lowerIsBetter={false} eps={0.005} />
        <DiffTile label="P95" value={diff.p95} text={fmtSignedPct(diff.p95)} lowerIsBetter eps={0.005} />
        <DiffTile label={t('metric.errorRate')} value={diff.errorRatePP} text={fmtSignedPP(diff.errorRatePP)} lowerIsBetter eps={0.00005} />
        <DiffTile
          label={t('r2.kpi.successRate')}
          value={diff.successRatePP}
          text={fmtSignedPP(diff.successRatePP)}
          lowerIsBetter={false}
          eps={0.00005}
        />
      </div>
      {referenceCaution(ref) && (
        <div className="alert warn" role="note" style={{ marginBottom: 10 }}>
          {referenceCaution(ref)}
        </div>
      )}
      <div className="hint r2-diff-caption">
        <Trans
          t={t}
          i18nKey={source === 'baseline' ? 'r2.baseline.captionBaseline' : 'r2.baseline.captionPrevious'}
          values={{ name: runName(ref) }}
          components={{ a: <Link to={`/runs/${ref.id}`} /> }}
        />
      </div>
    </R2Card>
  );
}

// ---------- recommendations ----------

const REC_ICON: Record<Recommendation['tone'], string> = { good: 'check', warn: 'alert', bad: 'x' };

export function RecommendationsCard({ items }: { items: Recommendation[] }) {
  const { t } = useTranslation('reports');
  return (
    <R2Card title={t('r2.cards.recs.title')} icon="bulb">
      {items.length === 0 ? (
        <R2Empty>{t('r2.recs.none')}</R2Empty>
      ) : (
        <ul className="r2-recs">
          {items.map((r, i) => (
            <li key={i} className={`r2-rec ${r.tone}`}>
              <span className="r2-rec-icon">
                <Icon name={REC_ICON[r.tone]} size={12} />
              </span>
              <span>{r.text}</span>
            </li>
          ))}
        </ul>
      )}
    </R2Card>
  );
}

// ---------- recent runs ----------

export function RecentRunsCard({ runs, currentId, now }: { runs: R2Model['sameTest']; currentId: string; now: number }) {
  const { t } = useTranslation('reports');
  return (
    <R2Card title={t('r2.cards.recent.title')} icon="runs" bodyClass="">
      {runs.length === 0 ? (
        <R2Empty>{t('r2.recent.none')}</R2Empty>
      ) : (
        <div className="recent-list">
          {runs.slice(0, 6).map((r) => (
            <Link
              key={r.id}
              to={`/runs/${r.id}`}
              className={`recent-item r2-recent ${r.id === currentId ? 'on' : ''}`}
              aria-current={r.id === currentId ? 'page' : undefined}
            >
              <StatusBadge status={r.status} />
              <span className="recent-name">
                <span className="recent-test">{runName(r)}</span>
                <RunLabel label={r.id === currentId ? t('r2.recent.thisRun') : ''} />
              </span>
              <span className="num text-2 recent-p95">{r.summary ? `p95 ${fmtMs(r.summary.p95_ms)}` : ''}</span>
              <span className="muted recent-when" title={fmtDateTime(r.started_at)}>
                {timeAgo(r.started_at, now)}
              </span>
            </Link>
          ))}
        </div>
      )}
    </R2Card>
  );
}
