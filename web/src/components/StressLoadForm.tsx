// Body of the "Find the limit" tab of the run dialog: from, ceiling, window
// and the break criteria. The load rises over the window until the target
// breaks; the form turns into the `stress` load override (lib/stress.ts).
import { useTranslation } from 'react-i18next';
import { errorsFor } from '../lib/schedule';
import {
  activeWindowChip,
  STRESS_DEFAULTS,
  STRESS_WINDOW_CHIPS_MIN,
  windowMinText,
  windowSeconds,
  type StressForm,
} from '../lib/stress';
import { fmtSeconds } from '../lib/format';
import { AdvancedOptions, FieldErrors } from './ui';

export function StressLoadForm({
  form,
  onChange,
  errors,
  idPrefix,
}: {
  form: StressForm;
  onChange: (f: StressForm) => void;
  /** Validation messages by key: `load.users`, `load.from`, `load.window_ms`, `load.stress.*`, ... */
  errors: Record<string, string[]>;
  idPrefix: string;
}) {
  const { t } = useTranslation(['tests', 'common']);
  const set = (patch: Partial<StressForm>) => onChange({ ...form, ...patch });
  const bad = (...keys: string[]) => errorsFor(errors, ...keys).length > 0;
  const ceilingKey = form.unit === 'users' ? 'load.users' : 'load.rate';
  const chip = activeWindowChip(form);
  const win = windowSeconds(form);
  const unitText = form.unit === 'users' ? 'VUs' : 'it/s';

  const criteriaParts: string[] = [
    t('load.stress.criteriaHint', {
      error: form.errorRatePct || '?',
      factor: form.p95Factor || '?',
      sustain: form.sustainS || '?',
    }),
  ];
  if (form.p95Ms.trim() !== '' && Number(form.p95Ms) > 0) criteriaParts.push(t('load.stress.criteriaP95Ms', { ms: form.p95Ms }));

  const numField = (
    key: keyof StressForm,
    label: string,
    errKey: string,
    opts: { width?: number; placeholder?: string; optional?: boolean } = {},
  ) => (
    <div className="field" style={opts.width ? { width: opts.width, flex: 'none' } : undefined}>
      <label htmlFor={`${idPrefix}-stress-${key}`}>{label}</label>
      <input
        id={`${idPrefix}-stress-${key}`}
        className={`input num ${bad(errKey) ? 'invalid' : ''}`}
        inputMode="decimal"
        placeholder={opts.placeholder}
        value={String(form[key])}
        onChange={(e) => set({ [key]: e.target.value } as Partial<StressForm>)}
      />
      <FieldErrors msgs={errorsFor(errors, errKey)} />
    </div>
  );

  return (
    <div className="stack" style={{ gap: 12, marginTop: 8 }}>
      <div className="hint" style={{ lineHeight: 1.5 }}>
        {t('load.stress.hint', {
          from: form.from || '?',
          to: form.ceiling || '?',
          unit: unitText,
          window: Number.isFinite(win) ? fmtSeconds(win) : '?',
        })}{' '}
        {t('load.stress.caution')} {t('load.unchanged')}
      </div>
      <div className="sched-grid">
        <div className="field">
          <label htmlFor={`${idPrefix}-stress-from`}>{t('load.stress.from')}</label>
          <input
            id={`${idPrefix}-stress-from`}
            className={`input num ${bad('load.from') ? 'invalid' : ''}`}
            inputMode="numeric"
            value={form.from}
            onChange={(e) => set({ from: e.target.value })}
          />
          <FieldErrors msgs={errorsFor(errors, 'load.from')} />
        </div>
        <div className="field">
          <label htmlFor={`${idPrefix}-stress-ceiling`}>{t('load.stress.ceiling')}</label>
          <div className="input-unit">
            <input
              id={`${idPrefix}-stress-ceiling`}
              className={`input num ${bad(ceilingKey, 'load.users', 'load.rate') ? 'invalid' : ''}`}
              inputMode="numeric"
              value={form.ceiling}
              onChange={(e) => set({ ceiling: e.target.value })}
            />
            <select
              className="input"
              aria-label={t('load.unit')}
              value={form.unit}
              onChange={(e) => set({ unit: e.target.value as StressForm['unit'] })}
            >
              <option value="users">VUs</option>
              <option value="rate">it/s</option>
            </select>
          </div>
          <FieldErrors msgs={errorsFor(errors, 'load.users', 'load.rate')} />
        </div>
      </div>
      <div className="field">
        <span className="label">{t('load.stress.window')}</span>
        <div className="row wrap" style={{ gap: 10, alignItems: 'center' }}>
          <div className="chips" style={{ marginTop: 0 }}>
            {STRESS_WINDOW_CHIPS_MIN.map((m) => (
              <button
                key={m}
                type="button"
                className={`chip ${chip === m ? 'on' : ''}`}
                onClick={() => set({ windowMin: windowMinText(m) })}
              >
                {t('load.stress.windowChip', { n: m })}
              </button>
            ))}
          </div>
          <div className="input-unit" style={{ width: 120 }}>
            <input
              id={`${idPrefix}-stress-window`}
              className={`input num ${bad('load.window_ms') ? 'invalid' : ''}`}
              inputMode="decimal"
              aria-label={t('load.stress.windowCustom')}
              value={form.windowMin}
              onChange={(e) => set({ windowMin: e.target.value })}
            />
            <span className="unit-addon">{t('load.stress.minutes')}</span>
          </div>
        </div>
        <FieldErrors msgs={errorsFor(errors, 'load.window_ms')} />
      </div>
      <AdvancedOptions
        title={t('load.stress.criteria')}
        hint={criteriaParts.join(', ')}
        forceOpen={bad('load.stress')}
      >
        <div className="sched-grid">
          {numField('errorRatePct', t('load.stress.errorRate'), 'load.stress.error_rate', { placeholder: String(STRESS_DEFAULTS.errorRatePct) })}
          {numField('p95Factor', t('load.stress.p95Factor'), 'load.stress.p95_factor', { placeholder: String(STRESS_DEFAULTS.p95Factor) })}
          <div className="field">
            <label htmlFor={`${idPrefix}-stress-p95Ms`}>
              {t('load.stress.p95Ms')} <span className="label-opt">{t('common:misc.optional')}</span>
            </label>
            <input
              id={`${idPrefix}-stress-p95Ms`}
              className={`input num ${bad('load.stress.p95_ms') ? 'invalid' : ''}`}
              inputMode="decimal"
              value={form.p95Ms}
              onChange={(e) => set({ p95Ms: e.target.value })}
            />
            <FieldErrors msgs={errorsFor(errors, 'load.stress.p95_ms')} />
          </div>
          {numField('sustainS', t('load.stress.sustain'), 'load.stress.sustain_s', { placeholder: String(STRESS_DEFAULTS.sustainS) })}
          {numField('warmupS', t('load.stress.warmup'), 'load.stress.warmup_s', { placeholder: String(STRESS_DEFAULTS.warmupS) })}
        </div>
        <label className="checkbox">
          <input type="checkbox" checked={form.stopAtBreak} onChange={(e) => set({ stopAtBreak: e.target.checked })} />{' '}
          {t('load.stress.stopAtBreak')}
        </label>
      </AdvancedOptions>
    </div>
  );
}
