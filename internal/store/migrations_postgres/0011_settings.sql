-- 0011_settings (PostgreSQL): instance-wide application settings, a
-- key/value table edited by superadmins. Mirrors migrations_sqlite/0011_settings.sql.

CREATE TABLE settings (
    key        text        PRIMARY KEY,
    value      text        NOT NULL,
    updated_at timestamptz NOT NULL,
    updated_by text        NOT NULL DEFAULT ''
);
