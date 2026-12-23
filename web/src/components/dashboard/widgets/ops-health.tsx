// "Test health" widget: score ring, checklist and the formula explanation.
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { FocusRunData, HealthPart, TestHealth } from '../../../lib/dashboard';
import { wholePct } from '../../../lib/dashboard';
import { fmtDateTime } from '../../../lib/format';
import { Icon } from '../../ui';
import { DashCard, DashEmpty, useDashPalette } from '../DashCommon';
import type { WidgetProps } from '../types';
import { gateCard } from './ops-shared';

const R = 48;
const CIRC = 2 * Math.PI * R;

function Gauge({ score, size }: { score: number | null; size: number }) {
  const { t } = useTranslation('dashboard');
  const pal = useDashPalette();
  const color = score === null ? pal.gray : score >= 80 ? pal.green : score >= 50 ? pal.amber : pal.red;
  const frac = score === null ? 0 : Math.max(0, Math.min(100, score)) / 100;
  return (
    <div className="ops-gauge" style={{ width: size, height: size }}>
      <svg
        viewBox="0 0 120 120"
        width={size}
        height={size}
        role="img"
        aria-label={score === null ? t('health.scoreNa') : t('health.scoreLabel', { score })}
      >
        <circle cx="60" cy="60" r={R} fill="none" stroke={pal.grid} strokeWidth="11" />
        {score !== null && (
          <circle
            cx="60"
            cy="60"
            r={R}
            fill="none"
            stroke={color}
            strokeWidth="11"
            strokeLinecap="round"
            strokeDasharray={`${CIRC * frac} ${CIRC}`}
            transform="rotate(-90 60 60)"
          />
        )}
      </svg>
      <div className="ops-gauge-text">
        <b style={{ color: score === null ? undefined : color }}>{score === null ? 'N/A' : score}</b>
        {score !== null && <small>/ 100</small>}
      </div>
    </div>
  );
}

function Formula({ health }: { health: TestHealth }) {
  const { t } = useTranslation('dashboard');
  const known = health.parts.filter((p) => p.score !== null);
  const totalW = known.reduce((s, p) => s + p.weight, 0);
  const part = (p: HealthPart) => {
    const effective = p.score !== null && totalW > 0 ? p.weight / totalW : null;
    return (
      <li key={p.key}>
        <div className="ops-formula-head">
          <b>{p.label}</b>
          <span>
            {effective !== null && Math.abs(effective - p.weight) > 0.005
              ? t('health.weightCounts', { pct: wholePct(p.weight), effective: wholePct(effective) })
              : t('health.weight', { pct: wholePct(p.weight) })}
          </span>
        </div>
        <div className="ops-formula-detail">
          {`${p.score === null ? t('health.noDataLeftOut') : t('health.partScore', { pct: wholePct(p.score) })} `}
          {p.detail}
        </div>
      </li>
    );
  };
  return (
    <>
      <p>{t('health.intro', { n: health.parts.length })}</p>
      <ul>{health.parts.map(part)}</ul>
      <p className="ops-formula-foot">{t('health.foot')}</p>
    </>
  );
}

/** "Last run · <test> · <date>" or "Live · <test>", from health.scope (falls back to the focus run). */
function HealthScope({ health, focus }: { health: TestHealth; focus: FocusRunData }) {
  const { t } = useTranslation('dashboard');
  const s = health.scope ?? { testName: focus.run.test_name, startedAt: focus.run.started_at, live: focus.live };
  const name = s.testName || t('kit.unnamedTest');
  const text = s.live ? t('health.scopeLive', { name }) : t('health.scopeLast', { name, date: fmtDateTime(s.startedAt) });
  return (
    <div className="ops-scope">
      <span className="ops-scope-name" title={text}>
        {text}
      </span>
    </div>
  );
}

function CheckIcon({ state }: { state: 'ok' | 'warn' | 'bad' | 'na' }) {
  const { t } = useTranslation('dashboard');
  if (state === 'na') {
    return (
      <span className="ops-check na" aria-label={t('health.noData')} title={t('health.noData')}>
        –
      </span>
    );
  }
  const name = state === 'ok' ? 'check' : state === 'warn' ? 'alert' : 'x';
  const label = state === 'ok' ? t('health.ok') : state === 'warn' ? t('health.warning') : t('health.failed');
  return (
    <span className={`ops-check ${state}`} role="img" aria-label={label} title={label}>
      <Icon name={name} size={14} />
    </span>
  );
}

export function HealthWidget({ model, span }: WidgetProps) {
  const { t } = useTranslation('dashboard');
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onDown = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
    };
  }, [open]);

  const title = t('cards.health.title');
  const gate = gateCard(model, title, 'activity');
  if (gate) return <>{gate}</>;
  const focus = model.raw?.focus ?? null;
  const health = model.health;
  const info = health ? (
    <button
      type="button"
      className="ops-info"
      aria-label={t('health.howCalculated')}
      aria-expanded={open}
      onClick={() => setOpen((v) => !v)}
    >
      i
    </button>
  ) : undefined;

  if (!focus || !health) {
    return (
      <DashCard title={title} icon="activity">
        <DashEmpty title={t('health.noRun')}>{t('health.noRunBody')}</DashEmpty>
      </DashCard>
    );
  }

  const wide = span >= 5;
  return (
    <DashCard title={title} icon="activity" extra={info}>
      <div className="ops-pop-wrap" ref={wrap}>
        <HealthScope health={health} focus={focus} />
        <div className={`ops-health ${wide ? 'wide' : ''}`}>
          <div className="ops-health-score">
            <Gauge score={health.score} size={wide ? 124 : 108} />
            <span className="ops-health-label">{t('health.score')}</span>
          </div>
          <ul className="ops-checks">
            {health.checks.length === 0 && <li className="ops-muted">{t('health.noChecks')}</li>}
            {health.checks.map((c, i) => (
              <li key={`${c.label}-${i}`}>
                <CheckIcon state={c.state} />
                <span>{c.label}</span>
              </li>
            ))}
          </ul>
        </div>
        {open && (
          <div className="ops-pop" role="dialog" aria-label={t('health.howCalculated')}>
            <Formula health={health} />
          </div>
        )}
      </div>
    </DashCard>
  );
}
