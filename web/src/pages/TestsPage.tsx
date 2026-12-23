import { Fragment, lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api/client';
import type { Test } from '../api/types';
import { ConfirmDialog, EmptyState, ErrorAlert, Icon, Loading, StatusBadge } from '../components/ui';
import { fmtMs, fmtPct, fmtSeconds, timeAgo } from '../lib/format';
import { useAsync, useNow } from '../lib/hooks';
import { summarizeYaml, unitFor } from '../lib/scenario';
import { CardPage } from '../components/cards/CardPage';
import { pageCatalog, pinnedCard } from '../lib/sharedCards';
import {
  areaCounts,
  AREA_FILTERS,
  filterTests,
  groupTests,
  initialView,
  parseAreaFilter,
  parseCollapsed,
  parseViewMode,
  queryTokens,
  serializeCollapsed,
  toggleCollapsed,
  writeViewParams,
  type AreaFilter,
  type ViewMode,
} from '../lib/testGroups';

// The dialog renders a recharts preview; load it (and recharts) on demand.
const RunStartDialog = lazy(() => import('../components/RunStartDialog').then((m) => ({ default: m.RunStartDialog })));
const ScheduleDialog = lazy(() => import('../components/ScheduleDialog').then((m) => ({ default: m.ScheduleDialog })));

const AREA_KEY = 'goload.tests.area';
const VIEW_KEY = 'goload.tests.view';
const COLLAPSED_KEY = 'goload.tests.collapsed';

function readPref(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writePref(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage unavailable: the choice lasts for this page only */
  }
}

export function TestsPage() {
  const { t } = useTranslation(['tests', 'common']);
  const nav = useNavigate();
  const catalog = useMemo(() => pageCatalog([pinnedCard('tests-table', t('list.cardTitle'), t('list.cardDesc'))]), [t]);
  const tests = useAsync(() => api.listTests(), [], 10000);
  const [runFor, setRunFor] = useState<Test | null>(null);
  const [schedFor, setSchedFor] = useState<Test | null>(null);
  const [deleting, setDeleting] = useState<Test | null>(null);
  const [delBusy, setDelBusy] = useState(false);
  const [delErr, setDelErr] = useState<unknown>(null);
  const now = useNow(15000);

  // Search text and area filter live in the URL (?q=&area=) so a view can be shared.
  // The URL wins over the saved area on load.
  const [params, setParams] = useSearchParams();
  const [start] = useState(() => initialView(params, parseAreaFilter(readPref(AREA_KEY))));
  const [q, setQ] = useState(start.q);
  const [area, setArea] = useState<AreaFilter>(start.area);
  const [mode, setMode] = useState<ViewMode>(() => parseViewMode(readPref(VIEW_KEY)));
  const [collapsed, setCollapsed] = useState(() => parseCollapsed(readPref(COLLAPSED_KEY)));
  const searchRef = useRef<HTMLInputElement>(null);
  const dialogOpen = runFor !== null || schedFor !== null || deleting !== null;

  useEffect(() => {
    const next = writeViewParams(params, q, area);
    if (next.toString() !== params.toString()) setParams(next, { replace: true });
  }, [q, area, params, setParams]);

  // "/" focuses the search box, unless the user is typing somewhere or a dialog is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented || dialogOpen) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')) return;
      const box = searchRef.current;
      if (!box) return;
      e.preventDefault();
      box.focus();
      box.select();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dialogOpen]);

  const changeArea = (a: AreaFilter) => {
    setArea(a);
    writePref(AREA_KEY, a);
  };
  const changeMode = (m: ViewMode) => {
    setMode(m);
    writePref(VIEW_KEY, m);
  };
  const toggleSection = (key: string) => {
    const next = toggleCollapsed(collapsed, key);
    setCollapsed(next);
    writePref(COLLAPSED_KEY, serializeCollapsed(next));
  };

  // One entry per test; the YAML is parsed once per data load, not on every render.
  const entries = useMemo(
    () =>
      (tests.data ?? []).map((test) => {
        const sum = summarizeYaml(test.yaml);
        return { test, sum, name: test.name, host: sum?.baseUrl || undefined };
      }),
    [tests.data],
  );
  type Entry = (typeof entries)[number];
  const searching = queryTokens(q).length > 0;
  const shown = useMemo(() => filterTests(entries, q, area), [entries, q, area]);
  const groups = useMemo(() => groupTests(shown), [shown]);
  const counts = useMemo(() => areaCounts(entries, q), [entries, q]);

  const doDelete = async () => {
    if (!deleting) return;
    setDelBusy(true);
    setDelErr(null);
    try {
      await api.deleteTest(deleting.id);
      setDeleting(null);
      tests.reload();
    } catch (e) {
      setDelErr(e);
    } finally {
      setDelBusy(false);
    }
  };

  const list = entries;

  // A table row; label is the name shown (the full name, or what is left under its section).
  const renderRow = ({ test, sum }: Entry, label: string) => {
    const lr = test.last_run;
    const s = lr?.summary;
    return (
      <tr key={test.id}>
        <td className="name-cell">
          <Link to={`/tests/${test.id}`} title={test.name}>
            {label}
          </Link>
          <div className="sub">
            {sum ? t('list.steps', { count: sum.steps }) : t('list.invalidYaml')}
            {test.files && test.files.length > 0 ? ` · ${t('list.dataFiles', { count: test.files.length })}` : ''}
          </div>
        </td>
        <td className="text-2">
          {sum ? (
            <>
              <span className="tag">{sum.model}</span>{' '}
              <span className="num">
                {sum.peak} {unitFor(sum.model)} · {fmtSeconds(sum.total)}
              </span>
            </>
          ) : (
            '—'
          )}
        </td>
        <td>
          {lr ? (
            <Link to={`/runs/${lr.id}`} style={{ textDecoration: 'none' }}>
              <StatusBadge status={lr.status} />
            </Link>
          ) : (
            <StatusBadge status={undefined} />
          )}
        </td>
        <td className="num">{fmtMs(s?.p95_ms)}</td>
        <td className={`num ${s && s.error_rate > 0.01 ? 'bad' : ''}`}>{fmtPct(s?.error_rate)}</td>
        <td className="num">{s ? s.rps.toFixed(1) : '—'}</td>
        <td className="muted">{lr ? timeAgo(lr.started_at, now) : '—'}</td>
        <td className="actions">
          <button className="btn sm" onClick={() => setRunFor(test)} title={t('list.runTitle')}>
            <Icon name="play" size={11} /> {t('common:actions.run')}
          </button>
          <button className="btn sm ghost" onClick={() => setSchedFor(test)} title={t('list.scheduleTitle')}>
            <Icon name="calendar" size={13} /> {t('list.schedule')}
          </button>
          <button className="btn sm ghost" onClick={() => nav(`/tests/${test.id}`)} title={t('common:actions.edit')}>
            <Icon name="edit" size={14} /> {t('common:actions.edit')}
          </button>
          <button
            className="btn sm ghost icon danger"
            onClick={() => {
              setDelErr(null);
              setDeleting(test);
            }}
            title={t('common:actions.delete')}
            aria-label={t('list.deleteAria', { name: test.name })}
          >
            <Icon name="trash" size={14} />
          </button>
        </td>
      </tr>
    );
  };

  // Header row of an area or package section. While searching every section with a match is open and fixed.
  const sectionRow = (key: string, name: string, count: number, open: boolean, kind: 'area' | 'pkg') => (
    <tr key={key} className={`grp-row grp-${kind}`}>
      <td colSpan={8}>
        <button
          type="button"
          className="grp-toggle"
          aria-expanded={open}
          aria-disabled={searching}
          title={t('list.sectionToggle', { name })}
          onClick={() => {
            if (!searching) toggleSection(key);
          }}
        >
          <span className={`grp-chevron ${open ? '' : 'collapsed'}`}>
            <Icon name="chevron" size={14} />
          </span>
          <span className="grp-name">{name}</span>
          <span className="grp-count">{count}</span>
        </button>
      </td>
    </tr>
  );

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('list.title')}</h1>
          <div className="page-sub">{t('list.subtitle')}</div>
        </div>
        <span className="spacer" />
        <button className="btn primary" onClick={() => nav('/tests/new')}>
          <Icon name="plus" size={14} /> {t('list.newTest')}
        </button>
      </div>

      {tests.error && !tests.data ? <ErrorAlert error={tests.error} title={t('list.loadFailed')} /> : null}

      <CardPage
        pageId="tests"
        catalog={catalog}
        own={{
          'tests-table': () => (
            <div className="card">
              {tests.loading && !tests.data ? (
                <Loading />
              ) : list.length === 0 ? (
                <EmptyState title={t('list.emptyTitle')}>
                  {t('list.emptyBody')}{' '}
                  <button className="linklike" onClick={() => nav('/tests/new')}>
                    {t('list.newTest')}
                  </button>
                </EmptyState>
              ) : (
                <>
                  <div className="tests-toolbar">
                    <div className="search-input tests-search">
                      <Icon name="search" size={14} />
                      <input
                        ref={searchRef}
                        className="input"
                        type="text"
                        autoComplete="off"
                        spellCheck={false}
                        placeholder={t('list.searchPlaceholder')}
                        aria-label={t('list.searchAria')}
                        title={t('list.searchTitle')}
                        value={q}
                        onChange={(e) => setQ(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key !== 'Escape') return;
                          if (q !== '') setQ('');
                          else e.currentTarget.blur();
                        }}
                      />
                      {q !== '' && (
                        <button type="button" className="tests-search-clear" onClick={() => { setQ(''); searchRef.current?.focus(); }} title={t('list.searchClear')} aria-label={t('list.searchClear')}>
                          <Icon name="x" size={12} />
                        </button>
                      )}
                    </div>
                    <div className="chips tests-areas" role="group" aria-label={t('list.areaAria')}>
                      {AREA_FILTERS.map((f) => (
                        <button key={f} type="button" className={`chip ${area === f ? 'on' : ''}`} aria-pressed={area === f} onClick={() => changeArea(f)}>
                          {f === 'all' ? t('list.areaAll') : f === 'other' ? t('list.areaOther') : f} <span className="tests-chip-n">{counts[f]}</span>
                        </button>
                      ))}
                    </div>
                    <span className="spacer" />
                    <span className="muted tests-count" aria-live="polite">
                      {t('list.count', { shown: shown.length, count: list.length })}
                    </span>
                    <div className="segmented sm" role="group" aria-label={t('list.viewAria')}>
                      <button type="button" className={mode === 'grouped' ? 'on' : ''} aria-pressed={mode === 'grouped'} onClick={() => changeMode('grouped')}>
                        {t('list.viewGrouped')}
                      </button>
                      <button type="button" className={mode === 'flat' ? 'on' : ''} aria-pressed={mode === 'flat'} onClick={() => changeMode('flat')}>
                        {t('list.viewFlat')}
                      </button>
                    </div>
                  </div>
                  {shown.length === 0 ? (
                    <EmptyState title={t('list.noMatchTitle')}>
                      {t('list.noMatchBody')}{' '}
                      <button
                        className="linklike"
                        onClick={() => {
                          setQ('');
                          changeArea('all');
                        }}
                      >
                        {t('list.clearFilters')}
                      </button>
                    </EmptyState>
                  ) : (
                    <div className="table-wrap">
                      <table className="t">
                        <thead>
                          <tr>
                            <th>{t('list.colName')}</th>
                            <th>{t('list.colProfile')}</th>
                            <th>{t('list.colLastRun')}</th>
                            <th className="num">p95</th>
                            <th className="num">{t('list.colErrorRate')}</th>
                            <th className="num">RPS</th>
                            <th>{t('list.colWhen')}</th>
                            <th />
                          </tr>
                        </thead>
                        <tbody>
                          {mode === 'flat'
                            ? shown.map((e) => renderRow(e, e.name))
                            : groups.map((g) => {
                                const areaName = g.area === '' ? t('list.sectionOther') : g.area;
                                const areaOpen = searching || !collapsed.has(g.key);
                                return (
                                  <Fragment key={g.key}>
                                    {sectionRow(g.key, areaName, g.count, areaOpen, 'area')}
                                    {areaOpen &&
                                      g.packages.map((pg) => {
                                        const pkgOpen = searching || !collapsed.has(pg.key);
                                        return (
                                          <Fragment key={pg.key}>
                                            {pg.pkg !== '' && sectionRow(pg.key, pg.pkg, pg.rows.length, pkgOpen, 'pkg')}
                                            {pkgOpen && pg.rows.map((r) => renderRow(r.item, r.rest))}
                                          </Fragment>
                                        );
                                      })}
                                  </Fragment>
                                );
                              })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
            </div>
          ),
        }}
      />

      {runFor && (
        <Suspense fallback={null}>
          <RunStartDialog test={runFor} onClose={() => setRunFor(null)} />
        </Suspense>
      )}
      {schedFor && (
        <Suspense fallback={null}>
          <ScheduleDialog
            test={schedFor}
            onClose={() => setSchedFor(null)}
            onSaved={(sc) => {
              setSchedFor(null);
              nav(`/schedules?focus=${sc.id}`);
            }}
          />
        </Suspense>
      )}
      {deleting && (
        <ConfirmDialog
          title={t('list.deleteTitle')}
          message={<Trans t={t} i18nKey="list.deleteBody" values={{ name: deleting.name }} components={{ b: <strong /> }} />}
          busy={delBusy}
          error={delErr}
          onConfirm={doDelete}
          onCancel={() => setDeleting(null)}
        />
      )}
    </>
  );
}
