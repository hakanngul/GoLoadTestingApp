// The "Load" field of the Run, Schedule and Suite dialogs: keep the saved
// load, scale its peak, or replace the stages with ramp-up / hold /
// ramp-down. One component so the three dialogs word and validate it the
// same way. The saved test is never changed.
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { fmtSeconds } from '../lib/format';
import { errorsFor, unitForModel, type LoadForm } from '../lib/schedule';
import { unitFor } from '../lib/scenario';
import { FieldErrors } from './ui';

export interface LoadInfo {
  model: 'open' | 'closed';
  peak: number;
  /** Planned duration in seconds, when known. */
  total?: number;
}

const unitLabel = (u: LoadForm['unit']) => (u === 'users' ? 'VUs' : 'it/s');

// Labels come from this namespace (by mode id) so the text follows the UI language.
const MODE_IDS: LoadForm['mode'][] = ['keep', 'scale', 'profile'];

export function LoadOverrideField({
  load,
  onChange,
  info,
  errors,
  idPrefix,
  layout = 'form',
  stressTab,
}: {
  load: LoadForm;
  onChange: (l: LoadForm) => void;
  /** The scenario's own load; undefined while it is unknown. */
  info: LoadInfo | undefined;
  /** Validation messages by key: `load`, `load.users`, `load.rate`, `load.ramp_up_ms`, ... */
  errors: Record<string, string[]>;
  /** Prefix of the element ids. */
  idPrefix: string;
  /** `form`: labelled grid in a dialog section. `inline`: one compact row (suite items). */
  layout?: 'form' | 'inline';
  /**
   * Adds the fourth tab "Find the limit" (form layout; single runs only, the
   * server refuses stress in schedules and suites). While active it replaces
   * the other tabs' content with `panel`.
   */
  stressTab?: { active: boolean; onActiveChange: (on: boolean) => void; panel: ReactNode };
}) {
  const { t } = useTranslation('tests');
  const set = (patch: Partial<LoadForm>) => onChange({ ...load, ...patch });
  const stressOn = layout === 'form' && !!stressTab?.active;
  const pickMode = (mode: LoadForm['mode']) => {
    if (stressTab?.active) stressTab.onActiveChange(false);
    // Leaving "keep" starts from the scenario's own model and peak.
    if (mode !== 'keep' && load.mode === 'keep' && info) {
      set({ mode, unit: unitForModel(info.model), target: String(info.peak || 10) });
    } else {
      set({ mode });
    }
  };
  const overridden = load.mode !== 'keep';
  const targetBad = errorsFor(errors, 'load.users', 'load.rate').length > 0;
  const bad = (key: string) => errorsFor(errors, key).length > 0;

  const hint = (
    <div className="hint" style={{ marginTop: layout === 'inline' ? 6 : 8 }}>
      {load.mode === 'keep' &&
        (info
          ? t(info.total ? 'load.hintKeepTotal' : 'load.hintKeep', {
              model: info.model,
              peak: info.peak,
              unit: unitFor(info.model),
              total: info.total ? fmtSeconds(info.total) : '',
            })
          : t('load.hintKeepUnknown'))}
      {load.mode === 'scale' && t('load.hintScale')}
      {load.mode === 'profile' && t('load.hintProfile')}{' '}
      {layout === 'inline' && overridden ? t('load.unchangedMarked') : t('load.unchanged')}
    </div>
  );

  const modes = (
    <div className="segmented" aria-label={t('load.label')}>
      {MODE_IDS.map((id) => (
        <button key={id} type="button" className={!stressOn && load.mode === id ? 'on' : ''} onClick={() => pickMode(id)}>
          {t(`load.mode.${id}`)}
        </button>
      ))}
      {layout === 'form' && stressTab && (
        <button type="button" className={stressOn ? 'on' : ''} onClick={() => stressTab.onActiveChange(true)}>
          {t('load.mode.stress')}
        </button>
      )}
    </div>
  );
  const targetLabel = load.mode === 'scale' ? t('load.newPeak') : t('load.target');
  const unitSelect = (
    <select
      className="input"
      aria-label={t('load.unit')}
      value={load.unit}
      onChange={(e) => set({ unit: e.target.value as LoadForm['unit'] })}
    >
      <option value="users">VUs</option>
      <option value="rate">it/s</option>
    </select>
  );
  const rampInputs = (
    <div className="dur-triple" style={layout === 'inline' ? { width: 260 } : undefined}>
      <input
        aria-label={t('load.rampUp')}
        className={`input mono ${bad('load.ramp_up_ms') ? 'invalid' : ''}`}
        placeholder="30s"
        value={load.rampUp}
        onChange={(e) => set({ rampUp: e.target.value })}
      />
      <input
        aria-label={t('load.hold')}
        className={`input mono ${bad('load.hold_ms') ? 'invalid' : ''}`}
        placeholder="1m"
        value={load.hold}
        onChange={(e) => set({ hold: e.target.value })}
      />
      <input
        aria-label={t('load.rampDown')}
        className={`input mono ${bad('load.ramp_down_ms') ? 'invalid' : ''}`}
        placeholder="0s"
        value={load.rampDown}
        onChange={(e) => set({ rampDown: e.target.value })}
      />
    </div>
  );

  if (layout === 'inline') {
    return (
      <div className="suite-load">
        <div className="row wrap" style={{ gap: 10 }}>
          {modes}
          {overridden && (
            <div className="input-unit" style={{ width: 170 }}>
              <input
                className={`input num ${targetBad ? 'invalid' : ''}`}
                inputMode="numeric"
                aria-label={targetLabel}
                value={load.target}
                onChange={(e) => set({ target: e.target.value })}
              />
              {unitSelect}
            </div>
          )}
          {load.mode === 'profile' && rampInputs}
        </div>
        {hint}
        <FieldErrors msgs={errorsFor(errors, 'load')} />
      </div>
    );
  }

  if (stressOn) {
    return (
      <>
        {modes}
        {stressTab?.panel}
      </>
    );
  }

  return (
    <>
      {modes}
      {hint}
      {overridden && (
        <div className="sched-grid" style={{ marginTop: 12 }}>
          <div className="field">
            <label htmlFor={`${idPrefix}-target`}>{targetLabel}</label>
            <div className="input-unit">
              <input
                id={`${idPrefix}-target`}
                className={`input num ${targetBad ? 'invalid' : ''}`}
                inputMode="numeric"
                value={load.target}
                onChange={(e) => set({ target: e.target.value })}
              />
              {unitSelect}
            </div>
          </div>
          {load.mode === 'profile' ? (
            <div className="field">
              <span className="label">{t('load.rampTriple')}</span>
              {rampInputs}
            </div>
          ) : (
            <div className="field">
              <span className="label">{t('load.scenarioPeak')}</span>
              <div className="hint" style={{ paddingTop: 7 }}>
                {info ? `${info.peak} ${unitFor(info.model)} → ${load.target || '?'} ${unitLabel(load.unit)}` : '—'}
              </div>
            </div>
          )}
          <div style={{ gridColumn: 'span 2' }}>
            <FieldErrors msgs={errorsFor(errors, 'load')} />
          </div>
        </div>
      )}
    </>
  );
}
