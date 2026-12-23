import { t } from '../i18n/index.ts';
import { dateLocale, getLang, localDecimal as ld, numberLocale } from '../i18n/lang.ts';

export const dash = '—';

function finite(v: number | undefined | null): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

export function fmtMs(v: number | undefined | null): string {
  if (!finite(v)) return dash;
  if (v >= 10_000) return `${ld((v / 1000).toFixed(1))} s`;
  if (v >= 1000) return `${ld((v / 1000).toFixed(2))} s`;
  if (v >= 100) return `${v.toFixed(0)} ms`;
  if (v >= 10) return `${ld(v.toFixed(1))} ms`;
  return `${ld(v.toFixed(2))} ms`;
}

export function fmtPct(fraction: number | undefined | null, digits = 2): string {
  if (!finite(fraction)) return dash;
  const p = fraction * 100;
  const tr = getLang() === 'tr';
  if (p === 0) return tr ? '%0' : '0%';
  if (p < 0.01) return tr ? '<%0,01' : '<0.01%';
  const s = ld(p.toFixed(p >= 10 ? 1 : digits));
  return tr ? `%${s}` : `${s}%`;
}

export function fmtInt(v: number | undefined | null): string {
  if (!finite(v)) return dash;
  return Math.round(v).toLocaleString(numberLocale());
}

export function fmtNum(v: number | undefined | null, digits = 1): string {
  if (!finite(v)) return dash;
  return v.toLocaleString(numberLocale(), { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

export function fmtRps(v: number | undefined | null): string {
  if (!finite(v)) return dash;
  return v >= 100 ? fmtInt(v) : fmtNum(v, 1);
}

export function fmtCompact(v: number): string {
  if (Math.abs(v) >= 1_000_000) return `${ld((v / 1_000_000).toFixed(1))}M`;
  if (Math.abs(v) >= 10_000) return `${Math.round(v / 1000)}k`;
  if (Math.abs(v) >= 1000) return `${ld((v / 1000).toFixed(1))}k`;
  if (Math.abs(v) >= 100) return String(Math.round(v));
  if (Math.abs(v) >= 10) return ld(String(Math.round(v * 10) / 10));
  return ld(String(Math.round(v * 100) / 100));
}

/** Seconds -> "1h 2m", "3m 20s", "45s". */
export function fmtSeconds(s: number | undefined | null): string {
  if (!finite(s)) return dash;
  const total = Math.max(0, Math.round(s));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  if (getLang() === 'tr') {
    if (h > 0) return `${h} sa ${m} dk`;
    if (m > 0) return sec ? `${m} dk ${sec} sn` : `${m} dk`;
    return `${sec} sn`;
  }
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return sec ? `${m}m ${sec}s` : `${m}m`;
  return `${sec}s`;
}

/** Seconds -> "mm:ss" (or "h:mm:ss"). */
export function fmtClock(s: number): string {
  const total = Math.max(0, Math.floor(s));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${ld((n / 1024).toFixed(1))} KB`;
  return `${ld((n / 1024 / 1024).toFixed(1))} MB`;
}

export function timeAgo(iso: string | undefined | null, now = Date.now()): string {
  if (!iso) return dash;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return dash;
  const d = Math.max(0, (now - ts) / 1000);
  if (d < 10) return t('common:time.justNow');
  if (d < 60) return t('common:time.secondsAgo', { n: Math.floor(d) });
  if (d < 3600) return t('common:time.minutesAgo', { n: Math.floor(d / 60) });
  if (d < 86400) return t('common:time.hoursAgo', { n: Math.floor(d / 3600) });
  if (d < 86400 * 30) return t('common:time.daysAgo', { n: Math.floor(d / 86400) });
  return new Date(ts).toLocaleDateString(dateLocale());
}

export function fmtDateTime(iso: string | undefined | null): string {
  if (!iso) return dash;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return dash;
  return d.toLocaleString(dateLocale(), {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function fmtTime(iso: string | undefined | null): string {
  if (!iso) return dash;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return dash;
  return d.toLocaleTimeString(dateLocale());
}

/** Duration of a run in seconds (uses now for unfinished runs). */
export function runDurationS(startedAt: string, finishedAt?: string): number {
  const a = Date.parse(startedAt);
  const b = finishedAt ? Date.parse(finishedAt) : Date.now();
  if (!Number.isFinite(a) || !Number.isFinite(b)) return NaN;
  return Math.max(0, (b - a) / 1000);
}

export function shortId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) : id;
}

/**
 * A chart axis from 0 to a round maximum with `divisions` equal steps (step
 * 1, 2, 2.5 or 5 times a power of ten), so the ticks read 0, 250, 500 ...
 * instead of 0, 850, 1700 ...
 */
export function niceAxis(max: number, divisions = 4): { max: number; ticks: number[] } {
  const top = Number.isFinite(max) && max > 0 ? max : 1;
  const raw = top / divisions;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].map((m) => m * mag).find((c) => c >= raw) ?? 10 * mag);
  return { max: step * divisions, ticks: Array.from({ length: divisions + 1 }, (_, i) => step * i) };
}
