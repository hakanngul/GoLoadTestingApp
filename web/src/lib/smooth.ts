// Per-second request rates are noisy: a second can hold two request waves
// or none. The charts therefore show a short trailing average next to the raw
// line, and "peak RPS" is the best average over a few seconds, not the best
// single second (which overstates what the target sustained). Locust does
// the same with a 10 second window. Keep SMOOTH_S in step with
// report.PeakWindow in internal/report/capacity.go.

/** Seconds averaged for the smoothed RPS and for peak RPS. */
export const SMOOTH_S = 5;

/** Mean of each value and the ones before it, over at most `window` values. */
export function trailingMean(v: readonly number[], window = SMOOTH_S): number[] {
  const out: number[] = [];
  let sum = 0;
  for (let i = 0; i < v.length; i++) {
    sum += v[i];
    if (i >= window) sum -= v[i - window];
    out.push(sum / Math.min(i + 1, window));
  }
  return out;
}

/**
 * The highest mean of `window` consecutive values. With fewer values than a
 * window it is their plain mean; 0 for none.
 */
export function peakOfMean(v: readonly number[], window = SMOOTH_S): number {
  if (v.length === 0 || window < 1) return 0;
  const w = Math.min(window, v.length);
  let sum = 0;
  let best = 0;
  for (let i = 0; i < v.length; i++) {
    sum += v[i];
    if (i >= w) sum -= v[i - w];
    if (i >= w - 1) best = Math.max(best, sum / w);
  }
  return best;
}
