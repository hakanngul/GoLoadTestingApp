// Small building blocks shared by every dashboard widget.
import { useEffect, useState, type ReactNode } from 'react';
import type { RunStatus } from '../../api/types';
import { t } from '../../i18n/index.ts';
import { Icon } from '../ui';
import './dashboard.css';

/** Chart colours of the dashboard (CSS --dash-* on :root, theme and palette aware). */
export interface DashPalette {
  accent: string;
  blue: string;
  purple: string;
  orange: string;
  gray: string;
  red: string;
  green: string;
  amber: string;
  grid: string;
  text2: string;
  surface: string;
  border: string;
}

function readDashPalette(): DashPalette {
  const cs = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
  return {
    accent: v('--dash-accent', '#ffdf00'),
    blue: v('--dash-blue', '#4f8dff'),
    purple: v('--dash-purple', '#8b5cf6'),
    orange: v('--dash-orange', '#f97316'),
    gray: v('--dash-gray', '#8992a3'),
    red: v('--dash-red', '#ef4444'),
    green: v('--dash-green', '#10b981'),
    amber: v('--dash-amber', '#f59e0b'),
    grid: v('--dash-grid', '#232731'),
    text2: v('--text-2', '#8992a3'),
    surface: v('--surface', '#181b22'),
    border: v('--border', '#2c303a'),
  };
}

/** Re-reads the colours when the theme or palette changes (like charts.usePalette). */
export function useDashPalette(): DashPalette {
  const [p, setP] = useState<DashPalette>(readDashPalette);
  useEffect(() => {
    const obs = new MutationObserver(() => setP(readDashPalette()));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-palette'] });
    return () => obs.disconnect();
  }, []);
  return p;
}

/** The card every widget renders. */
export function DashCard({
  title,
  icon,
  sub,
  extra,
  flush = false,
  stacked = false,
  children,
  className = '',
}: {
  title: ReactNode;
  icon?: string;
  sub?: ReactNode;
  /** Right side of the head (badge, "View all →" link, toggles). */
  extra?: ReactNode;
  /** Body without padding (tables). */
  flush?: boolean;
  /** Show `sub` under the title instead of beside it. */
  stacked?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`dash-card ${className}`}>
      <header className="dash-card-head">
        {icon && (
          <span className="dash-card-icon" aria-hidden="true">
            <Icon name={icon} size={15} />
          </span>
        )}
        {stacked && sub ? (
          <div className="dash-card-titles">
            <h2>{title}</h2>
            <span className="dash-card-sub">{sub}</span>
          </div>
        ) : (
          <>
            <h2>{title}</h2>
            {sub && <span className="dash-card-sub">{sub}</span>}
          </>
        )}
        {extra && <div className="dash-card-extra">{extra}</div>}
      </header>
      <div className={`dash-card-body ${flush ? 'flush' : ''}`}>{children}</div>
    </section>
  );
}

export function DashEmpty({ title, children, action }: { title?: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="dash-empty">
      {title && <strong>{title}</strong>}
      {children}
      {action}
    </div>
  );
}

/** Loading placeholder: `lines` bars of decreasing width. */
export function DashSkeleton({ lines = 3, height = 12 }: { lines?: number; height?: number }) {
  return (
    <div aria-busy="true" aria-label={t('dashboard:kit.loadingAria')} style={{ display: 'grid', gap: 10, padding: '4px 0' }}>
      {Array.from({ length: lines }, (_, i) => (
        <span key={i} className="dash-skel" style={{ height, width: `${100 - i * 12}%` }} />
      ))}
    </div>
  );
}

/** "N/A" for a value the backend does not provide (never shown as 0). */
export function NA({ title }: { title?: string }) {
  return (
    <span className="dash-na" title={title ?? t('dashboard:kit.notAvailable')}>
      N/A
    </span>
  );
}

export function runStatusTone(s: RunStatus | string): 'good' | 'bad' | 'warn' | 'info' | '' {
  switch (s) {
    case 'passed':
      return 'good';
    case 'failed':
    case 'error':
      return 'bad';
    case 'stopped':
      return 'warn';
    case 'running':
    case 'queued':
      return 'info';
    default:
      return '';
  }
}

const STATUS_LABELS: readonly string[] = ['queued', 'running', 'passed', 'failed', 'stopped', 'error'];

export function RunStatusBadge({ status }: { status: RunStatus | string }) {
  const known = STATUS_LABELS.includes(status);
  return <span className={`dash-status ${runStatusTone(status)}`}>{known ? t(`common:status.${status as RunStatus}`) : status}</span>;
}

export function MethodTag({ method }: { method: string }) {
  if (!method) return null;
  return <span className={`dash-method ${method.toLowerCase()}`}>{method}</span>;
}

/** Horizontal bar 0..1. */
export function DashBar({ value, tone, label }: { value: number; tone?: 'good' | 'warn' | 'bad' | 'info' | 'purple' | 'accent'; label?: string }) {
  const v = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
  return (
    <div className="dash-bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v * 100)} aria-label={label}>
      <i className={tone ?? ''} style={{ width: `${v * 100}%` }} />
    </div>
  );
}
