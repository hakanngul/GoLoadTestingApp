package store

import (
	"context"
	"database/sql"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
)

// Notification channels, API tokens, users and sessions, settings and the
// audit log for the SQL Server store.

var (
	_ NotificationStore = (*MSSQL)(nil)
	_ TokenStore        = (*MSSQL)(nil)
	_ UserStore         = (*MSSQL)(nil)
	_ SettingsStore     = (*MSSQL)(nil)
	_ AuditStore        = (*MSSQL)(nil)
)

// ---- notification channels -------------------------------------------------

const mssqlNotificationCols = `id, name, kind, url, events, only_failures, enabled, created_at, updated_at`

type mssqlNotificationRow struct {
	c                model.NotificationChannel
	events           string
	created, updated int64
}

func (r *mssqlNotificationRow) dest() []any {
	c := &r.c
	return []any{&c.ID, &c.Name, &c.Kind, &c.URL, &r.events, &c.OnlyFailures, &c.Enabled, &r.created, &r.updated}
}

func (r *mssqlNotificationRow) channel(open func(string) (string, error)) (model.NotificationChannel, error) {
	out := r.c
	url, err := open(out.URL)
	if err != nil {
		return model.NotificationChannel{}, err
	}
	out.URL = url
	events, err := decodeEvents(r.events)
	if err != nil {
		return model.NotificationChannel{}, err
	}
	out.Events = events
	out.CreatedAt = fromMicros(r.created)
	out.UpdatedAt = fromMicros(r.updated)
	return out, nil
}

func (s *MSSQL) getNotification(ctx context.Context, q sqliteQuerier, id string) (model.NotificationChannel, error) {
	var r mssqlNotificationRow
	if err := q.QueryRowContext(ctx, `SELECT `+mssqlNotificationCols+` FROM notification_channels WHERE id = @p1`, id).
		Scan(r.dest()...); err != nil {
		return model.NotificationChannel{}, mssqlErr(err)
	}
	return r.channel(s.openSecret)
}

// ListNotificationChannels returns every channel, oldest created first.
func (s *MSSQL) ListNotificationChannels(ctx context.Context) ([]model.NotificationChannel, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+mssqlNotificationCols+` FROM notification_channels ORDER BY created_at, id`)
	if err != nil {
		return nil, mssqlErr(err)
	}
	defer rows.Close()
	out := []model.NotificationChannel{}
	for rows.Next() {
		var r mssqlNotificationRow
		if err := rows.Scan(r.dest()...); err != nil {
			return nil, mssqlErr(err)
		}
		c, err := r.channel(s.openSecret)
		if err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, mssqlErr(rows.Err())
}

// GetNotificationChannel returns one channel.
func (s *MSSQL) GetNotificationChannel(ctx context.Context, id string) (model.NotificationChannel, error) {
	if !isUUID(id) {
		return model.NotificationChannel{}, ErrNotFound
	}
	return s.getNotification(ctx, s.db, id)
}

// CreateNotificationChannel stores a new channel.
func (s *MSSQL) CreateNotificationChannel(ctx context.Context, c model.NotificationChannel) (model.NotificationChannel, error) {
	events, err := encodeEvents(c.Events)
	if err != nil {
		return model.NotificationChannel{}, err
	}
	sealed, err := s.sealSecret(c.URL)
	if err != nil {
		return model.NotificationChannel{}, err
	}
	id, ts := newID(), toMicros(now())
	var out model.NotificationChannel
	err = msTx(ctx, s.db, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO notification_channels
			(id, name, kind, url, events, only_failures, enabled, created_at, updated_at)
			VALUES (@p1, @p2, @p3, @p4, @p5, @p6, @p7, @p8, @p8)`,
			id, c.Name, c.Kind, sealed, events, c.OnlyFailures, c.Enabled, ts); err != nil {
			return mssqlErr(err)
		}
		out, err = s.getNotification(ctx, tx, id)
		return err
	})
	if err != nil {
		return model.NotificationChannel{}, err
	}
	return out, nil
}

// UpdateNotificationChannel replaces everything but ID and CreatedAt.
func (s *MSSQL) UpdateNotificationChannel(ctx context.Context, c model.NotificationChannel) (model.NotificationChannel, error) {
	if !isUUID(c.ID) {
		return model.NotificationChannel{}, ErrNotFound
	}
	events, err := encodeEvents(c.Events)
	if err != nil {
		return model.NotificationChannel{}, err
	}
	sealed, err := s.sealSecret(c.URL)
	if err != nil {
		return model.NotificationChannel{}, err
	}
	var out model.NotificationChannel
	err = msTx(ctx, s.db, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `UPDATE notification_channels SET name = @p1, kind = @p2, url = @p3, events = @p4,
			only_failures = @p5, enabled = @p6, updated_at = @p7 WHERE id = @p8`,
			c.Name, c.Kind, sealed, events, c.OnlyFailures, c.Enabled, toMicros(now()), c.ID)
		if err != nil {
			return mssqlErr(err)
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return ErrNotFound
		}
		out, err = s.getNotification(ctx, tx, c.ID)
		return err
	})
	if err != nil {
		return model.NotificationChannel{}, err
	}
	return out, nil
}

// DeleteNotificationChannel removes a channel.
func (s *MSSQL) DeleteNotificationChannel(ctx context.Context, id string) error {
	if !isUUID(id) {
		return ErrNotFound
	}
	return s.execOne(ctx, `DELETE FROM notification_channels WHERE id = @p1`, id)
}

// ---- API tokens ------------------------------------------------------------

// mssqlTokenSelect joins the owner (t = api_tokens, u = users) for the
// columns scanMSSQLToken reads.
const mssqlTokenSelect = `SELECT t.id, t.name, t.scope, t.prefix, t.created_at, t.last_used_at, t.expires_at,
	t.owner_id, u.email, u.role
	FROM api_tokens t LEFT JOIN users u ON u.id = t.owner_id`

func scanMSSQLToken(sc interface{ Scan(...any) error }) (model.APIToken, error) {
	var (
		t                  model.APIToken
		scope              string
		created            int64
		lastUsed, expires  sql.NullInt64
		owner, email, role sql.NullString
	)
	if err := sc.Scan(&t.ID, &t.Name, &scope, &t.Prefix, &created, &lastUsed, &expires,
		&owner, &email, &role); err != nil {
		return model.APIToken{}, mssqlErr(err)
	}
	t.Scope = model.TokenScope(scope)
	t.OwnerID, t.OwnerEmail, t.OwnerRole = owner.String, email.String, model.UserRole(role.String)
	t.CreatedAt = fromMicros(created)
	if lastUsed.Valid {
		v := fromMicros(lastUsed.Int64)
		t.LastUsedAt = &v
	}
	if expires.Valid {
		v := fromMicros(expires.Int64)
		t.ExpiresAt = &v
	}
	return t, nil
}

// ListTokens returns every token, newest created first.
func (s *MSSQL) ListTokens(ctx context.Context) ([]model.APIToken, error) {
	rows, err := s.db.QueryContext(ctx, mssqlTokenSelect+` ORDER BY t.created_at DESC, t.id DESC`)
	if err != nil {
		return nil, mssqlErr(err)
	}
	defer rows.Close()
	out := []model.APIToken{}
	for rows.Next() {
		t, err := scanMSSQLToken(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, mssqlErr(rows.Err())
}

// CreateToken stores a new token.
func (s *MSSQL) CreateToken(ctx context.Context, t model.APIToken, hash string) (model.APIToken, error) {
	if t.CreatedAt.IsZero() {
		t.CreatedAt = now()
	}
	id := newID()
	var out model.APIToken
	err := msTx(ctx, s.db, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO api_tokens (id, name, scope, prefix, hash, created_at, expires_at, owner_id)
			VALUES (@p1, @p2, @p3, @p4, @p5, @p6, @p7, @p8)`, id, t.Name, string(t.Scope), t.Prefix, hash,
			toMicros(t.CreatedAt), optMicros(t.ExpiresAt), optString(t.OwnerID)); err != nil {
			return mssqlErr(err)
		}
		var err error
		out, err = scanMSSQLToken(tx.QueryRowContext(ctx, mssqlTokenSelect+` WHERE t.id = @p1`, id))
		return err
	})
	return out, err
}

// TokenByHash returns the token whose secret hashes to hash.
func (s *MSSQL) TokenByHash(ctx context.Context, hash string) (model.APIToken, error) {
	return scanMSSQLToken(s.db.QueryRowContext(ctx, mssqlTokenSelect+` WHERE t.hash = @p1`, hash))
}

// DeleteToken revokes a token.
func (s *MSSQL) DeleteToken(ctx context.Context, id string) error {
	if !isUUID(id) {
		return ErrNotFound
	}
	return s.execOne(ctx, `DELETE FROM api_tokens WHERE id = @p1`, id)
}

// TouchToken sets last_used_at.
func (s *MSSQL) TouchToken(ctx context.Context, id string, at time.Time) error {
	if !isUUID(id) {
		return ErrNotFound
	}
	return s.execOne(ctx, `UPDATE api_tokens SET last_used_at = @p1 WHERE id = @p2`, toMicros(at), id)
}

// ---- users and sessions ------------------------------------------------------

const mssqlUserCols = `id, full_name, email, role, security_question, created_at, updated_at`

func scanMSSQLUser(sc interface{ Scan(...any) error }, extra ...any) (model.User, error) {
	var (
		u                model.User
		role             string
		created, updated int64
	)
	dest := append([]any{&u.ID, &u.FullName, &u.Email, &role, &u.SecurityQuestion, &created, &updated}, extra...)
	if err := sc.Scan(dest...); err != nil {
		return model.User{}, mssqlErr(err)
	}
	u.Role = model.UserRole(role)
	u.CreatedAt = fromMicros(created)
	u.UpdatedAt = fromMicros(updated)
	return u, nil
}

// CountUsers returns the number of accounts.
func (s *MSSQL) CountUsers(ctx context.Context) (int, error) {
	var n int
	err := s.db.QueryRowContext(ctx, `SELECT count(*) FROM users`).Scan(&n)
	return n, mssqlErr(err)
}

// CreateUser stores a new user. Emails are unique ignoring case (column
// collation).
func (s *MSSQL) CreateUser(ctx context.Context, u model.User, sec UserSecrets) (model.User, error) {
	id := newID()
	at := toMicros(now())
	var out model.User
	err := msTx(ctx, s.db, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO users (id, full_name, email, role, password_hash,
			security_question, security_answer_hash, created_at, updated_at)
			VALUES (@p1, @p2, @p3, @p4, @p5, @p6, @p7, @p8, @p8)`, id, u.FullName, u.Email, string(u.Role),
			sec.PasswordHash, u.SecurityQuestion, sec.AnswerHash, at); err != nil {
			return mssqlErr(err)
		}
		var err error
		out, err = scanMSSQLUser(tx.QueryRowContext(ctx, `SELECT `+mssqlUserCols+` FROM users WHERE id = @p1`, id))
		return err
	})
	return out, err
}

// GetUser returns one user.
func (s *MSSQL) GetUser(ctx context.Context, id string) (model.User, error) {
	if !isUUID(id) {
		return model.User{}, ErrNotFound
	}
	return scanMSSQLUser(s.db.QueryRowContext(ctx, `SELECT `+mssqlUserCols+` FROM users WHERE id = @p1`, id))
}

// UserByEmail returns the user with this email (ignoring case) and its
// secrets.
func (s *MSSQL) UserByEmail(ctx context.Context, email string) (model.User, UserSecrets, error) {
	var sec UserSecrets
	u, err := scanMSSQLUser(s.db.QueryRowContext(ctx, `SELECT `+mssqlUserCols+`, password_hash, security_answer_hash
		FROM users WHERE email = @p1`, email), &sec.PasswordHash, &sec.AnswerHash)
	if err != nil {
		return model.User{}, UserSecrets{}, err
	}
	return u, sec, nil
}

// ListUsers returns every user, oldest first.
func (s *MSSQL) ListUsers(ctx context.Context) ([]model.User, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+mssqlUserCols+` FROM users ORDER BY created_at, id`)
	if err != nil {
		return nil, mssqlErr(err)
	}
	defer rows.Close()
	out := []model.User{}
	for rows.Next() {
		u, err := scanMSSQLUser(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, mssqlErr(rows.Err())
}

// mssqlLastSuperadminCheck fails with ErrLastSuperadmin when cur is the
// only superadmin. The range lock keeps two concurrent demotions from both
// passing.
func mssqlLastSuperadminCheck(ctx context.Context, tx *sql.Tx, cur model.User) error {
	if cur.Role != model.RoleSuperadmin {
		return nil
	}
	var n int
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM users WITH (UPDLOCK, HOLDLOCK)
		WHERE role = N'superadmin'`).Scan(&n); err != nil {
		return mssqlErr(err)
	}
	if n <= 1 {
		return ErrLastSuperadmin
	}
	return nil
}

// UpdateUser sets FullName, Email and Role.
func (s *MSSQL) UpdateUser(ctx context.Context, u model.User) (model.User, error) {
	if !isUUID(u.ID) {
		return model.User{}, ErrNotFound
	}
	var out model.User
	err := msTx(ctx, s.db, func(tx *sql.Tx) error {
		cur, err := scanMSSQLUser(tx.QueryRowContext(ctx, `SELECT `+mssqlUserCols+` FROM users WITH (UPDLOCK) WHERE id = @p1`, u.ID))
		if err != nil {
			return err
		}
		if u.Role != model.RoleSuperadmin {
			if err := mssqlLastSuperadminCheck(ctx, tx, cur); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, `UPDATE users SET full_name = @p1, email = @p2, role = @p3, updated_at = @p4
			WHERE id = @p5`, u.FullName, u.Email, string(u.Role), toMicros(now()), u.ID); err != nil {
			return mssqlErr(err)
		}
		out, err = scanMSSQLUser(tx.QueryRowContext(ctx, `SELECT `+mssqlUserCols+` FROM users WHERE id = @p1`, u.ID))
		return err
	})
	return out, err
}

// SetUserPassword replaces the password hash and ends the user's other
// sessions.
func (s *MSSQL) SetUserPassword(ctx context.Context, id, hash, keepSession string) error {
	if !isUUID(id) {
		return ErrNotFound
	}
	return msTx(ctx, s.db, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `UPDATE users SET password_hash = @p1, updated_at = @p2 WHERE id = @p3`,
			hash, toMicros(now()), id)
		if err != nil {
			return mssqlErr(err)
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return ErrNotFound
		}
		_, err = tx.ExecContext(ctx, `DELETE FROM user_sessions WHERE user_id = @p1 AND hash <> @p2`, id, keepSession)
		return mssqlErr(err)
	})
}

// SetUserSecurity replaces the security question and answer hash.
func (s *MSSQL) SetUserSecurity(ctx context.Context, id, question, answerHash string) error {
	if !isUUID(id) {
		return ErrNotFound
	}
	return s.execOne(ctx, `UPDATE users SET security_question = @p1, security_answer_hash = @p2, updated_at = @p3
		WHERE id = @p4`, question, answerHash, toMicros(now()), id)
}

// DeleteUser deletes a user; sessions and API tokens cascade.
func (s *MSSQL) DeleteUser(ctx context.Context, id string) error {
	if !isUUID(id) {
		return ErrNotFound
	}
	return msTx(ctx, s.db, func(tx *sql.Tx) error {
		cur, err := scanMSSQLUser(tx.QueryRowContext(ctx, `SELECT `+mssqlUserCols+` FROM users WITH (UPDLOCK) WHERE id = @p1`, id))
		if err != nil {
			return err
		}
		if err := mssqlLastSuperadminCheck(ctx, tx, cur); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `DELETE FROM users WHERE id = @p1`, id)
		return mssqlErr(err)
	})
}

// CreateSession stores a session and drops expired ones.
func (s *MSSQL) CreateSession(ctx context.Context, userID, hash string, expires time.Time) error {
	if !isUUID(userID) {
		return ErrNotFound
	}
	at := now()
	return msTx(ctx, s.db, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `DELETE FROM user_sessions WHERE expires_at <= @p1`, toMicros(at)); err != nil {
			return mssqlErr(err)
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO user_sessions (hash, user_id, created_at, expires_at)
			VALUES (@p1, @p2, @p3, @p4)`, hash, userID, toMicros(at), toMicros(expires))
		return mssqlErr(err)
	})
}

// SessionUser returns the user of a live session.
func (s *MSSQL) SessionUser(ctx context.Context, hash string, at time.Time) (model.User, error) {
	return scanMSSQLUser(s.db.QueryRowContext(ctx, `SELECT u.id, u.full_name, u.email, u.role, u.security_question,
		u.created_at, u.updated_at
		FROM user_sessions s JOIN users u ON u.id = s.user_id
		WHERE s.hash = @p1 AND s.expires_at > @p2`, hash, toMicros(at)))
}

// DeleteSession deletes one session.
func (s *MSSQL) DeleteSession(ctx context.Context, hash string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM user_sessions WHERE hash = @p1`, hash)
	return mssqlErr(err)
}

// ---- settings and audit log ------------------------------------------------

// ListSettings returns every stored setting ordered by key.
func (s *MSSQL) ListSettings(ctx context.Context) ([]model.Setting, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT [key], value, updated_at, updated_by FROM settings ORDER BY [key]`)
	if err != nil {
		return nil, mssqlErr(err)
	}
	defer rows.Close()
	out := []model.Setting{}
	for rows.Next() {
		var (
			st model.Setting
			at int64
		)
		if err := rows.Scan(&st.Key, &st.Value, &at, &st.UpdatedBy); err != nil {
			return nil, mssqlErr(err)
		}
		st.UpdatedAt = fromMicros(at)
		out = append(out, st)
	}
	return out, mssqlErr(rows.Err())
}

// SetSettings upserts every pair in one transaction.
func (s *MSSQL) SetSettings(ctx context.Context, by string, kv map[string]string) error {
	if len(kv) == 0 {
		return nil
	}
	ts := toMicros(now())
	return msTx(ctx, s.db, func(tx *sql.Tx) error {
		for k, v := range kv {
			if _, err := tx.ExecContext(ctx, `MERGE settings WITH (HOLDLOCK) AS tgt
				USING (SELECT @p1 AS k) AS src ON tgt.[key] = src.k
				WHEN MATCHED THEN UPDATE SET value = @p2, updated_at = @p3, updated_by = @p4
				WHEN NOT MATCHED THEN INSERT ([key], value, updated_at, updated_by) VALUES (@p1, @p2, @p3, @p4);`,
				k, v, ts, by); err != nil {
				return mssqlErr(err)
			}
		}
		return nil
	})
}

// AppendAudit stores one entry.
func (s *MSSQL) AppendAudit(ctx context.Context, e model.AuditEntry) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO audit_log (id, at, actor, action, target, detail)
		VALUES (@p1, @p2, @p3, @p4, @p5, @p6)`, newID(), toMicros(now()), e.Actor, e.Action, e.Target, e.Detail)
	return mssqlErr(err)
}

// ListAudit returns the newest entries first.
func (s *MSSQL) ListAudit(ctx context.Context, limit, offset int) ([]model.AuditEntry, error) {
	if offset < 0 {
		offset = 0
	}
	rows, err := s.db.QueryContext(ctx, `SELECT id, at, actor, action, target, detail FROM audit_log
		ORDER BY at DESC, id DESC OFFSET @p1 ROWS FETCH NEXT @p2 ROWS ONLY`, offset, auditLimit(limit))
	if err != nil {
		return nil, mssqlErr(err)
	}
	defer rows.Close()
	out := []model.AuditEntry{}
	for rows.Next() {
		var (
			e  model.AuditEntry
			at int64
		)
		if err := rows.Scan(&e.ID, &at, &e.Actor, &e.Action, &e.Target, &e.Detail); err != nil {
			return nil, mssqlErr(err)
		}
		e.At = fromMicros(at)
		out = append(out, e)
	}
	return out, mssqlErr(rows.Err())
}
