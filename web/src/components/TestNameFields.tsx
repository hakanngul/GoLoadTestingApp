// The test name as three fields: area (UI / API / ...), package (Billing,
// Catalog, ...) and name. The Tests page groups by the first two segments of
// the name ("API · Catalog · PopularItems"), so the fields only compose that
// name; nothing else is stored (see src/lib/testGroups.ts).
import { useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api/client';
import { useAsync } from '../lib/hooks';
import { composeName, nameCatalog, nameParts, type NameParts } from '../lib/testGroups';

const NO_AREA = '';
const OTHER = '\u0000other';

export function TestNameFields({
  value,
  onChange,
  idPrefix,
  namePlaceholder,
}: {
  /** The full test name. */
  value: string;
  onChange: (full: string) => void;
  idPrefix: string;
  namePlaceholder?: string;
}) {
  const { t } = useTranslation(['tests', 'common']);
  const listId = useId();
  const tests = useAsync(() => api.listTests(), []);
  const catalog = useMemo(() => nameCatalog((tests.data ?? []).map((x) => x.name)), [tests.data]);

  // The fields keep what is typed (spaces included); the composed name is
  // sent up on every change. A change from outside (YAML tab, loading the
  // test) that is not what these fields compose resets them.
  const [parts, setParts] = useState<NameParts>(() => nameParts(value));
  useEffect(() => {
    if (composeName(parts) !== value) setParts(nameParts(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  const [custom, setCustom] = useState(false);

  const update = (next: Partial<NameParts>) => {
    const p = { ...parts, ...next };
    setParts(p);
    onChange(composeName(p));
  };

  const known = catalog.areas.includes(parts.area);
  const showCustom = custom || (parts.area !== NO_AREA && !known);
  const packages = catalog.packages[parts.area.trim()] ?? [];
  const full = composeName(parts);

  const areaButton = (key: string, label: string) => {
    const on = key === OTHER ? showCustom : !showCustom && parts.area === key;
    return (
      <button
        key={key || 'none'}
        type="button"
        role="radio"
        aria-checked={on}
        className={on ? 'on' : ''}
        onClick={() => {
          if (key === OTHER) {
            setCustom(true);
            if (known || parts.area === NO_AREA) update({ area: '' });
            return;
          }
          setCustom(false);
          update(key === NO_AREA ? { area: '', pkg: '' } : { area: key });
        }}
      >
        {label}
      </button>
    );
  };

  return (
    <div className="form-grid">
      <div className="field span-12">
        <span className="label">{t('names.area')}</span>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <div className="segmented" role="radiogroup" aria-label={t('names.area')}>
            {catalog.areas.map((a) => areaButton(a, a))}
            {areaButton(OTHER, t('names.otherArea'))}
            {areaButton(NO_AREA, t('names.noArea'))}
          </div>
          {showCustom && (
            <input
              id={`${idPrefix}-area`}
              className="input"
              style={{ width: 180 }}
              value={parts.area}
              placeholder={t('names.areaPlaceholder')}
              aria-label={t('names.customArea')}
              onChange={(e) => update({ area: e.target.value })}
            />
          )}
        </div>
      </div>
      {parts.area.trim() !== NO_AREA && (
        <div className="field span-4">
          <label htmlFor={`${idPrefix}-pkg`}>
            {t('names.package')} <span className="label-opt">{t('common:misc.optional')}</span>
          </label>
          <input
            id={`${idPrefix}-pkg`}
            className="input"
            list={listId}
            value={parts.pkg}
            placeholder={packages[0] ? t('names.packagePlaceholder', { example: packages[0] }) : t('names.packagePlaceholderEmpty')}
            onChange={(e) => update({ pkg: e.target.value })}
          />
          <datalist id={listId}>
            {packages.map((p) => (
              <option key={p} value={p} />
            ))}
          </datalist>
        </div>
      )}
      <div className={`field ${parts.area.trim() !== NO_AREA ? 'span-8' : 'span-12'}`}>
        <label htmlFor={`${idPrefix}-name`}>{t('names.name')}</label>
        <input
          id={`${idPrefix}-name`}
          className="input"
          value={parts.name}
          placeholder={namePlaceholder}
          onChange={(e) => update({ name: e.target.value })}
        />
      </div>
      <div className="field span-12">
        <div className="hint">
          {t('names.preview')} <b className="mono">{full || '—'}</b>
          {parts.area.trim() !== NO_AREA ? (
            <> · {t('names.groupedAs', { area: parts.area.trim(), pkg: parts.pkg.trim() || t('names.noPackage') })}</>
          ) : (
            <> · {t('names.ungrouped')}</>
          )}
        </div>
      </div>
    </div>
  );
}
