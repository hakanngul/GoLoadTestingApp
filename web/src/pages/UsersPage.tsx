import { useState, type ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { api } from '../api/client';
import type { User, UserRole } from '../api/types';
import { ConfirmDialog, EmptyState, ErrorAlert, FieldErr, Icon, Loading, Modal, NotAllowed } from '../components/ui';
import {
  MAX_ANSWER,
  MAX_NAME,
  MAX_PASSWORD,
  MAX_QUESTION,
  ROLE_INFO,
  answerError,
  emailError,
  nameError,
  passwordError,
  questionError,
} from '../lib/accounts';
import { fmtDateTime, timeAgo } from '../lib/format';
import { useAsync } from '../lib/hooks';
import { useMe } from '../lib/me';
import { scopeAllows } from '../lib/tokens';

type Dialog =
  | { kind: 'create' }
  | { kind: 'edit'; user: User }
  | { kind: 'password'; user: User }
  | { kind: 'security'; user: User }
  | { kind: 'delete'; user: User };

/** User management: superadmins (and admin tokens) see and edit every account. */
/** `embedded` renders it as a Settings tab: no page title. */
export function UsersPage({ embedded = false }: { embedded?: boolean } = {}) {
  const { t } = useTranslation('settings');
  const { me, loading } = useMe();
  if (loading) return <Loading />;
  if (me && (!scopeAllows(me.scope, 'admin') || me.kind === 'none')) {
    return (
      <NotAllowed title={t('users.title')} embedded={embedded}>
        {me.kind === 'none' ? t('users.authDisabled') : t('users.superadminsOnly')}
      </NotAllowed>
    );
  }
  return <UsersList myId={me?.user?.id} embedded={embedded} />;
}

function RoleBadge({ role }: { role: UserRole }) {
  return (
    <span className={`badge plain ${role === 'superadmin' ? 'bad' : 'info'}`} title={ROLE_INFO[role].description}>
      {ROLE_INFO[role].label}
    </span>
  );
}

function UsersList({ myId, embedded }: { myId?: string; embedded: boolean }) {
  const { t } = useTranslation(['settings', 'common']);
  const users = useAsync(() => api.listUsers(), []);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const close = () => setDialog(null);
  const done = () => {
    setDialog(null);
    users.reload();
  };
  const list = users.data ?? [];

  return (
    <>
      <div className="page-head">
        <div>
          {embedded ? null : <h1>{t('users.title')}</h1>}
          <div className="page-sub">{t('users.sub')}</div>
        </div>
        <span className="spacer" />
        <button className="btn primary" onClick={() => setDialog({ kind: 'create' })}>
          <Icon name="plus" size={14} /> {t('users.add')}
        </button>
      </div>
      {users.error && !users.data ? <ErrorAlert error={users.error} title={t('users.loadFailed')} /> : null}
      <div className="card">
        {users.loading && !users.data ? (
          <Loading />
        ) : list.length === 0 ? (
          <EmptyState title={t('users.emptyTitle')}>{t('users.empty')}</EmptyState>
        ) : (
          <div className="table-wrap">
            <table className="t">
              <thead>
                <tr>
                  <th>{t('users.colName')}</th>
                  <th>{t('users.colEmail')}</th>
                  <th>{t('users.colRole')}</th>
                  <th>{t('users.colQuestion')}</th>
                  <th>{t('users.colCreated')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.map((u) => (
                  <tr key={u.id}>
                    <td className="name-cell">
                      {u.full_name}
                      {u.id === myId && <span className="text-2"> ({t('common:misc.you')})</span>}
                    </td>
                    <td>{u.email}</td>
                    <td>
                      <RoleBadge role={u.role} />
                    </td>
                    <td className="text-2">{u.security_question || <i>{t('users.notSet')}</i>}</td>
                    <td className="text-2" title={fmtDateTime(u.created_at)}>
                      {timeAgo(u.created_at)}
                    </td>
                    <td className="actions">
                      <button
                        className="btn sm ghost"
                        onClick={() => setDialog({ kind: 'edit', user: u })}
                        aria-label={t('users.editAria', { email: u.email })}
                      >
                        <Icon name="edit" size={14} /> {t('common:actions.edit')}
                      </button>
                      <button
                        className="btn sm ghost"
                        onClick={() => setDialog({ kind: 'password', user: u })}
                        aria-label={t('users.passwordAria', { email: u.email })}
                      >
                        <Icon name="key" size={14} /> {t('users.password')}
                      </button>
                      <button
                        className="btn sm ghost"
                        onClick={() => setDialog({ kind: 'security', user: u })}
                        aria-label={t('users.questionAria', { email: u.email })}
                      >
                        {t('users.question')}
                      </button>
                      <button
                        className="btn sm ghost danger"
                        onClick={() => setDialog({ kind: 'delete', user: u })}
                        aria-label={t('users.deleteAria', { email: u.email })}
                      >
                        <Icon name="trash" size={14} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <p className="hint" style={{ marginTop: 10 }}>
        {t('users.footnote')}
      </p>

      {dialog?.kind === 'create' && <CreateUserDialog onClose={close} onDone={done} />}
      {dialog?.kind === 'edit' && <EditUserDialog user={dialog.user} onClose={close} onDone={done} />}
      {dialog?.kind === 'password' && <PasswordDialog user={dialog.user} onClose={close} onDone={done} />}
      {dialog?.kind === 'security' && <SecurityDialog user={dialog.user} onClose={close} onDone={done} />}
      {dialog?.kind === 'delete' && <DeleteUserDialog user={dialog.user} onClose={close} onDone={done} />}
    </>
  );
}

interface DialogProps {
  user: User;
  onClose: () => void;
  onDone: () => void;
}

/** Shared modal shell with a save button. */
function FormModal({
  title,
  onClose,
  onSave,
  busy,
  error,
  children,
}: {
  title: string;
  onClose: () => void;
  onSave: () => void;
  busy: boolean;
  error: unknown;
  children: ReactNode;
}) {
  const { t } = useTranslation('common');
  return (
    <Modal
      title={title}
      onClose={onClose}
      width={480}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('actions.cancel')}
          </button>
          <button className="btn primary" onClick={onSave} disabled={busy}>
            <Icon name="check" size={13} /> {busy ? t('actions.saving') : t('actions.save')}
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 14 }}>
        {children}
        <ErrorAlert error={error} />
      </div>
    </Modal>
  );
}

function useSave(onDone: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onDone();
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  };
  return { busy, error, run };
}

function RoleField({ id, role, setRole }: { id: string; role: UserRole; setRole: (r: UserRole) => void }) {
  const { t } = useTranslation('settings');
  return (
    <div className="field">
      <div className="label" id={`${id}-l`}>
        {t('users.role')}
      </div>
      <div className="stack" style={{ gap: 8 }} role="radiogroup" aria-labelledby={`${id}-l`}>
        {(['member', 'superadmin'] as UserRole[]).map((r) => (
          <label key={r} htmlFor={`${id}-${r}`} className={`scope-card ${role === r ? 'on' : ''}`}>
            <input id={`${id}-${r}`} type="radio" name={id} checked={role === r} onChange={() => setRole(r)} /> {ROLE_INFO[r].label}
            <span className="small-text text-2" style={{ display: 'block' }}>
              {ROLE_INFO[r].description}
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}

function CreateUserDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation(['settings', 'common', 'auth']);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<UserRole>('member');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [fe, setFe] = useState<Record<string, string | null>>({});
  const { busy, error, run } = useSave(onDone);
  // Editing a field clears its error until the next save.
  const change = (set: (v: string) => void, key: string, v: string) => {
    set(v);
    setFe((f) => (f[key] ? { ...f, [key]: null } : f));
  };

  const save = () => {
    const pe = passwordError(pw);
    const errs = {
      name: nameError(name),
      email: emailError(email),
      pw: pe,
      pw2: !pe && pw !== pw2 ? t('auth:validation.passwordsMismatch') : null,
    };
    setFe(errs);
    if (Object.values(errs).some(Boolean)) return;
    void run(() => api.createUser({ full_name: name.trim(), email: email.trim(), password: pw, role }));
  };

  return (
    <FormModal title={t('users.add')} onClose={onClose} onSave={save} busy={busy} error={error}>
      <div className="field">
        <label htmlFor="c-name">{t('auth:fields.fullName')}</label>
        <input
          id="c-name"
          className="input"
          autoFocus
          maxLength={MAX_NAME}
          value={name}
          onChange={(e) => change(setName, 'name', e.target.value)}
        />
        <FieldErr msg={fe.name} />
      </div>
      <div className="field">
        <label htmlFor="c-email">{t('auth:fields.email')}</label>
        <input
          id="c-email"
          className="input"
          type="email"
          autoComplete="off"
          value={email}
          onChange={(e) => change(setEmail, 'email', e.target.value)}
        />
        <FieldErr msg={fe.email} />
      </div>
      <div className="field">
        <label htmlFor="c-pw">{t('users.initialPassword')}</label>
        <input
          id="c-pw"
          className="input"
          type="password"
          autoComplete="new-password"
          maxLength={MAX_PASSWORD}
          value={pw}
          onChange={(e) => change(setPw, 'pw', e.target.value)}
        />
        <FieldErr msg={fe.pw} />
      </div>
      <div className="field">
        <label htmlFor="c-pw2">{t('users.confirm')}</label>
        <input
          id="c-pw2"
          className="input"
          type="password"
          autoComplete="new-password"
          maxLength={MAX_PASSWORD}
          value={pw2}
          onChange={(e) => change(setPw2, 'pw2', e.target.value)}
        />
        <FieldErr msg={fe.pw2} />
      </div>
      <RoleField id="c-role" role={role} setRole={setRole} />
      <div className="hint">{t('users.createHint')}</div>
    </FormModal>
  );
}

function EditUserDialog({ user, onClose, onDone }: DialogProps) {
  const { t } = useTranslation(['settings', 'auth']);
  const [name, setName] = useState(user.full_name);
  const [email, setEmail] = useState(user.email);
  const [role, setRole] = useState<UserRole>(user.role);
  const [fe, setFe] = useState<Record<string, string | null>>({});
  const { busy, error, run } = useSave(onDone);

  const save = () => {
    const errs = { name: nameError(name), email: emailError(email) };
    setFe(errs);
    if (errs.name || errs.email) return;
    void run(() => api.updateUser(user.id, { full_name: name.trim(), email: email.trim(), role }));
  };

  return (
    <FormModal title={t('users.editTitle', { email: user.email })} onClose={onClose} onSave={save} busy={busy} error={error}>
      <div className="field">
        <label htmlFor="u-name">{t('auth:fields.fullName')}</label>
        <input id="u-name" className="input" maxLength={MAX_NAME} value={name} onChange={(e) => setName(e.target.value)} />
        <FieldErr msg={fe.name} />
      </div>
      <div className="field">
        <label htmlFor="u-email">{t('auth:fields.email')}</label>
        <input id="u-email" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        <FieldErr msg={fe.email} />
      </div>
      <RoleField id="u-role" role={role} setRole={setRole} />
    </FormModal>
  );
}

function PasswordDialog({ user, onClose, onDone }: DialogProps) {
  const { t } = useTranslation(['settings', 'common', 'auth']);
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [fe, setFe] = useState<Record<string, string | null>>({});
  const { busy, error, run } = useSave(onDone);

  const save = () => {
    const pe = passwordError(pw);
    const errs = { pw: pe, pw2: !pe && pw !== pw2 ? t('auth:validation.passwordsMismatch') : null };
    setFe(errs);
    if (errs.pw || errs.pw2) return;
    void run(() => api.setUserPassword(user.id, pw));
  };

  return (
    <FormModal title={t('users.passwordTitle', { email: user.email })} onClose={onClose} onSave={save} busy={busy} error={error}>
      <div className="field">
        <label htmlFor="u-pw">{t('users.newPassword')}</label>
        <input
          id="u-pw"
          className="input"
          type="password"
          autoComplete="new-password"
          maxLength={MAX_PASSWORD}
          value={pw}
          onChange={(e) => setPw(e.target.value)}
        />
        <FieldErr msg={fe.pw} />
      </div>
      <div className="field">
        <label htmlFor="u-pw2">{t('users.confirm')}</label>
        <input
          id="u-pw2"
          className="input"
          type="password"
          autoComplete="new-password"
          maxLength={MAX_PASSWORD}
          value={pw2}
          onChange={(e) => setPw2(e.target.value)}
        />
        <FieldErr msg={fe.pw2} />
      </div>
      <div className="hint">{t('users.passwordHint')}</div>
    </FormModal>
  );
}

function SecurityDialog({ user, onClose, onDone }: DialogProps) {
  const { t } = useTranslation('settings');
  const [q, setQ] = useState(user.security_question);
  const [a, setA] = useState('');
  const [fe, setFe] = useState<Record<string, string | null>>({});
  const { busy, error, run } = useSave(onDone);

  const save = () => {
    const errs = { q: questionError(q), a: answerError(a) };
    setFe(errs);
    if (errs.q || errs.a) return;
    void run(() => api.setUserSecurity(user.id, q.trim(), a));
  };

  return (
    <FormModal title={t('users.securityTitle', { email: user.email })} onClose={onClose} onSave={save} busy={busy} error={error}>
      <div className="field">
        <label htmlFor="u-q">{t('users.question')}</label>
        <input id="u-q" className="input" maxLength={MAX_QUESTION} value={q} onChange={(e) => setQ(e.target.value)} />
        <FieldErr msg={fe.q} />
      </div>
      <div className="field">
        <label htmlFor="u-a">{t('users.newAnswer')}</label>
        <input id="u-a" className="input" autoComplete="off" maxLength={MAX_ANSWER} value={a} onChange={(e) => setA(e.target.value)} />
        <FieldErr msg={fe.a} />
        <div className="hint">{t('users.answerHint')}</div>
      </div>
    </FormModal>
  );
}

function DeleteUserDialog({ user, onClose, onDone }: DialogProps) {
  const { t } = useTranslation('settings');
  const { busy, error, run } = useSave(onDone);
  return (
    <ConfirmDialog
      title={t('users.deleteTitle')}
      message={
        <Trans t={t} i18nKey="users.deleteMessage" values={{ name: user.full_name, email: user.email }} components={{ strong: <strong /> }} />
      }
      busy={busy}
      error={error}
      onConfirm={() => void run(() => api.deleteUser(user.id))}
      onCancel={onClose}
    />
  );
}
