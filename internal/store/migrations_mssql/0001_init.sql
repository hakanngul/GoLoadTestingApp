-- 0001_init (SQL Server): the whole schema for a fresh install. SQL Server
-- is chosen at install time only, so it starts from the current schema
-- instead of replaying the SQLite / PostgreSQL history. Later changes get
-- 0002_... files. Batches are separated by lines holding only GO.
--
--   ids         -> NVARCHAR(36), binary collation (canonical lowercase UUIDs;
--                  ordering and comparison match SQLite)
--   timestamps  -> BIGINT microseconds since the Unix epoch, UTC (as SQLite;
--                  no time zone conversion can happen in the driver)
--   JSON        -> NVARCHAR(MAX) holding JSON
--   files       -> VARBINARY(MAX)
--   booleans    -> BIT
-- Names that must be unique compare exactly (binary collation), as on
-- SQLite; e-mail addresses compare ignoring case.
--
-- SQL Server refuses cascade cycles, so tests.baseline_run_id has no
-- foreign key: the store clears it when a run is deleted.
-- Requires SQL Server 2016 or newer (FOR JSON), or Azure SQL.

CREATE TABLE tests (
    id              NVARCHAR(36)  COLLATE Latin1_General_100_BIN2 NOT NULL,
    name            NVARCHAR(400) COLLATE Latin1_General_100_BIN2 NOT NULL,
    yaml            NVARCHAR(MAX) NOT NULL CONSTRAINT tests_yaml_df DEFAULT N'',
    created_at      BIGINT        NOT NULL,
    updated_at      BIGINT        NOT NULL,
    baseline_run_id NVARCHAR(36)  COLLATE Latin1_General_100_BIN2 NULL,
    CONSTRAINT tests_pk PRIMARY KEY (id),
    CONSTRAINT tests_name_uq UNIQUE (name)
);
CREATE INDEX tests_updated_at_idx ON tests (updated_at DESC, id DESC);
CREATE INDEX tests_baseline_run_idx ON tests (baseline_run_id);
GO

CREATE TABLE test_files (
    test_id NVARCHAR(36)   COLLATE Latin1_General_100_BIN2 NOT NULL,
    name    NVARCHAR(128)  COLLATE Latin1_General_100_BIN2 NOT NULL,
    content VARBINARY(MAX) NOT NULL,
    size    BIGINT         NOT NULL,
    CONSTRAINT test_files_pk PRIMARY KEY (test_id, name),
    CONSTRAINT test_files_test_fk FOREIGN KEY (test_id) REFERENCES tests (id) ON DELETE CASCADE
);
GO

CREATE TABLE runs (
    id           NVARCHAR(36)  COLLATE Latin1_General_100_BIN2 NOT NULL,
    test_id      NVARCHAR(36)  COLLATE Latin1_General_100_BIN2 NOT NULL,
    test_name    NVARCHAR(MAX) NOT NULL,
    status       NVARCHAR(32)  NOT NULL,
    yaml         NVARCHAR(MAX) NOT NULL CONSTRAINT runs_yaml_df DEFAULT N'',
    workers      INT           NOT NULL CONSTRAINT runs_workers_df DEFAULT 0,
    started_at   BIGINT        NOT NULL,
    finished_at  BIGINT        NULL,
    summary      NVARCHAR(MAX) NULL,
    thresholds   NVARCHAR(MAX) NOT NULL CONSTRAINT runs_thresholds_df DEFAULT N'[]',
    peak_cpu     FLOAT         NOT NULL CONSTRAINT runs_peak_cpu_df DEFAULT 0,
    warnings     NVARCHAR(MAX) NOT NULL CONSTRAINT runs_warnings_df DEFAULT N'[]',
    error        NVARCHAR(MAX) NOT NULL CONSTRAINT runs_error_df DEFAULT N'',
    label        NVARCHAR(MAX) NOT NULL CONSTRAINT runs_label_df DEFAULT N'',
    notes        NVARCHAR(MAX) NOT NULL CONSTRAINT runs_notes_df DEFAULT N'',
    error_groups NVARCHAR(MAX) NULL,
    schedule_id  NVARCHAR(MAX) NOT NULL CONSTRAINT runs_schedule_id_df DEFAULT N'',
    pinned       BIT           NOT NULL CONSTRAINT runs_pinned_df DEFAULT 0,
    started_by   NVARCHAR(MAX) NOT NULL CONSTRAINT runs_started_by_df DEFAULT N'',
    CONSTRAINT runs_pk PRIMARY KEY (id),
    CONSTRAINT runs_test_fk FOREIGN KEY (test_id) REFERENCES tests (id) ON DELETE CASCADE
);
CREATE INDEX runs_test_started_idx ON runs (test_id, started_at DESC, id DESC);
CREATE INDEX runs_started_idx ON runs (started_at DESC, id DESC);
-- MarkInterrupted runs on every master start; keep it cheap.
CREATE INDEX runs_status_idx ON runs (status);
GO

CREATE TABLE run_metrics (
    run_id   NVARCHAR(36)   COLLATE Latin1_General_100_BIN2 NOT NULL,
    t        BIGINT         NOT NULL,
    point    NVARCHAR(MAX)  NOT NULL,
    snapshot VARBINARY(MAX) NULL,
    CONSTRAINT run_metrics_pk PRIMARY KEY (run_id, t),
    CONSTRAINT run_metrics_run_fk FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE CASCADE
);
GO

CREATE TABLE run_errors (
    id      BIGINT        IDENTITY(1, 1) NOT NULL,
    run_id  NVARCHAR(36)  COLLATE Latin1_General_100_BIN2 NOT NULL,
    t       BIGINT        NOT NULL,
    step    NVARCHAR(MAX) NOT NULL CONSTRAINT run_errors_step_df DEFAULT N'',
    status  INT           NOT NULL CONSTRAINT run_errors_status_df DEFAULT 0,
    message NVARCHAR(MAX) NOT NULL CONSTRAINT run_errors_message_df DEFAULT N'',
    CONSTRAINT run_errors_pk PRIMARY KEY (id),
    CONSTRAINT run_errors_run_fk FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE CASCADE
);
CREATE INDEX run_errors_run_idx ON run_errors (run_id, t, id);
GO

CREATE TABLE suites (
    id              NVARCHAR(36)  COLLATE Latin1_General_100_BIN2 NOT NULL,
    name            NVARCHAR(200) COLLATE Latin1_General_100_BIN2 NOT NULL,
    description     NVARCHAR(MAX) NOT NULL CONSTRAINT suites_description_df DEFAULT N'',
    mode            NVARCHAR(32)  NOT NULL CONSTRAINT suites_mode_df DEFAULT N'sequential',
    stop_on_failure BIT           NOT NULL CONSTRAINT suites_stop_df DEFAULT 0,
    gap_ms          BIGINT        NOT NULL CONSTRAINT suites_gap_df DEFAULT 0,
    items           NVARCHAR(MAX) NOT NULL CONSTRAINT suites_items_df DEFAULT N'[]',
    created_at      BIGINT        NOT NULL,
    updated_at      BIGINT        NOT NULL,
    CONSTRAINT suites_pk PRIMARY KEY (id),
    CONSTRAINT suites_name_uq UNIQUE (name)
);
GO

CREATE TABLE suite_runs (
    id              NVARCHAR(36)  COLLATE Latin1_General_100_BIN2 NOT NULL,
    suite_id        NVARCHAR(36)  COLLATE Latin1_General_100_BIN2 NOT NULL,
    suite_name      NVARCHAR(MAX) NOT NULL,
    status          NVARCHAR(32)  NOT NULL,
    mode            NVARCHAR(32)  NOT NULL,
    stop_on_failure BIT           NOT NULL CONSTRAINT suite_runs_stop_df DEFAULT 0,
    gap_ms          BIGINT        NOT NULL CONSTRAINT suite_runs_gap_df DEFAULT 0,
    label           NVARCHAR(MAX) NOT NULL CONSTRAINT suite_runs_label_df DEFAULT N'',
    started_at      BIGINT        NOT NULL,
    finished_at     BIGINT        NULL,
    items           NVARCHAR(MAX) NOT NULL CONSTRAINT suite_runs_items_df DEFAULT N'[]',
    error           NVARCHAR(MAX) NOT NULL CONSTRAINT suite_runs_error_df DEFAULT N'',
    started_by      NVARCHAR(MAX) NOT NULL CONSTRAINT suite_runs_started_by_df DEFAULT N'',
    CONSTRAINT suite_runs_pk PRIMARY KEY (id),
    CONSTRAINT suite_runs_suite_fk FOREIGN KEY (suite_id) REFERENCES suites (id) ON DELETE CASCADE
);
CREATE INDEX suite_runs_suite_idx ON suite_runs (suite_id, started_at);
CREATE INDEX suite_runs_started_idx ON suite_runs (started_at);
GO

CREATE TABLE schedules (
    id               NVARCHAR(36)  COLLATE Latin1_General_100_BIN2 NOT NULL,
    test_id          NVARCHAR(36)  COLLATE Latin1_General_100_BIN2 NULL,
    suite_id         NVARCHAR(36)  COLLATE Latin1_General_100_BIN2 NULL,
    name             NVARCHAR(MAX) NOT NULL,
    enabled          BIT           NOT NULL CONSTRAINT schedules_enabled_df DEFAULT 1,
    kind             NVARCHAR(32)  NOT NULL,
    run_at_local     NVARCHAR(MAX) NOT NULL CONSTRAINT schedules_run_at_df DEFAULT N'',
    cron             NVARCHAR(MAX) NOT NULL CONSTRAINT schedules_cron_df DEFAULT N'',
    timezone         NVARCHAR(MAX) NOT NULL CONSTRAINT schedules_tz_df DEFAULT N'UTC',
    load_override    NVARCHAR(MAX) NULL,
    workers          INT           NOT NULL CONSTRAINT schedules_workers_df DEFAULT 0,
    label            NVARCHAR(MAX) NOT NULL CONSTRAINT schedules_label_df DEFAULT N'',
    notes            NVARCHAR(MAX) NOT NULL CONSTRAINT schedules_notes_df DEFAULT N'',
    overlap          NVARCHAR(32)  NOT NULL CONSTRAINT schedules_overlap_df DEFAULT N'skip',
    queue_timeout_ms BIGINT        NOT NULL CONSTRAINT schedules_queue_df DEFAULT 0,
    created_at       BIGINT        NOT NULL,
    updated_at       BIGINT        NOT NULL,
    next_run_at      BIGINT        NULL,
    last_run_at      BIGINT        NULL,
    last_run_id      NVARCHAR(MAX) NOT NULL CONSTRAINT schedules_last_run_id_df DEFAULT N'',
    last_status      NVARCHAR(MAX) NOT NULL CONSTRAINT schedules_last_status_df DEFAULT N'',
    last_message     NVARCHAR(MAX) NOT NULL CONSTRAINT schedules_last_message_df DEFAULT N'',
    CONSTRAINT schedules_pk PRIMARY KEY (id),
    CONSTRAINT schedules_test_fk FOREIGN KEY (test_id) REFERENCES tests (id) ON DELETE CASCADE,
    CONSTRAINT schedules_suite_fk FOREIGN KEY (suite_id) REFERENCES suites (id) ON DELETE CASCADE
);
CREATE INDEX schedules_test_idx ON schedules (test_id);
CREATE INDEX schedules_suite_idx ON schedules (suite_id);
CREATE INDEX schedules_created_idx ON schedules (created_at, id);
GO

CREATE TABLE notification_channels (
    id            NVARCHAR(36)  COLLATE Latin1_General_100_BIN2 NOT NULL,
    name          NVARCHAR(MAX) NOT NULL,
    kind          NVARCHAR(32)  NOT NULL,
    url           NVARCHAR(MAX) NOT NULL,
    events        NVARCHAR(MAX) NOT NULL CONSTRAINT notification_events_df DEFAULT N'[]',
    only_failures BIT           NOT NULL CONSTRAINT notification_only_failures_df DEFAULT 0,
    enabled       BIT           NOT NULL CONSTRAINT notification_enabled_df DEFAULT 1,
    created_at    BIGINT        NOT NULL,
    updated_at    BIGINT        NOT NULL,
    CONSTRAINT notification_channels_pk PRIMARY KEY (id)
);
CREATE INDEX notification_channels_created_idx ON notification_channels (created_at, id);
GO

CREATE TABLE users (
    id                   NVARCHAR(36)  COLLATE Latin1_General_100_BIN2 NOT NULL,
    full_name            NVARCHAR(MAX) NOT NULL,
    email                NVARCHAR(254) COLLATE Latin1_General_100_CI_AS NOT NULL,
    role                 NVARCHAR(32)  NOT NULL,
    password_hash        NVARCHAR(MAX) NOT NULL,
    security_question    NVARCHAR(MAX) NOT NULL CONSTRAINT users_question_df DEFAULT N'',
    security_answer_hash NVARCHAR(MAX) NOT NULL CONSTRAINT users_answer_df DEFAULT N'',
    created_at           BIGINT        NOT NULL,
    updated_at           BIGINT        NOT NULL,
    CONSTRAINT users_pk PRIMARY KEY (id),
    CONSTRAINT users_email_uq UNIQUE (email),
    CONSTRAINT users_role_ck CHECK (role IN (N'superadmin', N'member'))
);
GO

CREATE TABLE user_sessions (
    hash       NVARCHAR(128) COLLATE Latin1_General_100_BIN2 NOT NULL,
    user_id    NVARCHAR(36)  COLLATE Latin1_General_100_BIN2 NOT NULL,
    created_at BIGINT        NOT NULL,
    expires_at BIGINT        NOT NULL,
    CONSTRAINT user_sessions_pk PRIMARY KEY (hash),
    CONSTRAINT user_sessions_user_fk FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);
CREATE INDEX user_sessions_user_idx ON user_sessions (user_id);
CREATE INDEX user_sessions_expires_idx ON user_sessions (expires_at);
GO

CREATE TABLE api_tokens (
    id           NVARCHAR(36)  COLLATE Latin1_General_100_BIN2 NOT NULL,
    name         NVARCHAR(120) COLLATE Latin1_General_100_BIN2 NOT NULL,
    scope        NVARCHAR(32)  NOT NULL,
    prefix       NVARCHAR(64)  NOT NULL,
    hash         NVARCHAR(128) COLLATE Latin1_General_100_BIN2 NOT NULL,
    created_at   BIGINT        NOT NULL,
    last_used_at BIGINT        NULL,
    expires_at   BIGINT        NULL,
    owner_id     NVARCHAR(36)  COLLATE Latin1_General_100_BIN2 NULL,
    CONSTRAINT api_tokens_pk PRIMARY KEY (id),
    CONSTRAINT api_tokens_name_uq UNIQUE (name),
    CONSTRAINT api_tokens_hash_uq UNIQUE (hash),
    CONSTRAINT api_tokens_owner_fk FOREIGN KEY (owner_id) REFERENCES users (id) ON DELETE CASCADE
);
CREATE INDEX api_tokens_owner_idx ON api_tokens (owner_id);
GO

CREATE TABLE settings (
    [key]      NVARCHAR(200) COLLATE Latin1_General_100_BIN2 NOT NULL,
    value      NVARCHAR(MAX) NOT NULL,
    updated_at BIGINT        NOT NULL,
    updated_by NVARCHAR(MAX) NOT NULL CONSTRAINT settings_updated_by_df DEFAULT N'',
    CONSTRAINT settings_pk PRIMARY KEY ([key])
);
GO

CREATE TABLE audit_log (
    id     NVARCHAR(36)  COLLATE Latin1_General_100_BIN2 NOT NULL,
    at     BIGINT        NOT NULL,
    actor  NVARCHAR(MAX) NOT NULL,
    action NVARCHAR(MAX) NOT NULL,
    target NVARCHAR(MAX) NOT NULL CONSTRAINT audit_log_target_df DEFAULT N'',
    detail NVARCHAR(MAX) NOT NULL CONSTRAINT audit_log_detail_df DEFAULT N'',
    CONSTRAINT audit_log_pk PRIMARY KEY (id)
);
CREATE INDEX audit_log_at_idx ON audit_log (at DESC, id DESC);
