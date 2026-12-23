-- 0013_auth_profiles (PostgreSQL): reusable logins that scenarios refer to
-- by name (see model.AuthProfile). spec is JSON without any secret; secrets
-- is JSON {"passwords": [...], "vars": {...}}, sealed when a secret key is
-- set. Mirrors migrations_sqlite/0013_auth_profiles.sql.

CREATE TABLE auth_profiles (
    id          uuid        PRIMARY KEY,
    name        text        NOT NULL UNIQUE,
    description text        NOT NULL DEFAULT '',
    spec        text        NOT NULL DEFAULT '{}',
    secrets     text        NOT NULL DEFAULT '{}',
    created_at  timestamptz NOT NULL,
    updated_at  timestamptz NOT NULL
);
