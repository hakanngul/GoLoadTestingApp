import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { RunStatus } from '../api/types';
import { errorText } from '../api/client';
import { t } from '../i18n/index.ts';
import { localDecimal } from '../i18n/lang.ts';
import logoSvg from '../assets/testing-logo.svg?raw';

// ---------- icons (inline SVG, 16px, stroke) ----------
const paths: Record<string, ReactNode> = {
  tests: (
    <>
      <path d="M3 3h10v10H3z" />
      <path d="M5.5 6.5h5M5.5 9.5h3" />
    </>
  ),
  runs: <path d="M2 12l3.5-4 3 2.5L14 4" />,
  compare: (
    <>
      <path d="M5 2v12M11 2v12" />
      <path d="M2 5h3M11 11h3" />
    </>
  ),
  workers: (
    <>
      <rect x="2.5" y="3" width="11" height="4" rx="1" />
      <rect x="2.5" y="9" width="11" height="4" rx="1" />
      <path d="M5 5h.01M5 11h.01" />
    </>
  ),
  play: <path d="M5 3.5v9l7-4.5z" fill="currentColor" stroke="none" />,
  stop: <rect x="4" y="4" width="8" height="8" rx="1" fill="currentColor" stroke="none" />,
  edit: <path d="M10.5 2.5l3 3L6 13H3v-3z" />,
  trash: <path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 8.5h5.6l.7-8.5" />,
  plus: <path d="M8 3v10M3 8h10" />,
  x: <path d="M4 4l8 8M12 4l-8 8" />,
  check: <path d="M3 8.5l3 3 7-7" />,
  alert: (
    <>
      <path d="M8 2l6.5 11.5h-13z" />
      <path d="M8 6.5v3M8 11.5h.01" />
    </>
  ),
  upload: <path d="M8 11V3M4.5 6.5L8 3l3.5 3.5M3 13h10" />,
  file: <path d="M4 2h5l3 3v9H4z M9 2v3h3" />,
  refresh: <path d="M13 8a5 5 0 11-1.5-3.5M13 2.5V5h-2.5" />,
  up: <path d="M8 13V3M4 7l4-4 4 4" />,
  down: <path d="M8 3v10M4 9l4 4 4-4" />,
  logout: <path d="M6.5 2.5H3v11h3.5M10 5l3 3-3 3M13 8H6" />,
  key: (
    <>
      <circle cx="5.5" cy="10.5" r="3" />
      <path d="M7.6 8.4L13.5 2.5M11 5l2 2" />
    </>
  ),
  cloud: <path d="M4.5 12.5h7a3 3 0 00.4-5.97A4 4 0 004.3 6.6 3 3 0 004.5 12.5z" />,
  reports: (
    <>
      <path d="M2.5 13.5h11" />
      <path d="M4.5 11V8M8 11V4.5M11.5 11V6.5" />
    </>
  ),
  download: <path d="M8 2.5v8M4.5 7L8 10.5 11.5 7M3 13.5h10" />,
  print: (
    <>
      <path d="M4.5 6V2.5h7V6" />
      <rect x="2.5" y="6" width="11" height="5" rx="1" />
      <path d="M4.5 9.5h7v4h-7z" />
    </>
  ),
  chevron: <path d="M4.5 6.5L8 10l3.5-3.5" />,
  suite: <path d="M2.5 4.5L8 2l5.5 2.5L8 7zM2.5 8L8 10.5 13.5 8M2.5 11.5L8 14l5.5-2.5" />,
  pin: <path d="M6 2.5h4M6.8 2.5v4L4.5 9h7L9.2 6.5v-4M8 9v4.5" />,
  flag: <path d="M3.5 14V2.5M3.5 3h8l-2 3 2 3h-8" />,
  settings: (
    <>
      <path d="M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6" />
      <circle cx="10" cy="4.5" r="1.5" />
      <circle cx="6" cy="11.5" r="1.5" />
    </>
  ),
  bell: <path d="M3.5 11.5h9l-1.2-1.8V7a3.3 3.3 0 00-6.6 0v2.7zM6.7 13.5a1.4 1.4 0 002.6 0" />,
  grip: <path d="M6 4h.01M10 4h.01M6 8h.01M10 8h.01M6 12h.01M10 12h.01" strokeWidth="2.2" />,
  search: (
    <>
      <circle cx="7" cy="7" r="4" />
      <path d="M10 10l3.5 3.5" />
    </>
  ),
  copy: (
    <>
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.2" />
      <path d="M10.5 5.5V3.2a.7.7 0 00-.7-.7H3.2a.7.7 0 00-.7.7v6.6a.7.7 0 00.7.7h2.3" />
    </>
  ),
  external: <path d="M9 2.5h4.5V7M13.5 2.5L7.5 8.5M11.5 9.5v4h-9v-9h4" />,
  sun: (
    <>
      <circle cx="8" cy="8" r="2.8" />
      <path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1" />
    </>
  ),
  moon: <path d="M13 9.5A5.5 5.5 0 016.5 3a5.5 5.5 0 106.5 6.5z" />,
  clock: (
    <>
      <circle cx="8" cy="8" r="5.8" />
      <path d="M8 4.8V8l2.2 1.5" />
    </>
  ),
  calendar: (
    <>
      <rect x="2.5" y="3.5" width="11" height="10" rx="1.2" />
      <path d="M2.5 6.5h11M5.5 2v3M10.5 2v3" />
    </>
  ),
  monitor: (
    <>
      <rect x="2" y="2.5" width="12" height="8.5" rx="1" />
      <path d="M5.5 14h5M8 11v3" />
    </>
  ),
  user: (
    <>
      <circle cx="8" cy="5.5" r="2.8" />
      <path d="M2.8 13.5a5.2 5.2 0 0110.4 0" />
    </>
  ),
  users: (
    <>
      <circle cx="6" cy="5.5" r="2.4" />
      <path d="M1.8 13a4.2 4.2 0 018.4 0" />
      <path d="M10.2 3.4a2.4 2.4 0 010 4.4M11.6 9.3a4.2 4.2 0 012.6 3.7" />
    </>
  ),
  share: (
    <>
      <circle cx="4" cy="8" r="1.8" />
      <circle cx="12" cy="4" r="1.8" />
      <circle cx="12" cy="12" r="1.8" />
      <path d="M5.6 7.2l4.8-2.4M5.6 8.8l4.8 2.4" />
    </>
  ),
  cpu: (
    <>
      <rect x="4" y="4" width="8" height="8" rx="1" />
      <path d="M6.5 6.5h3v3h-3zM6 2v2M10 2v2M6 12v2M10 12v2M2 6h2M2 10h2M12 6h2M12 10h2" />
    </>
  ),
  server: (
    <>
      <rect x="2.5" y="2.5" width="11" height="4.5" rx="1" />
      <rect x="2.5" y="9" width="11" height="4.5" rx="1" />
      <path d="M5 4.75h.01M5 11.25h.01M8 4.75h3M8 11.25h3" />
    </>
  ),
  bulb: (
    <>
      <path d="M6 12h4M6.5 14h3" />
      <path d="M5.2 9.6A4 4 0 1110.8 9.6c-.5.5-.8 1-.8 1.6V12H6v-.8c0-.6-.3-1.1-.8-1.6z" />
    </>
  ),
  gauge: (
    <>
      <path d="M2.5 11.5a5.5 5.5 0 1111 0" />
      <path d="M8 11.5l2.5-3.5" />
    </>
  ),
  activity: <path d="M1.5 8h3l2-5 3 10 2-5h3" />,
};

export function Icon({ name, size = 16 }: { name: keyof typeof paths | string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}

// ---------- brand ----------
/**
 * The brand logo: src/assets/testing-logo.svg, inlined so its three colour
 * roles can follow the theme and the instance palette (see .brand-logo-svg in
 * styles.css): --logo-accent (the lettering), --logo-light (the T) and
 * --logo-dark (the speedometer details).
 */
export function BrandLogo({ width = 172 }: { width?: number }) {
  return <span className="brand-logo-svg" style={{ width }} dangerouslySetInnerHTML={{ __html: logoSvg }} />;
}

// ---------- status badges ----------
const statusClass: Record<RunStatus, string> = {
  queued: 'warn pulse',
  running: 'info pulse',
  passed: 'good',
  failed: 'bad',
  stopped: 'warn',
  error: 'bad',
};

export function StatusBadge({ status }: { status: RunStatus | undefined }) {
  if (!status) return <span className="muted">{t('common:status.neverRun')}</span>;
  return <span className={`badge ${statusClass[status] ?? ''}`}>{t(`common:status.${status}`)}</span>;
}

/** "Scheduled" badge of a run started by a schedule (links to it). */
export function ScheduledBadge({ scheduleId, size }: { scheduleId: string | undefined; size?: 'lg' }) {
  if (!scheduleId) return null;
  return (
    <Link
      to={`/schedules?focus=${encodeURIComponent(scheduleId)}`}
      className={`sched-badge ${size ?? ''}`}
      title={t('common:misc.scheduledTitle')}
      onClick={(e) => e.stopPropagation()}
    >
      <Icon name="clock" size={size === 'lg' ? 12 : 11} /> {t('common:misc.scheduled')}
    </Link>
  );
}

export function WorkerStateBadge({ state }: { state: string }) {
  const cls = state === 'idle' ? 'good' : state === 'busy' ? 'info pulse' : '';
  const known = state === 'idle' || state === 'busy' || state === 'lost';
  return <span className={`badge ${cls}`}>{known ? t(`common:workerState.${state}`) : state}</span>;
}

// ---------- misc ----------
export function Loading({ label }: { label?: string }) {
  return (
    <div className="loading">
      <span className="spinner" /> {label ?? t('common:misc.loading')}
    </div>
  );
}

export function ErrorAlert({ error, title }: { error: unknown; title?: string }) {
  if (!error) return null;
  const { message, details } = errorText(error);
  return (
    <div className="alert bad" role="alert">
      <div className="alert-title">{title ? `${title}: ${message}` : message}</div>
      {details.length > 0 && (
        <ul>
          {details.map((d, i) => (
            <li key={i}>{d}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A small "i" that explains a term on hover or keyboard focus. */
export function InfoTip({ text }: { text: string }) {
  return (
    <span className="infotip" tabIndex={0} role="note" aria-label={text} data-tip={text}>
      i
    </span>
  );
}

export function Kpi({
  label,
  value,
  unit,
  sub,
  tone,
  help,
}: {
  label: string;
  value: ReactNode;
  unit?: string;
  sub?: ReactNode;
  tone?: 'bad' | 'warn';
  /** Plain-language explanation shown behind an "i" next to the label. */
  help?: string;
}) {
  return (
    <div className={`kpi ${tone ?? ''}`}>
      {help ? (
        <div className="k-head">
          <div className="k-label">{label}</div>
          <InfoTip text={help} />
        </div>
      ) : (
        <div className="k-label">{label}</div>
      )}
      <div className="k-value">
        {value}
        {unit && <span className="k-unit">{unit}</span>}
      </div>
      {sub !== undefined && <div className="k-sub">{sub}</div>}
    </div>
  );
}

export function Modal({
  title,
  onClose,
  children,
  footer,
  width,
}: {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" style={width ? { width } : undefined}>
        <div className="modal-head">
          <h2>{title}</h2>
          <span className="grow" />
          <button className="btn ghost icon sm" onClick={onClose} aria-label={t('common:actions.close')}>
            <Icon name="x" />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  busy,
  error,
  onConfirm,
  onCancel,
}: {
  title: string;
  message: ReactNode;
  confirmLabel?: string;
  busy?: boolean;
  error?: unknown;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Modal
      title={title}
      onClose={onCancel}
      width={420}
      footer={
        <>
          <button className="btn" onClick={onCancel}>
            {t('common:actions.cancel')}
          </button>
          <button className="btn danger-solid" onClick={onConfirm} disabled={busy}>
            {busy ? t('common:actions.working') : (confirmLabel ?? t('common:actions.delete'))}
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 10 }}>
        <div className="text-2">{message}</div>
        <ErrorAlert error={error} />
      </div>
    </Modal>
  );
}

/** Delta between two values, coloured by whether b is better than a. */
export function Delta({
  a,
  b,
  lowerIsBetter,
  asPoints,
}: {
  a: number | undefined;
  b: number | undefined;
  lowerIsBetter: boolean;
  /** Show absolute difference in percentage points (for rates). */
  asPoints?: boolean;
}) {
  if (a === undefined || b === undefined || !Number.isFinite(a) || !Number.isFinite(b)) {
    return <span className="delta same">—</span>;
  }
  let text: string;
  const diff = b - a;
  if (asPoints) {
    text = `${diff >= 0 ? '+' : ''}${localDecimal((diff * 100).toFixed(2))} pp`;
  } else if (a === 0) {
    text = diff === 0 ? '0%' : b > 0 ? '+∞' : '−∞';
  } else {
    const pct = (diff / Math.abs(a)) * 100;
    text = `${pct >= 0 ? '+' : ''}${localDecimal(pct.toFixed(1))}%`;
  }
  const eps = asPoints ? 0.0005 : Math.abs(a) * 0.01;
  let cls = 'same';
  if (Math.abs(diff) > eps) {
    const better = lowerIsBetter ? diff < 0 : diff > 0;
    cls = better ? 'better' : 'worse';
  }
  return <span className={`delta ${cls}`}>{text}</span>;
}

// ---------- page and form building blocks ----------

/** Empty or explanatory state: a bold title and a line of text. */
export function EmptyState({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <div className="empty">
      <strong>{title}</strong>
      {children}
    </div>
  );
}

/** The page title row: optional breadcrumb and subtitle, actions on the right. */
export function PageHeader({
  title,
  sub,
  breadcrumb,
  children,
}: {
  title?: ReactNode;
  sub?: ReactNode;
  breadcrumb?: ReactNode;
  /** Actions, shown on the right. */
  children?: ReactNode;
}) {
  return (
    <div className="page-head">
      <div>
        {breadcrumb && <div className="breadcrumb">{breadcrumb}</div>}
        {title && <h1>{title}</h1>}
        {sub && <div className="page-sub">{sub}</div>}
      </div>
      {children && (
        <>
          <span className="spacer" />
          {children}
        </>
      )}
    </div>
  );
}

/** A page the signed-in identity may not use. `embedded` drops the title (Settings tabs). */
export function NotAllowed({ title, embedded = false, children }: { title: string; embedded?: boolean; children: ReactNode }) {
  return (
    <>
      {embedded ? null : <PageHeader title={title} />}
      <div className="card">
        <EmptyState title={t('common:misc.notAllowed')}>{children}</EmptyState>
      </div>
    </>
  );
}

/** Validation messages under a form field. */
export function FieldErrors({ msgs }: { msgs: string[] }) {
  if (msgs.length === 0) return null;
  return (
    <>
      {msgs.map((m, i) => (
        <div key={i} className="field-err">
          {m}
        </div>
      ))}
    </>
  );
}

/** One validation message (or nothing). */
export function FieldErr({ msg }: { msg?: string | null }) {
  return msg ? <div className="field-err">{msg}</div> : null;
}

/**
 * Options most people leave alone, folded away. `forceOpen` keeps the
 * section open while something inside needs attention (an error, a value
 * that is not the default).
 */
export function AdvancedOptions({
  title,
  hint,
  forceOpen = false,
  children,
}: {
  title?: string;
  /** Short note next to the title, e.g. the current values. */
  hint?: ReactNode;
  forceOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="adv-options"
      open={open || forceOpen}
      onToggle={(e) => {
        const next = (e.currentTarget as HTMLDetailsElement).open;
        if (next !== open && !forceOpen) setOpen(next);
      }}
    >
      <summary>
        {title ?? t('common:misc.advancedOptions')}
        {hint && <span className="muted"> · {hint}</span>}
      </summary>
      <div className="adv-options-body">{children}</div>
    </details>
  );
}
