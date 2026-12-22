-- 0012_audit_log (SQLite): who changed what through the API (settings,
-- notification channels, users, API tokens). Append-only; entries never
-- hold secrets.

CREATE TABLE audit_log (
    id     TEXT    PRIMARY KEY,
    at     INTEGER NOT NULL,
    actor  TEXT    NOT NULL,
    action TEXT    NOT NULL,
    target TEXT    NOT NULL DEFAULT '',
    detail TEXT    NOT NULL DEFAULT ''
);
CREATE INDEX audit_log_at_idx ON audit_log (at DESC, id DESC);
