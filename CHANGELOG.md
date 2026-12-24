# Changelog

## v0.1.0

First tagged release. The Go API may still change before v1.0.

### Framework (`goload`)

- Scenarios written in Go, run headless, from the web UI or across workers.
- Open (arrival rate) and closed (virtual users) load models, thresholds.
- Per-user `OnStart` and `OnStop`, weighted tasks, embedded CSV data.
- HTTP and WebSocket, response checks, the target allowlist.

### Platform

- Web UI and REST API with runs, reports, comparisons, suites and schedules.
- YAML scenarios, distributed workers over gRPC, MCP server.
- SQLite, PostgreSQL or SQL Server storage.
