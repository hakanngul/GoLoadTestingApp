import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { ErrorGroup, LiveStats } from '../api/types';
import { trServer } from '../i18n/server.ts';
import { fmtDateTime, fmtInt, fmtMs, fmtPct, fmtRps } from '../lib/format';
import {
  buildStatRows,
  errorCopyText,
  errorExample,
  errorStatusLabel,
  errorStatusTone,
  errorSteps,
  fmtAgo as agoText,
  fmtRunOffset,
  filterErrorGroups,
  groupKey,
  increasedFails,
  isOverflowGroup,
  messageParts,
  newGroupKeys,
  nextSort,
  sortErrorGroups,
  sortStatRows,
  totalFailures,
  type StatRow,
  type StatSort,
  type StatSortKey,
  type StatsMode,
} from '../lib/livestats';
import { Icon } from './ui';

// =====================================================================
// Live panel: Statistics | Failures (N)
// =====================================================================

type Tab = 'stats' | 'failures';

/**
 * Locust-style live tables under the charts. `stats` is null until the first
 * `event: stats` arrives (skeleton rows are shown meanwhile).
 */
export function LiveStatsPanel({
  stats,
  seq,
  now,
  startedAt,
}: {
  stats: LiveStats | null;
  seq: number;
  now: number;
  /** Run start (ISO); when set, error times are shown as offsets from it. */
  startedAt?: string;
}) {
  const { t } = useTranslation(['runs', 'common']);
  const [tab, setTab] = useState<Tab>('stats');
  const [mode, setMode] = useState<StatsMode>('total');
  const groups = stats?.errors ?? [];
  const failures = stats ? totalFailures(groups) : 0;

  // Flash the tab badge when a new error group shows up.
  const seenRef = useRef<Set<string> | null>(null);
  const [badgeFlash, setBadgeFlash] = useState(0);
  useEffect(() => {
    if (!stats) return;
    const g = stats.errors ?? [];
    const prev = seenRef.current;
    const keys = new Set(g.map(groupKey));
    if (prev && newGroupKeys(prev, g).size > 0) setBadgeFlash((n) => n + 1);
    seenRef.current = keys;
  }, [stats]);

  return (
    <div className="card live-stats">
      <div className="card-head live-stats-head">
        <div className="tabs" role="tablist" aria-label={t('liveStats.tablesAria')}>
          <button role="tab" aria-selected={tab === 'stats'} className={tab === 'stats' ? 'on' : ''} onClick={() => setTab('stats')}>
            {t('liveStats.statistics')}
          </button>
          <button
            role="tab"
            aria-selected={tab === 'failures'}
            className={tab === 'failures' ? 'on' : ''}
            onClick={() => setTab('failures')}
          >
            {t('liveStats.failures')}{' '}
            <span
              key={badgeFlash}
              className={`tab-count ${failures > 0 ? 'bad' : ''} ${badgeFlash > 0 ? 'flash' : ''}`}
              aria-label={t('liveStats.failuresAria', { n: failures })}
            >
              {stats ? fmtInt(failures) : '…'}
            </span>
          </button>
        </div>
        <span className="spacer" />
        {tab === 'stats' && (
          <div className="segmented sm" role="group" aria-label={t('liveStats.windowAria')}>
            <button className={mode === 'total' ? 'on' : ''} onClick={() => setMode('total')} aria-pressed={mode === 'total'}>
              {t('liveStats.cumulative')}
            </button>
            <button className={mode === 'current' ? 'on' : ''} onClick={() => setMode('current')} aria-pressed={mode === 'current'}>
              {t('liveStats.lastSecond')}
            </button>
          </div>
        )}
        {stats && (
          <span className="muted num live-stats-tick" title={t('liveStats.updatedEverySecond')}>
            <span className="live-dot" /> {t('liveStats.live')}
          </span>
        )}
      </div>
      {tab === 'stats' ? (
        <StatisticsTable stats={stats} mode={mode} seq={seq} />
      ) : (
        <FailuresTable
          groups={stats ? groups : null}
          fmtTime={(iso) => (startedAt ? fmtOffsetCell(iso, startedAt) : fmtAgoLive(iso, now))}
          live
          seq={seq}
        />
      )}
    </div>
  );
}

/** "+42s" from the run start, with the wall-clock time as tooltip. */
export function fmtOffsetCell(iso: string, startedAt: string): ReactNode {
  return <span title={fmtDateTime(iso)}>{fmtRunOffset(iso, startedAt)}</span>;
}

function fmtAgoLive(iso: string, now: number): ReactNode {
  return <span title={fmtDateTime(iso)}>{agoText(iso, now)}</span>;
}

// ---------------------------------------------------------------- statistics

// Column labels are translated at render time (runs:liveStats.cols.<labelKey>).
const STAT_COLS: {
  key: StatSortKey;
  labelKey: 'name' | 'requests' | 'fails' | 'failRate' | 'currentRps' | 'median' | 'p90' | 'p95' | 'p99' | 'max' | 'avg';
  hasTitle?: boolean;
  width?: number;
}[] = [
  { key: 'name', labelKey: 'name' },
  { key: 'requests', labelKey: 'requests', width: 104 },
  { key: 'fails', labelKey: 'fails', width: 84 },
  { key: 'failRate', labelKey: 'failRate', width: 76 },
  { key: 'currentRps', labelKey: 'currentRps', hasTitle: true, width: 100 },
  { key: 'p50', labelKey: 'median', width: 84 },
  { key: 'p90', labelKey: 'p90', width: 84 },
  { key: 'p95', labelKey: 'p95', width: 84 },
  { key: 'p99', labelKey: 'p99', width: 84 },
  { key: 'max', labelKey: 'max', width: 84 },
  { key: 'avg', labelKey: 'avg', width: 84 },
];

function StatisticsTable({ stats, mode, seq }: { stats: LiveStats | null; mode: StatsMode; seq: number }) {
  const { t } = useTranslation(['runs', 'common']);
  const [sort, setSort] = useState<StatSort | null>(null);
  const rows = useMemo(() => sortStatRows(buildStatRows(stats, mode), sort), [stats, mode, sort]);

  // Rows whose cumulative fail count went up with the latest event.
  const prevFails = useRef(new Map<string, number>());
  const [flash, setFlash] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!stats) return;
    const cum = buildStatRows(stats, 'total');
    setFlash(increasedFails(prevFails.current, cum));
    prevFails.current = new Map(cum.map((r) => [r.name, r.fails]));
  }, [stats]);

  return (
    <div className="table-wrap">
      <table className="t compact stat-table">
        <colgroup>
          {STAT_COLS.map((c) => (
            <col key={c.key} style={c.width ? { width: c.width } : undefined} />
          ))}
        </colgroup>
        <thead>
          <tr>
            {STAT_COLS.map((c) => {
              const on = sort?.key === c.key;
              return (
                <th
                  key={c.key}
                  className={c.key === 'name' ? '' : 'num'}
                  aria-sort={on ? (sort!.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                  title={t(`liveStats.cols.${c.labelKey}Title`)}
                >
                  <button className={`th-sort ${on ? 'on' : ''}`} onClick={() => setSort((s) => nextSort(s, c.key))}>
                    {t(`liveStats.cols.${c.labelKey}`)}
                    <span className="th-arrow" aria-hidden>
                      {on ? (sort!.dir === 'asc' ? '▲' : '▼') : '▲'}
                    </span>
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {!stats ? (
            <SkeletonRows cols={STAT_COLS.length} />
          ) : rows.length <= 1 && rows[0]?.requests === 0 ? (
            <tr>
              <td colSpan={STAT_COLS.length} className="empty" style={{ padding: 24 }}>
                {t('liveStats.noRequests')}
              </td>
            </tr>
          ) : (
            rows.map((r) => <StatTr key={r.name} r={r} flash={flash.has(r.name) ? `flash-${seq % 2}` : ''} />)
          )}
        </tbody>
      </table>
    </div>
  );
}

function StatTr({ r, flash }: { r: StatRow; flash: string }) {
  const { t } = useTranslation(['runs', 'common']);
  const name = r.aggregate ? t('liveStats.aggregated') : r.name;
  return (
    <tr className={`${r.aggregate ? 'agg-row' : ''} ${flash}`}>
      <td className="stat-name" title={name}>
        {name}
      </td>
      <td className="num">{fmtInt(r.requests)}</td>
      <td className={`num ${r.fails > 0 ? 'bad' : ''}`}>{fmtInt(r.fails)}</td>
      <td className={`num ${r.failRate > 0.01 ? 'bad' : r.failRate > 0 ? 'warn' : ''}`}>{fmtPct(r.failRate)}</td>
      <td className="num">{fmtRps(r.currentRps)}</td>
      <td className="num">{fmtMs(r.p50)}</td>
      <td className="num">{fmtMs(r.p90)}</td>
      <td className="num">{fmtMs(r.p95)}</td>
      <td className="num">{fmtMs(r.p99)}</td>
      <td className="num">{fmtMs(r.max)}</td>
      <td className="num">{fmtMs(r.avg)}</td>
    </tr>
  );
}

function SkeletonRows({ cols, rows = 4 }: { cols: number; rows?: number }) {
  return (
    <>
      {Array.from({ length: rows }, (_, i) => (
        <tr key={i} className="skeleton-row" aria-hidden>
          {Array.from({ length: cols }, (_, j) => (
            <td key={j} className={j === 0 ? '' : 'num'}>
              <span className="skeleton" style={{ width: j === 0 ? `${60 - i * 8}%` : '70%' }} />
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}

// ---------------------------------------------------------------- failures

/**
 * Grouped failures table, shared by the live panel and the result page.
 * `groups` null = still loading (skeleton rows).
 */
export function FailuresTable({
  groups,
  fmtTime,
  live = false,
  seq = 0,
  maxHeight,
}: {
  groups: ErrorGroup[] | null;
  fmtTime: (iso: string) => ReactNode;
  live?: boolean;
  seq?: number;
  maxHeight?: number;
}) {
  const { t } = useTranslation(['runs', 'common']);
  const [step, setStep] = useState('');
  const sorted = useMemo(() => sortErrorGroups(groups), [groups]);
  const steps = useMemo(() => errorSteps(groups), [groups]);
  const shown = useMemo(() => filterErrorGroups(sorted, step), [sorted, step]);
  const total = totalFailures(groups);

  // Highlight groups that appeared since the previous update.
  const seenRef = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!groups) return;
    const prev = seenRef.current;
    setFresh(prev && live ? newGroupKeys(prev, groups) : new Set());
    seenRef.current = new Set(groups.map(groupKey));
  }, [groups, live]);

  useEffect(() => {
    if (step && !steps.includes(step)) setStep('');
  }, [step, steps]);

  return (
    <div className="failures">
      {groups && groups.length > 0 && (
        <div className="failures-bar">
          <label className="failures-filter">
            <span className="muted">{t('failures.step')}</span>
            <select className="input sm" value={step} onChange={(e) => setStep(e.target.value)}>
              <option value="">{t('failures.allSteps', { n: steps.length })}</option>
              {steps.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
          <span className="spacer" />
          <span className="muted num" style={{ fontSize: 12 }}>
            {t('failures.summary', {
              failures: t('failures.failureCount', { count: total, n: fmtInt(total) }),
              groups: t('failures.groupCount', { count: groups.length, n: groups.length }),
            })}
            {live ? ` · ${t('failures.countsEvery')}` : ''}
          </span>
        </div>
      )}
      <div className="table-wrap" style={maxHeight ? { maxHeight, overflowY: 'auto' } : undefined}>
        <table className="t compact fail-table">
          <colgroup>
            <col style={{ width: 120 }} />
            <col style={{ width: 160 }} />
            <col style={{ width: 128 }} />
            <col />
            <col style={{ width: 104 }} />
            <col style={{ width: 104 }} />
            <col style={{ width: 44 }} />
          </colgroup>
          <thead>
            <tr>
              <th className="num">{t('failures.occurrences')}</th>
              <th>{t('failures.step')}</th>
              <th>{t('failures.status')}</th>
              <th>{t('failures.message')}</th>
              <th className="num">{t('failures.firstSeen')}</th>
              <th className="num">{t('failures.lastSeen')}</th>
              <th aria-label={t('failures.copy')} />
            </tr>
          </thead>
          <tbody>
            {!groups ? (
              <SkeletonRows cols={7} rows={3} />
            ) : shown.length === 0 ? (
              <tr>
                <td colSpan={7} className="empty fail-empty">
                  <strong>{groups.length === 0 ? t('failures.none') : t('failures.noneForStep')}</strong>
                  {groups.length === 0 ? (live ? t('failures.noneSoFar') : t('failures.noneAtAll')) : ''}
                </td>
              </tr>
            ) : (
              shown.map((g) => (
                <FailureTr
                  key={groupKey(g)}
                  g={g}
                  share={total > 0 ? g.count / total : 0}
                  fmtTime={fmtTime}
                  flash={fresh.has(groupKey(g)) ? `flash-${seq % 2}` : ''}
                />
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function FailureTr({ g, share, fmtTime, flash }: { g: ErrorGroup; share: number; fmtTime: (iso: string) => ReactNode; flash: string }) {
  const { t } = useTranslation(['runs', 'common']);
  const [open, setOpen] = useState(false);
  const overflow = isOverflowGroup(g);
  const example = errorExample(g);
  // Offer "show full message" only when the 2-line clamp actually hides text.
  const msgRef = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = msgRef.current;
    if (!el || open) return;
    setLong(el.scrollHeight > el.clientHeight + 1);
  }, [g.message, open]);
  const toggle = example
    ? open
      ? t('failures.hideExample')
      : t('failures.showExample')
    : long && !overflow
      ? open
        ? t('failures.showLess')
        : t('failures.showFull')
      : null;
  return (
    <tr className={`${overflow ? 'overflow-row' : ''} ${flash}`}>
      <td className="num">
        <div className="occ">
          <span className="occ-n">{fmtInt(g.count)}</span>
          <span className="occ-bar" aria-hidden>
            <span style={{ width: `${Math.max(2, share * 100)}%` }} />
          </span>
        </div>
      </td>
      <td className="fail-step" title={g.step}>
        {overflow && !g.step ? <span className="muted">{t('failures.allStepsCell')}</span> : g.step || <span className="muted">—</span>}
      </td>
      <td>
        {overflow ? (
          <span className="badge plain">{t('failures.mixed')}</span>
        ) : (
          <span className={`status-chip ${errorStatusTone(g.status)}`}>{errorStatusLabel(g.status)}</span>
        )}
      </td>
      <td>
        {overflow ? (
          <span className="overflow-msg">
            <Icon name="alert" size={12} /> {t('failures.overflow')}
          </span>
        ) : (
          <div ref={msgRef} className={`fail-msg mono ${open ? '' : 'clamped'}`} title={example ? t('failures.placeholders') : undefined}>
            {messageParts(trServer(g.message)).map((p, i) =>
              p.ph ? (
                <span key={i} className="fail-ph">
                  {p.text}
                </span>
              ) : (
                p.text
              ),
            )}
          </div>
        )}
        {open && example && (
          <div className="fail-example">
            <span className="fail-example-label">{overflow ? t('failures.firstOverflow') : t('failures.example')}</span>
            <div className="fail-msg mono">{trServer(example)}</div>
          </div>
        )}
        {toggle && (
          <button className="linklike fail-more" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {toggle}
          </button>
        )}
      </td>
      <td className="num muted">{fmtTime(g.first)}</td>
      <td className="num">{fmtTime(g.last)}</td>
      <td className="actions">
        {!overflow && <CopyButton text={errorCopyText(g)} label={example ? t('failures.copyExample') : undefined} />}
      </td>
    </tr>
  );
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

export function CopyButton({ text, label }: { text: string; label?: string }) {
  const { t } = useTranslation(['runs', 'common']);
  const labelText = label ?? t('failures.copyMessage');
  const [state, setState] = useState<'idle' | 'ok' | 'fail'>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const h = window.setTimeout(() => setState('idle'), 1500);
    return () => window.clearTimeout(h);
  }, [state]);
  return (
    <button
      className={`btn ghost icon sm copy-btn ${state}`}
      title={state === 'ok' ? t('failures.copied') : state === 'fail' ? t('failures.copyFailed') : labelText}
      aria-label={labelText}
      onClick={() => copyText(text).then((ok) => setState(ok ? 'ok' : 'fail'))}
    >
      <Icon name={state === 'ok' ? 'check' : 'copy'} size={13} />
    </button>
  );
}
