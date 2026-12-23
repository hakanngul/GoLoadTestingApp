import { useEffect, useState, type ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import type { EnvironmentConfig, TryFix, TryHeader, TryHint, TryResult, TryStep } from '../api/types';
import { trServer } from '../i18n/server.ts';
import { envLabel } from '../lib/environments';
import { fmtBytes } from '../lib/format';
import { fmtMs, headerValue, prettyBody, redirectLines, sortHints, stepBadge, summary } from '../lib/trial';
import { ErrorAlert, Icon } from './ui';
import '../pages/environments.css';

/**
 * Drawer showing the result of a "Test request" (one iteration of the
 * scenario): hints with one-click fixes at the top, then one expandable row
 * per step.
 */
export function TryPanel({
  result,
  loading,
  error,
  stale,
  onClose,
  onRerun,
  onApply,
  environments,
  env,
  onEnv,
}: {
  result: TryResult | null;
  loading: boolean;
  error: unknown;
  /** The scenario changed since this result was produced. */
  stale: boolean;
  onClose: () => void;
  onRerun: () => void;
  /** Applies a fix to the editor; returns false when it no longer applies. */
  onApply: (fix: TryFix) => boolean;
  /** Environments to choose from (absent while not loaded: the server uses its default). */
  environments?: EnvironmentConfig;
  /** Name of the chosen environment. */
  env?: string;
  /** Called with the new environment; the page sends the request again. */
  onEnv?: (name: string) => void;
}) {
  const { t } = useTranslation(['tests', 'common']);
  const choices = (environments?.environments ?? []).filter((e) => e.enabled);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="drawer-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="drawer" role="dialog" aria-modal="true" aria-labelledby="try-title">
        <div className="drawer-head">
          <div>
            <h2 id="try-title">{t('trial.title')}</h2>
            <div className="hint">{t('trial.subtitle')}</div>
          </div>
          <span className="grow" />
          {onEnv && choices.length > 1 && (
            <label className="env-try-pick">
              {t('trial.env')}
              <select
                className="input"
                value={env ?? ''}
                disabled={loading}
                onChange={(e) => onEnv(e.target.value)}
                aria-label={t('trial.env')}
              >
                {choices.map((e) => (
                  <option key={e.name} value={e.name}>
                    {envLabel(e)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button className="btn sm" onClick={onRerun} disabled={loading}>
            <Icon name="refresh" size={13} /> {loading ? t('common:actions.sending') : t('trial.sendAgain')}
          </button>
          <button className="btn ghost icon sm" onClick={onClose} aria-label={t('common:actions.close')}>
            <Icon name="x" />
          </button>
        </div>
        <div className="drawer-body">
          {loading && !result ? (
            <div className="try-loading">
              <span className="spinner lg" />
              <span>{t('trial.sendingOne')}</span>
            </div>
          ) : error ? (
            <ErrorAlert error={error} title={t('trial.failed')} />
          ) : result ? (
            <TryResultView result={result} stale={stale} loading={loading} onApply={onApply} />
          ) : null}
        </div>
      </aside>
    </div>
  );
}

function TryResultView({
  result,
  stale,
  loading,
  onApply,
}: {
  result: TryResult;
  stale: boolean;
  loading: boolean;
  onApply: (fix: TryFix) => boolean;
}) {
  const { t } = useTranslation(['tests', 'common']);
  const sum = summary(result);
  const firstFailed = result.steps.findIndex((s) => s.state === 'failed');
  const [open, setOpen] = useState<Set<number>>(() => new Set(firstFailed >= 0 ? [firstFailed] : []));
  const [applied, setApplied] = useState<Set<number>>(new Set());
  const hints = sortHints(result.hints);
  const dataKeys = Object.keys(result.data ?? {}).sort((a, b) => a.localeCompare(b));

  const toggle = (i: number) =>
    setOpen((o) => {
      const n = new Set(o);
      if (n.has(i)) n.delete(i);
      else n.add(i);
      return n;
    });

  return (
    <div className={`stack ${loading ? 'try-refreshing' : ''}`} style={{ gap: 14 }}>
      <div className={`try-summary ${sum.tone}`}>
        <span className="try-summary-icon">
          <Icon name={sum.tone === 'good' ? 'check' : 'alert'} size={16} />
        </span>
        <strong>{sum.text}</strong>
        <span className="grow" />
        <span className="muted num">{t('trial.total', { time: fmtMs(result.duration_ms) })}</span>
      </div>
      {stale && (
        <div className="hint try-stale">
          <Icon name="alert" size={12} /> {t('trial.stale')}
        </div>
      )}
      {dataKeys.length > 0 && (
        <div className="try-data">
          <span className="label" style={{ margin: 0 }}>
            {t('trial.csvRow')}
          </span>
          {dataKeys.map((k) => (
            <span className="try-var mono" key={k}>
              {k}={result.data[k]}
            </span>
          ))}
        </div>
      )}

      {hints.length > 0 && (
        <section className="stack" style={{ gap: 6 }} aria-label={t('trial.hints')}>
          {hints.map((h, i) => (
            <HintRow
              key={i}
              hint={h}
              applied={applied.has(i)}
              onApply={(fix) => {
                if (onApply(fix)) setApplied((a) => new Set(a).add(i));
              }}
            />
          ))}
        </section>
      )}

      <section className="try-steps" aria-label={t('trial.steps')}>
        {result.steps.map((s, i) => (
          <StepRow key={`${s.name}-${i}`} n={i + 1} step={s} open={open.has(i)} onToggle={() => toggle(i)} />
        ))}
      </section>
    </div>
  );
}

function HintRow({ hint, applied, onApply }: { hint: TryHint; applied: boolean; onApply: (f: TryFix) => void }) {
  const { t } = useTranslation(['tests', 'common']);
  const icon = hint.level === 'info' ? 'flag' : 'alert';
  return (
    <div className={`try-hint ${hint.level}`}>
      <span className="try-hint-icon">
        <Icon name={icon} size={14} />
      </span>
      <div className="try-hint-text">
        {hint.step && <span className="try-hint-step">{hint.step}</span>}
        <span>{trServer(hint.message)}</span>
        {hint.fix && (
          <div className="try-fix">
            <code className="mono">{hint.fix.value}</code>
            <button className="btn sm primary" disabled={applied} onClick={() => onApply(hint.fix!)}>
              {applied ? (
                <>
                  <Icon name="check" size={12} /> {t('trial.applied')}
                </>
              ) : (
                t('common:actions.apply')
              )}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function StepRow({ n, step, open, onToggle }: { n: number; step: TryStep; open: boolean; onToggle: () => void }) {
  const b = stepBadge(step);
  const notRun = step.state === 'not_run';
  return (
    <div className={`try-step ${step.state} ${open ? 'open' : ''}`}>
      <button className="try-step-row" onClick={onToggle} aria-expanded={open} disabled={notRun && !step.url}>
        <span className="try-step-n num">{n}</span>
        <span className={`badge plain ${b.tone}`}>{b.label}</span>
        <span className="try-step-name">{step.name}</span>
        <span className="try-step-url mono" title={step.url}>
          {step.kind === 'ws' ? 'WS' : step.method} {step.url}
        </span>
        <span className="muted num try-step-time">{notRun ? '' : fmtMs(step.duration_ms)}</span>
        <span className={`try-chev ${open ? 'on' : ''}`}>
          <Icon name="chevron" size={14} />
        </span>
      </button>
      {open && <StepDetails step={step} />}
    </div>
  );
}

function StepDetails({ step }: { step: TryStep }) {
  const { t } = useTranslation(['tests', 'common']);
  if (step.state === 'not_run') {
    return <div className="try-details hint">{t('trial.stepNotRun')}</div>;
  }
  const ct = headerValue(step.response_headers, 'content-type');
  const hops = redirectLines(step);
  const cookiesSent = step.cookies_sent ?? [];
  const cookiesSet = step.cookies_set ?? [];
  return (
    <div className="try-details">
      {step.error && <div className="alert bad mono try-error">{trServer(step.error)}</div>}

      {step.assertions.length > 0 && (
        <Block title={t('trial.assertions')}>
          <ul className="try-checks">
            {step.assertions.map((a, i) => (
              <li key={i} className={a.passed ? 'good' : 'bad'}>
                <Icon name={a.passed ? 'check' : 'x'} size={12} />
                <span className="mono">{a.assertion}</span>
                {a.message && <span className="muted"> — {trServer(a.message)}</span>}
              </li>
            ))}
          </ul>
        </Block>
      )}

      {step.extracted.length > 0 && (
        <Block title={t('trial.extracted')}>
          <table className="try-kv">
            <tbody>
              {step.extracted.map((x, i) => (
                <tr key={i}>
                  <td className="mono">{`{{${x.var}}}`}</td>
                  <td className={x.ok ? 'mono' : 'bad'}>
                    {x.ok ? x.value || <span className="muted">{t('trial.emptyValue')}</span> : trServer(x.error ?? '')}
                  </td>
                  <td className="muted mono">
                    {x.source} {x.expr}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Block>
      )}

      {step.messages && step.messages.length > 0 && (
        <Block title={t('trial.messages')}>
          <ul className="try-checks">
            {step.messages.map((m, i) => (
              <li key={i} className={m.error ? 'bad' : 'good'}>
                <Icon name={m.error ? 'x' : 'check'} size={12} />
                <span className="mono">{m.name}</span>
                <span className="muted"> {fmtMs(m.duration_ms)}</span>
                {m.error && <span className="muted"> — {trServer(m.error)}</span>}
              </li>
            ))}
          </ul>
        </Block>
      )}

      {hops.length > 0 && (
        <Block
          title={
            <>
              {t('trial.redirects')} <span className="muted num">· {hops.length}</span>
            </>
          }
        >
          <ul className="try-checks">
            {hops.map((h, i) => (
              <li key={i}>
                <span className="badge plain warn">{h.status}</span>
                <span className="mono">{h.text}</span>
                {h.cookies.length > 0 && <span className="muted"> — {t('trial.setsCookie', { names: h.cookies.join(', ') })}</span>}
              </li>
            ))}
          </ul>
          {step.final_url && (
            <div className="hint">
              <Trans
                t={t}
                i18nKey="trial.finalUrl"
                values={{ url: step.final_url }}
                components={{ mono: <span className="mono" /> }}
              />
            </div>
          )}
        </Block>
      )}

      <Block title={t('trial.request')}>
        {step.url && (
          <div className="mono try-url">
            <strong>{step.kind === 'ws' ? 'WS' : step.method}</strong> {step.url}
          </div>
        )}
        {cookiesSent.length > 0 && (
          <div className="hint">
            {hops.length > 0 ? t('trial.cookiesSentFinal') : t('trial.cookiesSent')}{' '}
            <span className="mono">{cookiesSent.join(', ')}</span>
          </div>
        )}
        <Headers h={step.request_headers} />
        {step.request_body && <pre className="try-body">{prettyBody(step.request_body)}</pre>}
      </Block>

      {step.status > 0 && (
        <Block
          title={
            <>
              {t('trial.response')} <span className="muted num">· {step.status} · {fmtBytes(step.bytes)}</span>
            </>
          }
        >
          {cookiesSet.length > 0 && (
            <div className="hint">
              {t('trial.cookiesStored')} <span className="mono">{cookiesSet.join(', ')}</span>
            </div>
          )}
          <Headers h={step.response_headers} />
          {step.body_binary ? (
            <div className="hint">{t('trial.binaryBody', { size: fmtBytes(step.bytes) })}</div>
          ) : step.body ? (
            <>
              <pre className="try-body">{prettyBody(step.body, ct)}</pre>
              {step.body_truncated && <div className="hint">{t('trial.bodyTruncated')}</div>}
            </>
          ) : (
            <div className="hint">{t('trial.emptyBody')}</div>
          )}
        </Block>
      )}
    </div>
  );
}

function Block({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <div className="try-block">
      <div className="try-block-title">{title}</div>
      {children}
    </div>
  );
}

function Headers({ h }: { h: TryHeader[] }) {
  if (h.length === 0) return null;
  return (
    <table className="try-kv">
      <tbody>
        {h.map((x, i) => (
          <tr key={i}>
            <td className="mono muted">{x.name}</td>
            <td className="mono">{x.value}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
