-- 0002_auth_profiles (SQL Server): reusable logins that scenarios refer to
-- by name (see model.AuthProfile). spec is JSON without any secret; secrets
-- is JSON {"passwords": [...], "vars": {...}}, sealed when a secret key is
-- set. Mirrors migrations_sqlite/0013_auth_profiles.sql. The name compares
-- exactly (binary collation), as on SQLite.

CREATE TABLE auth_profiles (
    id          NVARCHAR(36)  COLLATE Latin1_General_100_BIN2 NOT NULL,
    name        NVARCHAR(200) COLLATE Latin1_General_100_BIN2 NOT NULL,
    description NVARCHAR(MAX) NOT NULL CONSTRAINT auth_profiles_description_df DEFAULT N'',
    spec        NVARCHAR(MAX) NOT NULL CONSTRAINT auth_profiles_spec_df DEFAULT N'{}',
    secrets     NVARCHAR(MAX) NOT NULL CONSTRAINT auth_profiles_secrets_df DEFAULT N'{}',
    created_at  BIGINT        NOT NULL,
    updated_at  BIGINT        NOT NULL,
    CONSTRAINT auth_profiles_pk PRIMARY KEY (id),
    CONSTRAINT auth_profiles_name_uq UNIQUE (name)
);
GO
