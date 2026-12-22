-- 0013_auth_profiles (SQLite): reusable logins that scenarios refer to by
-- name (see model.AuthProfile). spec is JSON without any secret; secrets is
-- JSON {"passwords": [...], "vars": {...}}, sealed when a secret key is set.

CREATE TABLE auth_profiles (
    id          TEXT    PRIMARY KEY,
    name        TEXT    NOT NULL UNIQUE,
    description TEXT    NOT NULL DEFAULT '',
    spec        TEXT    NOT NULL DEFAULT '{}',
    secrets     TEXT    NOT NULL DEFAULT '{}',
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
);
