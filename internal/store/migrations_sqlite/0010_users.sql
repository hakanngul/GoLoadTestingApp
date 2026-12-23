-- 0010_users (SQLite): user accounts, their sign-in sessions and API
-- token ownership. Timestamps are INTEGER microseconds since the Unix epoch.

CREATE TABLE users (
    id                   TEXT    PRIMARY KEY,
    full_name            TEXT    NOT NULL,
    email                TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    role                 TEXT    NOT NULL CHECK (role IN ('superadmin', 'member')),
    password_hash        TEXT    NOT NULL,
    security_question    TEXT    NOT NULL DEFAULT '',
    security_answer_hash TEXT    NOT NULL DEFAULT '',
    created_at           INTEGER NOT NULL,
    updated_at           INTEGER NOT NULL
);

CREATE TABLE user_sessions (
    hash       TEXT    PRIMARY KEY,
    user_id    TEXT    NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);

CREATE INDEX user_sessions_user_idx    ON user_sessions (user_id);
CREATE INDEX user_sessions_expires_idx ON user_sessions (expires_at);

ALTER TABLE api_tokens ADD COLUMN owner_id TEXT NULL REFERENCES users (id) ON DELETE CASCADE;
CREATE INDEX api_tokens_owner_idx ON api_tokens (owner_id);
