// Pure helpers for the "Find the limit" (stress / breakpoint) load mode: the
// form of the run dialog, the override it sends, its validation and preview,
// and the wording of the result card. No DOM access, so they run under
// `node --test` (see test/stress.test.mjs).
//
// The rules mirror internal/scheduler/override.go (validateStress) and
// internal/stress/stress.go (Validate / NewConfig).
import type { Breakpoint, LoadOverride, StressSpec } from '../api/types';
import { t } from '../i18n/index.ts';
import { fmtMs, fmtPct, fmtSeconds } from './format.ts';
import type { LoadUnit } from './schedule.ts';
import type { LoadModel, ProfilePoint } from './scenario.ts';

/** What the server uses for a stress key that is left out. */
export const STRESS_DEFAULTS = {
  errorRatePct: 5,
  p95Factor: 5,
  sustainS: 10,
  warmupS: 30,
} as const;

/** Highest ceiling (VUs or it/s). */
export const STRESS_MAX_CEILING = 100000;
/** Longest window: 2 h. */
export const STRESS_MAX_WINDOW_S = 7200;
/** Time the window needs beyond warm-up and sustain, to ramp in. */
export const STRESS_MARGIN_S = 5;
/** The engine holds the starting level for 1 s before the rise (ApplyLoad). */
export const STRESS_START_S = 1;
/** Quick window choices, in minutes. */
export const STRESS_WINDOW_CHIPS_MIN = [5, 10, 15] as const;

export interface StressForm {
  unit: LoadUnit;
  /** Starting level. */
  from: string;
  /** Ceiling (VUs or it/s). */
  ceiling: string;
  /** Window in minutes (decimals allowed, "0.75" = 45 s). */
  windowMin: string;
  /** Error rate limit in percent. */
  errorRatePct: string;
  /** p95 limit as a multiple of the warm-up p95. */
  p95Factor: string;
  /** Optional absolute p95 limit in ms; empty = unused. */
  p95Ms: string;
  /** Consecutive unhealthy seconds. */
  sustainS: string;
  warmupS: string;
  /** Checked = stop the run at the break (continue: false). */
  stopAtBreak: boolean;
}

export function defaultStressForm(unit: LoadUnit): StressForm {
  return {
    unit,
    from: '1',
    ceiling: '200',
    windowMin: '5',
    errorRatePct: String(STRESS_DEFAULTS.errorRatePct),
    p95Factor: String(STRESS_DEFAULTS.p95Factor),
    p95Ms: '',
    sustainS: String(STRESS_DEFAULTS.sustainS),
    warmupS: String(STRESS_DEFAULTS.warmupS),
    stopAtBreak: true,
  };
}

/** Number from a text field; NaN when empty or not a number. */
function num(s: string): number {
  return s.trim() === '' ? NaN : Number(s);
}

/** Sets the window from a chip or from typed minutes. */
export function windowMinText(min: number): string {
  return String(Math.round(min * 1000) / 1000);
}

/** The window chip (minutes) that matches the form, or null for a custom value. */
export function activeWindowChip(f: Pick<StressForm, 'windowMin'>): number | null {
  const n = num(f.windowMin);
  return STRESS_WINDOW_CHIPS_MIN.find((c) => c === n) ?? null;
}

/** Window in seconds; NaN when the field is not a positive number. */
export function windowSeconds(f: Pick<StressForm, 'windowMin'>): number {
  const n = num(f.windowMin);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 60000) / 1000 : NaN;
}

/**
 * Shortest window the server accepts: warm-up + sustain + margin. A field
 * that is empty or out of range counts with its default.
 */
export function minWindowSeconds(f: Pick<StressForm, 'warmupS' | 'sustainS'>): number {
  const w = num(f.warmupS);
  const s = num(f.sustainS);
  const warmup = Number.isFinite(w) && w >= 1 && w <= 3600 ? w : STRESS_DEFAULTS.warmupS;
  const sustain = Number.isFinite(s) && s >= 1 && s <= 600 ? s : STRESS_DEFAULTS.sustainS;
  return warmup + sustain + STRESS_MARGIN_S;
}

const isInt = (n: number) => Number.isInteger(n);

/**
 * Converts the form into the API override. Only `stress` keys that differ
 * from the server defaults are sent (none when all are default). errors is
 * keyed like the server's details ("load.users", "load.from", ...).
 */
export function buildStressOverride(f: StressForm): { load?: LoadOverride; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const ceilingKey = f.unit === 'users' ? 'load.users' : 'load.rate';
  const ceiling = num(f.ceiling);
  const from = num(f.from);

  if (!isInt(ceiling) || ceiling < 1) errors[ceilingKey] = t('tests:load.stress.errors.ceilingWhole');
  else if (ceiling > STRESS_MAX_CEILING) errors[ceilingKey] = t('tests:load.stress.errors.ceilingMax', { max: STRESS_MAX_CEILING });

  if (!isInt(from) || from < 1) errors['load.from'] = t('tests:load.stress.errors.fromWhole');
  else if (!errors[ceilingKey] && from >= ceiling) errors['load.from'] = t('tests:load.stress.errors.fromBelow', { ceiling });

  const spec: StressSpec = {};
  const errorPct = num(f.errorRatePct);
  // 0 would fall back to the server default (5 %), so it is not offered.
  if (!(errorPct > 0 && errorPct <= 100)) errors['load.stress.error_rate'] = t('tests:load.stress.errors.errorRate');
  else if (errorPct !== STRESS_DEFAULTS.errorRatePct) spec.error_rate = Number((errorPct / 100).toPrecision(12));

  const factor = num(f.p95Factor);
  if (!(factor >= 1)) errors['load.stress.p95_factor'] = t('tests:load.stress.errors.p95Factor');
  else if (factor !== STRESS_DEFAULTS.p95Factor) spec.p95_factor = factor;

  if (f.p95Ms.trim() !== '') {
    const ms = num(f.p95Ms);
    if (!(ms >= 0) || !Number.isFinite(ms)) errors['load.stress.p95_ms'] = t('tests:load.stress.errors.p95Ms');
    else if (ms > 0) spec.p95_ms = ms;
  }

  const sustain = num(f.sustainS);
  if (!isInt(sustain) || sustain < 1 || sustain > 600) errors['load.stress.sustain_s'] = t('tests:load.stress.errors.sustain');
  else if (sustain !== STRESS_DEFAULTS.sustainS) spec.sustain_s = sustain;

  // 0 would fall back to the server default (30 s), so the field starts at 1.
  const warmup = num(f.warmupS);
  if (!isInt(warmup) || warmup < 1 || warmup > 3600) errors['load.stress.warmup_s'] = t('tests:load.stress.errors.warmup');
  else if (warmup !== STRESS_DEFAULTS.warmupS) spec.warmup_s = warmup;

  if (!f.stopAtBreak) spec.continue = true;

  const win = windowSeconds(f);
  const min = minWindowSeconds(f);
  if (!Number.isFinite(win)) errors['load.window_ms'] = t('tests:load.stress.errors.windowNumber');
  else if (win < min) errors['load.window_ms'] = t('tests:load.stress.errors.windowMin', { min: fmtSeconds(min) });
  else if (win > STRESS_MAX_WINDOW_S) errors['load.window_ms'] = t('tests:load.stress.errors.windowMax');

  if (Object.keys(errors).length) return { errors };
  const load: LoadOverride = { mode: 'stress', from, window_ms: Math.round(win * 1000) };
  if (f.unit === 'users') load.users = ceiling;
  else load.rate = ceiling;
  if (Object.keys(spec).length) load.stress = spec;
  return { load, errors };
}

/**
 * Load profile of a stress run for the preview chart, mirroring ApplyLoad:
 * 1 s up to the starting level, then a linear rise to the ceiling over the
 * window. null while the form is not valid.
 */
export function stressProfile(f: StressForm): { points: ProfilePoint[]; model: LoadModel; total: number; peak: number } | null {
  const ceiling = num(f.ceiling);
  const from = num(f.from);
  const win = windowSeconds(f);
  if (!isInt(ceiling) || ceiling < 1 || !isInt(from) || from < 1 || from >= ceiling || !Number.isFinite(win)) return null;
  const points: ProfilePoint[] = [
    { t: 0, target: 0 },
    { t: STRESS_START_S, target: from },
    { t: STRESS_START_S + win, target: ceiling },
  ];
  return { points, model: f.unit === 'users' ? 'closed' : 'open', total: STRESS_START_S + win, peak: ceiling };
}

// ---------- result card ----------

/** Level rounded for display (the server sends it with decimals). */
export function breakpointLevel(b: Pick<Breakpoint, 'level'>): number {
  return Math.round(b.level);
}

/** Unit text of a breakpoint: "VU" for vus, "it/s" for its. */
export function breakpointUnit(b: Pick<Breakpoint, 'unit'>): string {
  return b.unit === 'vus' ? 'VU' : 'it/s';
}

const has = (v: number | undefined): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

/**
 * What broke, in words, from the structured fields (the server's `message`
 * is English only). Empty for a verdict without a reason.
 */
export function breakpointReason(b: Pick<Breakpoint, 'reason' | 'error_rate' | 'breach_p95_ms' | 'baseline_p95_ms'>): string {
  switch (b.reason) {
    case 'errors':
      return typeof b.error_rate === 'number' && Number.isFinite(b.error_rate)
        ? t('runs:run.breakpoint.reason.errors', { rate: fmtPct(b.error_rate) })
        : t('runs:run.breakpoint.reason.errorsPlain');
    case 'latency':
      if (has(b.breach_p95_ms) && has(b.baseline_p95_ms)) {
        return t('runs:run.breakpoint.reason.latency', { breach: fmtMs(b.breach_p95_ms), baseline: fmtMs(b.baseline_p95_ms) });
      }
      return has(b.breach_p95_ms)
        ? t('runs:run.breakpoint.reason.latencyBreach', { breach: fmtMs(b.breach_p95_ms) })
        : t('runs:run.breakpoint.reason.latencyPlain');
    case 'stalled':
      return t('runs:run.breakpoint.reason.stalled');
    case 'dropped':
      return t('runs:run.breakpoint.reason.dropped');
    default:
      return '';
  }
}

/** Generator CPU (0..1) as a whole percent, or null when the server did not send it. */
export function generatorCpuPct(b: Pick<Breakpoint, 'generator_cpu'>): number | null {
  return typeof b.generator_cpu === 'number' && Number.isFinite(b.generator_cpu) ? Math.round(b.generator_cpu * 100) : null;
}
