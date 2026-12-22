import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api/client';
import type { UpdateProfileRequest, User } from '../api/types';
import { EmptyState, ErrorAlert, Icon, Loading, PageHeader } from '../components/ui';
import {
  MAX_ANSWER,
  MAX_NAME,
  MAX_PASSWORD,
  MAX_QUESTION,
  ROLE_INFO,
  answerError,
  nameError,
  passwordError,
  questionError,
} from '../lib/accounts';
import { useMe } from '../lib/me';
import { TokensPage } from './TokensPage';

/** The signed-in user's own account: name, password and security question. */
export function AccountPage() {
  const { t } = useTranslation('settings');
  const { me, loading } = useMe();
  if (loading) return <Loading />;
  if (!me || me.kind !== 'user' || !me.user) {
    return (
      <>
        <PageHeader title={t('account.title')} />
        <div className="card">
          <EmptyState title={t('account.noAccountTitle')}>{t('account.noAccount')}</EmptyState>
        </div>
      </>
    );
  }
  return (
    <>
      <AccountForm initial={me.user} />
      <h2 style={{ marginTop: 32 }}>{t('account.tokensHeading')}</h2>
      <TokensPage embedded />
    </>
  );
}

function AccountForm({ initial }: { initial: User }) {
  const { t } = useTranslation(['settings', 'common', 'auth']);
  const [user, setUser] = useState(initial);
  const [name, setName] = useState(initial.full_name);
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [q, setQ] = useState('');
  const [a, setA] = useState('');
  const [current, setCurrent] = useState('');
  const [fe, setFe] = useState<Record<string, string | null>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaved(false);
    const changeName = name.trim() !== user.full_name;
    const changePw = pw !== '';
    const changeQ = q.trim() !== '' || a.trim() !== '';
    const errs: Record<string, string | null> = {
      name: changeName ? nameError(name) : null,
      pw: changePw ? passwordError(pw) : null,
      pw2: changePw && pw !== pw2 ? t('auth:validation.passwordsMismatch') : null,
      q: changeQ ? questionError(q) : null,
      a: changeQ ? answerError(a) : null,
      current: current ? null : t('settings:account.currentRequired'),
    };
    if (!changeName && !changePw && !changeQ) errs.form = t('settings:account.nothingToChange');
    setFe(errs);
    if (Object.values(errs).some(Boolean)) return;

    const req: UpdateProfileRequest = { current_password: current };
    if (changeName) req.full_name = name.trim();
    if (changePw) req.new_password = pw;
    if (changeQ) {
      req.security_question = q.trim();
      req.security_answer = a;
    }
    setBusy(true);
    setError(null);
    try {
      const u = await api.updateProfile(req);
      setUser(u);
      setName(u.full_name);
      setPw('');
      setPw2('');
      setQ('');
      setA('');
      setCurrent('');
      setSaved(true);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('settings:account.title')}</h1>
          <div className="page-sub">
            {user.email} · {ROLE_INFO[user.role].label}
          </div>
        </div>
      </div>
      <form className="card" style={{ padding: 20, maxWidth: 560 }} onSubmit={submit} noValidate>
        <div className="stack" style={{ gap: 16 }}>
          <div className="field">
            <label htmlFor="acc-name">{t('auth:fields.fullName')}</label>
            <input id="acc-name" className="input" maxLength={MAX_NAME} value={name} onChange={(e) => setName(e.target.value)} />
            {fe.name && <div className="field-err">{fe.name}</div>}
          </div>

          <div className="field">
            <label htmlFor="acc-pw">{t('auth:fields.newPassword')}</label>
            <input
              id="acc-pw"
              className="input"
              type="password"
              autoComplete="new-password"
              maxLength={MAX_PASSWORD}
              placeholder={t('settings:account.newPasswordPlaceholder')}
              value={pw}
              onChange={(e) => setPw(e.target.value)}
            />
            {fe.pw && <div className="field-err">{fe.pw}</div>}
          </div>
          {pw && (
            <div className="field">
              <label htmlFor="acc-pw2">{t('auth:fields.confirmNewPassword')}</label>
              <input
                id="acc-pw2"
                className="input"
                type="password"
                autoComplete="new-password"
                maxLength={MAX_PASSWORD}
                value={pw2}
                onChange={(e) => setPw2(e.target.value)}
              />
              {fe.pw2 && <div className="field-err">{fe.pw2}</div>}
            </div>
          )}

          <div className="field">
            <div className="label">{t('auth:fields.securityQuestion')}</div>
            <div className="text-2 small-text">
              {t('settings:account.currentQuestion')}{' '}
              {user.security_question ? <b>{user.security_question}</b> : <i>{t('settings:account.questionNotSet')}</i>}
            </div>
            <input
              id="acc-q"
              className="input"
              maxLength={MAX_QUESTION}
              placeholder={t('settings:account.newQuestionPlaceholder')}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              aria-label={t('settings:account.newQuestionAria')}
            />
            {fe.q && <div className="field-err">{fe.q}</div>}
            <input
              id="acc-a"
              className="input"
              autoComplete="off"
              maxLength={MAX_ANSWER}
              placeholder={t('settings:account.answerPlaceholder')}
              value={a}
              onChange={(e) => setA(e.target.value)}
              aria-label={t('settings:account.answerAria')}
            />
            {fe.a && <div className="field-err">{fe.a}</div>}
          </div>

          <div className="field">
            <label htmlFor="acc-current">{t('settings:account.currentPassword')}</label>
            <input
              id="acc-current"
              className="input"
              type="password"
              autoComplete="current-password"
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
            />
            {fe.current && <div className="field-err">{fe.current}</div>}
          </div>

          {fe.form && <div className="alert warn">{fe.form}</div>}
          {saved && (
            <div className="alert info" role="status">
              {t('settings:account.saved')}
            </div>
          )}
          <ErrorAlert error={error} title={t('settings:account.saveFailed')} />
          <div className="row">
            <button className="btn primary" type="submit" disabled={busy}>
              <Icon name="check" size={13} /> {busy ? t('common:actions.saving') : t('common:actions.saveChanges')}
            </button>
          </div>
        </div>
      </form>
    </>
  );
}
