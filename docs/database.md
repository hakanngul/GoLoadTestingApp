# Choosing the database

GoLoad keeps tests, runs, metrics, users, settings and the audit log in one
database. You pick it **once, when you install**: SQLite, PostgreSQL or
Microsoft SQL Server. Data is not moved between them later; a new database
starts empty.

| | SQLite (default) | PostgreSQL | SQL Server |
|---|---|---|---|
| `-db` / `GOLOAD_DB` | `sqlite:/data/goload.db` | `postgres://user:password@host:5432/goload` | `sqlserver://user:password@host:1433?database=goload` |
| Server needed | No (a file next to the master) | PostgreSQL 13 or newer | SQL Server 2016 or newer, or Azure SQL |
| Database created by | GoLoad | You (empty database) | You (empty database) |

`postgresql://` is accepted for PostgreSQL and `mssql://` for SQL Server.

## What happens on first start

The master connects, creates its tables (schema migrations) and records them
in `schema_migrations`. Later versions add migrations the same way; they run
automatically on start. Masters starting at the same time wait for each other
(a lock), so only one applies a migration.

The login needs to create tables and indexes in the database the first time,
and to read and write them afterwards. On PostgreSQL the tables go into the
first schema of the connection's `search_path`; on SQL Server into the
login's default schema (usually `dbo`).

## Connection strings and passwords

The connection string holds the password. Pass it in the `GOLOAD_DB`
environment variable, not as `-db` (flags are visible in `ps`). GoLoad never
logs it: the startup log shows only host and database. URL-encode special
characters in the password (`@` is `%40`, `:` is `%3A`, `/` is `%2F`).

Encryption in transit:

- PostgreSQL: add `sslmode=require` (or `verify-full` with the server CA).
  `sslmode=disable` is for a private network only.
- SQL Server: add `encrypt=true`. `TrustServerCertificate=true` skips the
  certificate check; use it only with a self-signed certificate on a private
  network.

## Examples

```bash
# PostgreSQL
export GOLOAD_DB='postgres://goload:secret@db.internal:5432/goload?sslmode=require'
goloadtest serve -allow-targets 'api.example.com' -token "$GOLOAD_TOKEN"

# SQL Server (create the database first: CREATE DATABASE goload)
export GOLOAD_DB='sqlserver://goload:secret@sql.internal:1433?database=goload&encrypt=true'
goloadtest serve -allow-targets 'api.example.com' -token "$GOLOAD_TOKEN"
```

## Differences between the databases

- **Behaviour** is the same: every store passes the same conformance tests
  (`internal/store/storetest_*_test.go`). Test, suite and token names are
  unique exactly (case matters), e-mail addresses ignoring case.
- **Backups** are done with the database's own tools (`pg_dump`, SQL Server
  backups or your managed service). For SQLite see "Data and backups" in the
  README.
- **Disk space after retention**: SQLite compacts the file after a prune;
  PostgreSQL (autovacuum) and SQL Server reuse the freed space themselves.
- **Webhook URL encryption** (`GOLOAD_SECRET_KEY`, see docs/security.md)
  works the same on all three.
- **One master per database.** Workers never connect to the database.

## Running the store tests against a server

The PostgreSQL and SQL Server conformance tests are skipped unless a server
is given:

```bash
GOLOAD_TEST_DSN='postgres://goload:goload@localhost:5432/goload?sslmode=disable' \
GOLOAD_TEST_MSSQL_DSN='sqlserver://sa:Pass-1234@localhost:1433?database=master&TrustServerCertificate=true' \
go test ./internal/store/
```

The SQL Server tests create and drop their own database, so the login needs
`CREATE DATABASE`.
