// Dashboard popup: pick a saved test, then start it with the regular run dialog
// without leaving the dashboard.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type { Run, Test } from '../../api/types';
import { timeAgo } from '../../lib/format';
import { RunStartDialog } from '../RunStartDialog';
import { Modal } from '../ui';
import { RunStatusBadge } from './DashCommon';

export function StartTestDialog({
  tests,
  onClose,
  onStarted,
}: {
  tests: Test[];
  onClose: () => void;
  onStarted: (run: Run) => void;
}) {
  const { t } = useTranslation(['dashboard', 'common']);
  const [picked, setPicked] = useState<Test | null>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);

  const sorted = useMemo(() => [...tests].sort((a, b) => a.name.localeCompare(b.name)), [tests]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? sorted.filter((x) => x.name.toLowerCase().includes(q)) : sorted;
  }, [sorted, query]);
  const cur = shown.length === 0 ? -1 : Math.min(active, shown.length - 1);

  // Keep the highlighted row visible while moving with the keyboard.
  useEffect(() => {
    listRef.current?.children[cur]?.scrollIntoView?.({ block: 'nearest' });
  }, [cur]);

  if (picked) {
    return <RunStartDialog test={picked} onClose={onClose} onBack={() => setPicked(null)} onStarted={onStarted} />;
  }

  const onKey = (e: KeyboardEvent) => {
    if (shown.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((cur + 1) % shown.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((cur - 1 + shown.length) % shown.length);
    } else if (e.key === 'Enter' && cur >= 0) {
      e.preventDefault();
      setPicked(shown[cur]);
    }
  };

  const now = Date.now();
  return (
    <Modal
      title={t('startDialog.title')}
      onClose={onClose}
      width={480}
      footer={
        <button className="btn" onClick={onClose}>
          {t('common:actions.cancel')}
        </button>
      }
    >
      {sorted.length === 0 ? (
        <div className="start-test-empty">
          <strong>{t('startDialog.noTests')}</strong>
          <Link className="btn primary sm" to="/tests/new" onClick={onClose}>
            {t('startDialog.create')}
          </Link>
        </div>
      ) : (
        <div className="stack" style={{ gap: 10 }}>
          <input
            className="input"
            type="search"
            placeholder={t('startDialog.searchPlaceholder')}
            aria-label={t('startDialog.search')}
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKey}
          />
          {shown.length === 0 ? (
            <div className="start-test-empty">{t('startDialog.noMatch', { query: query.trim() })}</div>
          ) : (
            <ul className="start-test-list" ref={listRef}>
              {shown.map((test, i) => (
                <li key={test.id}>
                  <button
                    type="button"
                    className={`start-test-row ${i === cur ? 'active' : ''}`}
                    aria-current={i === cur ? 'true' : undefined}
                    onMouseMove={() => i !== cur && setActive(i)}
                    onClick={() => setPicked(test)}
                  >
                    <span className="start-test-name">{test.name}</span>
                    {test.last_run ? (
                      <>
                        <RunStatusBadge status={test.last_run.status} />
                        <span className="start-test-when">
                          {t('startDialog.lastRun', { ago: timeAgo(test.last_run.finished_at ?? test.last_run.started_at, now) })}
                        </span>
                      </>
                    ) : (
                      <span className="start-test-when">{t('common:status.neverRun')}</span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Modal>
  );
}
