import type { ThresholdResult } from '../api/types';
import { t } from '../i18n/index.ts';
import { getLang, localDecimal } from '../i18n/lang.ts';
import { fmtMs, fmtPct, fmtRps } from './format.ts';

const SUFFIX = ' vs baseline';

/** True for a regression-vs-baseline result (metric "<name> vs baseline"). */
export function isRegression(r: ThresholdResult): boolean {
  return r.metric.endsWith(SUFFIX);
}

/** The underlying metric name of a threshold result ("p95_ms vs baseline" -> "p95_ms"). */
export function regressionMetric(r: ThresholdResult): string {
  return isRegression(r) ? r.metric.slice(0, -SUFFIX.length) : r.metric;
}

/** Formats a value of a regression metric (p95_ms, error_rate, rps, ...). */
export function fmtRegressionValue(metric: string, v: number): string {
  if (metric === 'error_rate') return fmtPct(v);
  if (metric === 'rps') return `${fmtRps(v)} req/s`;
  return fmtMs(v);
}

/** Signed percentage ("+20%", "-3.5%"; Turkish "+%20", "-%3,5"). */
function signedPct(pct: number): string {
  const n = String(Math.abs(pct) < 10 ? Number(pct.toFixed(1)) : pct.toFixed(0));
  const neg = n.startsWith('-');
  const sign = neg ? '-' : pct >= 0 ? '+' : '';
  const digits = localDecimal(neg ? n.slice(1) : n);
  return getLang() === 'tr' ? `${sign}%${digits}` : `${sign}${digits}%`;
}

/** The rule cell of a baseline row, e.g. "≤ 54.0 ms (baseline 45.0 ms, +20%)". */
export function regressionRule(r: ThresholdResult): string {
  const m = regressionMetric(r);
  const sym = r.op === 'gte' ? '≥' : '≤';
  let s = `${sym} ${fmtRegressionValue(m, r.value)}`;
  if (r.baseline !== undefined && r.baseline !== null) {
    const delta = r.baseline !== 0 ? `, ${signedPct((r.value / r.baseline - 1) * 100)}` : '';
    s += ` ${t('runs:regression.baselineNote', { value: fmtRegressionValue(m, r.baseline), delta })}`;
  }
  return s;
}
