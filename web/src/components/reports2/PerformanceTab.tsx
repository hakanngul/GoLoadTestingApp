// Reports 2 > Performance: throughput, latency, distribution, errors, VUs.
import { useMemo } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { LatencyHistogram } from '../charts';
import { CardPage } from '../cards/CardPage';
import { pageCatalog } from '../../lib/sharedCards';
import { ErrorTrendChart, LatencyPercentilesChart, RpsVusChart, VuProfileChart } from './R2Charts';
import { r2Card, R2Card, R2Empty, type R2Model } from './R2Common';

/** The card catalog; built when the tab renders so the text follows the language. */
function buildCatalog(t: TFunction<'reports'>) {
  return pageCatalog([
    r2Card(t, 'r2-rps-vus', 'rpsVus', [6, 8, 12], 12),
    r2Card(t, 'r2-latency', 'latency', [6, 8, 12], 6),
    r2Card(t, 'r2-distribution', 'distribution', [6, 8, 12], 6),
    r2Card(t, 'r2-error-trend', 'errorTrend', [6, 8, 12], 6),
    r2Card(t, 'r2-vu-profile', 'vuProfile', [6, 8, 12], 6),
  ]);
}

export function PerformanceTab({ m }: { m: R2Model }) {
  const { t } = useTranslation('reports');
  const catalog = useMemo(() => buildCatalog(t), [t]);
  const hist = m.report?.histogram;
  return (
    <CardPage
      pageId="reports2.performance"
      catalog={catalog}
      own={{
        'r2-rps-vus': () => <RpsVusChart rows={m.rows} height={260} />,
        'r2-latency': () => <LatencyPercentilesChart rows={m.rows} hasP90={m.hasP90} />,
        'r2-distribution': () =>
          hist && hist.length > 0 ? (
            <LatencyHistogram buckets={hist} p50={m.summary.p50_ms} p95={m.summary.p95_ms} p99={m.summary.p99_ms} height={240} />
          ) : (
            <R2Card title={t('r2.cards.distribution.title')}>
              <R2Empty>{t('r2.noDistribution')}</R2Empty>
            </R2Card>
          ),
        'r2-error-trend': () => <ErrorTrendChart rows={m.rows} totalErrors={m.kpis.errors} />,
        'r2-vu-profile': () => <VuProfileChart rows={m.rows} targetUnit={m.targetUnit} />,
      }}
    />
  );
}
