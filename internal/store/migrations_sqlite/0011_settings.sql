-- 0011_settings (SQLite): instance-wide application settings, a key/value
-- table edited by superadmins (appearance, ...). Values are plain text;
-- the API layer validates every key and value.

CREATE TABLE settings (
    key        TEXT    PRIMARY KEY,
    value      TEXT    NOT NULL,
    updated_at INTEGER NOT NULL,
    updated_by TEXT    NOT NULL DEFAULT ''
);
