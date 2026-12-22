import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { APIError, api, getToken, setToken } from '../api/client';
import { LangToggle } from '../components/LangToggle';
import { BrandLogo, ErrorAlert, Icon } from '../components/ui';
import {
  MAX_ANSWER,
  MAX_NAME,
  MAX_PASSWORD,
  MAX_QUESTION,
  MIN_PASSWORD,
  emptyRegisterForm,
  passwordError,
  validateRegister,
  type RegisterForm,
} from '../lib/accounts';

type Mode = 'login' | 'register' | 'forgot' | 'token';

/**
 * Full-page sign-in shown when the API answers 401. With user accounts
 * (GET /api/health → accounts) it offers email/password sign-in,
 * registration and password recovery with the security question; an access
 * token (master or API token) can always be used instead.
 */
export function SignInPage({ onSignedIn }: { onSignedIn: () => void }) {
  const { t } = useTranslation(['auth', 'common']);
  const [accounts, setAccounts] = useState<boolean | null>(null);
  const [registration, setRegistration] = useState(false);
  const [mode, setMode] = useState<Mode>('login');
  const [email, setEmail] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  // A stored token that triggered the 401 means it expired or was revoked.
  const [hadToken] = useState(() => getToken() !== null);

  useEffect(() => {
    let live = true;
    api
      .health()
      .then((h) => {
        if (!live) return;
        setAccounts(!!h.accounts);
        setRegistration(!!h.accounts && h.registration !== false);
      })
      .catch(() => live && setAccounts(false));
    return () => {
      live = false;
    };
  }, []);

  const go = (m: Mode, msg: string | null = null) => {
    setNotice(msg);
    setMode(m);
  };
  const signedIn = (token: string) => {
    setToken(token);
    onSignedIn();
  };
  const effective: Mode = !accounts ? 'token' : mode === 'register' && !registration ? 'login' : mode;

  return (
    <div className="signin">
      <div className="signin-card">
        <div className="signin-brand">
          <BrandLogo width={240} />
          <span className="grow" />
          <LangToggle />
        </div>
        {accounts === null ? (
          <div className="text-2">
            <span className="spinner" /> {t('auth:connecting')}
          </div>
        ) : (
          <>
            {hadToken && effective !== 'register' && !notice && (
              <div className="alert warn">{t('common:errors.unauthorized')}</div>
            )}
            {notice && (
              <div className="alert info" role="status">
                {notice}
              </div>
            )}
            {effective === 'login' && (
              <LoginForm email={email} setEmail={setEmail} onSignedIn={signedIn} go={go} registration={registration} />
            )}
            {effective === 'register' && <RegisterView onSignedIn={signedIn} go={go} />}
            {effective === 'forgot' && <ForgotView email={email} setEmail={setEmail} go={go} />}
            {effective === 'token' && <TokenForm onSignedIn={signedIn} go={accounts ? go : undefined} />}
          </>
        )}
      </div>
    </div>
  );
}

type Go = (m: Mode, notice?: string | null) => void;

function Field({
  id,
  label,
  error,
  children,
  hint,
}: {
  id: string;
  label: string;
  error?: string;
  children: ReactNode;
  hint?: ReactNode;
}) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {error && <div className="field-err">{error}</div>}
      {hint && !error && <div className="hint">{hint}</div>}
    </div>
  );
}

function Submit({ busy, label, busyLabel, disabled }: { busy: boolean; label: string; busyLabel: string; disabled?: boolean }) {
  return (
    <button className="btn primary signin-submit" type="submit" disabled={busy || disabled}>
      {busy ? (
        <>
          <span className="spinner on-accent" /> {busyLabel}
        </>
      ) : (
        label
      )}
    </button>
  );
}

function Links({ children }: { children: ReactNode }) {
  return (
    <div className="signin-links small-text">
      {children}
    </div>
  );
}

function LoginForm({
  email,
  setEmail,
  onSignedIn,
  go,
  registration,
}: {
  email: string;
  setEmail: (v: string) => void;
  onSignedIn: (token: string) => void;
  go: Go;
  /** Self sign-up is open: show "Create an account". */
  registration: boolean;
}) {
  const { t } = useTranslation('auth');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.login(email.trim(), password);
      onSignedIn(r.token);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };

  return (
    <form className="stack" style={{ gap: 14 }} onSubmit={submit}>
      <h1>{t('login.title')}</h1>
      <Field id="login-email" label={t('fields.email')}>
        <input
          id="login-email"
          className="input"
          type="email"
          autoComplete="username"
          autoFocus
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </Field>
      <Field id="login-password" label={t('fields.password')}>
        <input
          id="login-password"
          className={`input ${error ? 'invalid' : ''}`}
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </Field>
      <ErrorAlert error={error} />
      <Submit busy={busy} label={t('login.submit')} busyLabel={t('login.busy')} disabled={!email.trim() || !password} />
      <Links>
        <button type="button" className="linklike" onClick={() => go('forgot')}>
          {t('login.forgot')}
        </button>
        <span className="grow" />
        {registration ? (
          <button type="button" className="linklike" onClick={() => go('register')}>
            {t('login.createAccount')}
          </button>
        ) : (
          <span className="text-2">{t('login.noAccount')}</span>
        )}
      </Links>
      <Links>
        <button type="button" className="linklike text-2" onClick={() => go('token')}>
          <Icon name="key" size={12} /> {t('login.withToken')}
        </button>
      </Links>
    </form>
  );
}

function RegisterView({ onSignedIn, go }: { onSignedIn: (token: string) => void; go: Go }) {
  const { t } = useTranslation('auth');
  const [form, setForm] = useState<RegisterForm>(emptyRegisterForm);
  const [fe, setFe] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const set = (patch: Partial<RegisterForm>) => setForm((f) => ({ ...f, ...patch }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const errs = validateRegister(form);
    setFe(errs);
    if (Object.keys(errs).length > 0) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.register({
        full_name: form.fullName.trim(),
        email: form.email.trim(),
        password: form.password,
        security_question: form.question.trim(),
        security_answer: form.answer,
      });
      onSignedIn(r.token);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };

  return (
    <form className="stack" style={{ gap: 12 }} onSubmit={submit} noValidate>
      <h1>{t('register.title')}</h1>
      <Field id="reg-name" label={t('fields.fullName')} error={fe.fullName}>
        <input
          id="reg-name"
          className={`input ${fe.fullName ? 'invalid' : ''}`}
          autoComplete="name"
          autoFocus
          maxLength={MAX_NAME}
          value={form.fullName}
          onChange={(e) => set({ fullName: e.target.value })}
        />
      </Field>
      <Field id="reg-email" label={t('fields.email')} error={fe.email}>
        <input
          id="reg-email"
          className={`input ${fe.email ? 'invalid' : ''}`}
          type="email"
          autoComplete="email"
          value={form.email}
          onChange={(e) => set({ email: e.target.value })}
        />
      </Field>
      <Field id="reg-pw" label={t('fields.password')} error={fe.password} hint={t('register.passwordHint', { min: MIN_PASSWORD })}>
        <input
          id="reg-pw"
          className={`input ${fe.password ? 'invalid' : ''}`}
          type="password"
          autoComplete="new-password"
          maxLength={MAX_PASSWORD}
          value={form.password}
          onChange={(e) => set({ password: e.target.value })}
        />
      </Field>
      <Field id="reg-pw2" label={t('fields.confirmPassword')} error={fe.confirm}>
        <input
          id="reg-pw2"
          className={`input ${fe.confirm ? 'invalid' : ''}`}
          type="password"
          autoComplete="new-password"
          maxLength={MAX_PASSWORD}
          value={form.confirm}
          onChange={(e) => set({ confirm: e.target.value })}
        />
      </Field>
      <Field id="reg-q" label={t('fields.securityQuestion')} error={fe.question} hint={t('register.questionHint')}>
        <input
          id="reg-q"
          className={`input ${fe.question ? 'invalid' : ''}`}
          maxLength={MAX_QUESTION}
          placeholder={t('register.questionPlaceholder')}
          value={form.question}
          onChange={(e) => set({ question: e.target.value })}
        />
      </Field>
      <Field id="reg-a" label={t('fields.answer')} error={fe.answer} hint={t('register.answerHint')}>
        <input
          id="reg-a"
          className={`input ${fe.answer ? 'invalid' : ''}`}
          autoComplete="off"
          maxLength={MAX_ANSWER}
          value={form.answer}
          onChange={(e) => set({ answer: e.target.value })}
        />
      </Field>
      <ErrorAlert error={error} title={t('register.failed')} />
      <Submit busy={busy} label={t('register.submit')} busyLabel={t('register.busy')} />
      <Links>
        {t('register.haveAccount')}{' '}
        <button type="button" className="linklike" onClick={() => go('login')}>
          {t('register.signIn')}
        </button>
      </Links>
    </form>
  );
}

function ForgotView({ email, setEmail, go }: { email: string; setEmail: (v: string) => void; go: Go }) {
  const { t } = useTranslation('auth');
  const [question, setQuestion] = useState<string | null>(null);
  const [answer, setAnswer] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [fe, setFe] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const ask = async (e: FormEvent) => {
    e.preventDefault();
    if (!email.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.forgotQuestion(email.trim());
      setQuestion(r.question);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const reset = async (e: FormEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (!answer.trim()) errs.answer = t('validation.answerEmpty');
    const pe = passwordError(pw);
    if (pe) errs.pw = pe;
    else if (pw !== pw2) errs.pw2 = t('validation.passwordsMismatch');
    setFe(errs);
    if (Object.keys(errs).length > 0) return;
    setBusy(true);
    setError(null);
    try {
      await api.forgotReset(email.trim(), answer, pw);
      go('login', t('forgot.changed'));
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };

  if (question === null) {
    return (
      <form className="stack" style={{ gap: 14 }} onSubmit={ask}>
        <h1>{t('forgot.title')}</h1>
        <p className="text-2">{t('forgot.intro')}</p>
        <Field id="fg-email" label={t('fields.email')}>
          <input
            id="fg-email"
            className="input"
            type="email"
            autoComplete="username"
            autoFocus
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
        {error instanceof APIError && error.status === 404 ? (
          <div className="alert warn" role="alert">
            {t('forgot.noQuestion')}
          </div>
        ) : (
          <ErrorAlert error={error} />
        )}
        <Submit busy={busy} label={t('forgot.continue')} busyLabel={t('forgot.checking')} disabled={!email.trim()} />
        <Links>
          <button type="button" className="linklike" onClick={() => go('login')}>
            {t('forgot.back')}
          </button>
        </Links>
      </form>
    );
  }

  return (
    <form className="stack" style={{ gap: 12 }} onSubmit={reset} noValidate>
      <h1>{t('forgot.resetTitle')}</h1>
      <div className="field">
        <div className="label">{t('fields.securityQuestion')}</div>
        <div className="security-question">{question}</div>
      </div>
      <Field id="fg-answer" label={t('fields.answer')} error={fe.answer}>
        <input
          id="fg-answer"
          className={`input ${fe.answer ? 'invalid' : ''}`}
          autoComplete="off"
          autoFocus
          maxLength={MAX_ANSWER}
          value={answer}
          onChange={(e) => setAnswer(e.target.value)}
        />
      </Field>
      <Field id="fg-pw" label={t('fields.newPassword')} error={fe.pw} hint={t('register.passwordHint', { min: MIN_PASSWORD })}>
        <input
          id="fg-pw"
          className={`input ${fe.pw ? 'invalid' : ''}`}
          type="password"
          autoComplete="new-password"
          maxLength={MAX_PASSWORD}
          value={pw}
          onChange={(e) => setPw(e.target.value)}
        />
      </Field>
      <Field id="fg-pw2" label={t('fields.confirmNewPassword')} error={fe.pw2}>
        <input
          id="fg-pw2"
          className={`input ${fe.pw2 ? 'invalid' : ''}`}
          type="password"
          autoComplete="new-password"
          maxLength={MAX_PASSWORD}
          value={pw2}
          onChange={(e) => setPw2(e.target.value)}
        />
      </Field>
      <ErrorAlert error={error} />
      <Submit busy={busy} label={t('forgot.change')} busyLabel={t('forgot.changing')} />
      <Links>
        <button
          type="button"
          className="linklike"
          onClick={() => {
            setQuestion(null);
            setError(null);
          }}
        >
          {t('forgot.anotherEmail')}
        </button>
        <span className="grow" />
        <button type="button" className="linklike" onClick={() => go('login')}>
          {t('forgot.back')}
        </button>
      </Links>
    </form>
  );
}

/** Sign-in with the master token or an API token (verified with GET /api/tests). */
function TokenForm({ onSignedIn, go }: { onSignedIn: (token: string) => void; go?: Go }) {
  const { t } = useTranslation('auth');
  const [token, setTokenValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const tk = token.trim();
    if (!tk) return;
    setBusy(true);
    setError(null);
    try {
      await api.checkToken(tk);
      onSignedIn(tk);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };

  return (
    <form className="stack" style={{ gap: 14 }} onSubmit={submit}>
      <h1>{t('token.title')}</h1>
      <p className="text-2">{t('token.intro')}</p>
      <Field id="access-token" label={t('token.label')}>
        <input
          id="access-token"
          className={`input mono ${error ? 'invalid' : ''}`}
          type="password"
          autoComplete="current-password"
          autoFocus
          value={token}
          onChange={(e) => setTokenValue(e.target.value)}
          placeholder="••••••••••••••••"
        />
      </Field>
      {error instanceof APIError && error.status === 401 ? (
        <div className="alert bad" role="alert">
          <div className="alert-title">{t('token.invalidTitle')}</div>
          <div style={{ marginTop: 2, lineHeight: 1.5 }}>
            <Trans t={t} i18nKey="token.invalid" components={{ mono: <span className="mono" /> }} />
          </div>
        </div>
      ) : (
        <ErrorAlert error={error} />
      )}
      <Submit busy={busy} label={t('token.submit')} busyLabel={t('token.busy')} disabled={!token.trim()} />
      <div className="hint">{t('token.storage')}</div>
      {go && (
        <Links>
          <button type="button" className="linklike" onClick={() => go('login')}>
            {t('token.withEmail')}
          </button>
        </Links>
      )}
    </form>
  );
}
