-- 0012_audit_log (PostgreSQL): who changed what through the API. Append-only;
-- entries never hold secrets. Mirrors migrations_sqlite/0012_audit_log.sql.

CREATE TABLE audit_log (
    id     uuid        PRIMARY KEY,
    at     timestamptz NOT NULL,
    actor  text        NOT NULL,
    action text        NOT NULL,
    target text        NOT NULL DEFAULT '',
    detail text        NOT NULL DEFAULT ''
);
CREATE INDEX audit_log_at_idx ON audit_log (at DESC, id DESC);
