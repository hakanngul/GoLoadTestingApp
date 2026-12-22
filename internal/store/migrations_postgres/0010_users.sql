-- 0010_users (PostgreSQL): user accounts, their sign-in sessions and API
-- token ownership. Mirrors migrations_sqlite/0010_users.sql.
-- Emails are unique ignoring case (unique index on lower(email)); the store
-- compares them with lower(), so no extension (citext) is needed.

CREATE TABLE users (
    id                   uuid        PRIMARY KEY,
    full_name            text        NOT NULL,
    email                text        NOT NULL,
    role                 text        NOT NULL CHECK (role IN ('superadmin', 'member')),
    password_hash        text        NOT NULL,
    security_question    text        NOT NULL DEFAULT '',
    security_answer_hash text        NOT NULL DEFAULT '',
    created_at           timestamptz NOT NULL,
    updated_at           timestamptz NOT NULL
);
CREATE UNIQUE INDEX users_email_lower_idx ON users (lower(email));

CREATE TABLE user_sessions (
    hash       text        PRIMARY KEY,
    user_id    uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL
);
CREATE INDEX user_sessions_user_idx    ON user_sessions (user_id);
CREATE INDEX user_sessions_expires_idx ON user_sessions (expires_at);

ALTER TABLE api_tokens ADD COLUMN owner_id uuid NULL REFERENCES users (id) ON DELETE CASCADE;
CREATE INDEX api_tokens_owner_idx ON api_tokens (owner_id);
