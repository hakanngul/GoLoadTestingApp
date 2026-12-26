# Changelog

## v0.2.0

- `User.Measure`: time any Go code (SQL, Redis, Kafka, an SDK) as a step.
- Package `goload/grpcload`: measures unary gRPC calls.
- `goload.Mix`: virtual users of different types, each with its own hooks; the ratio holds across workers. A test request tries every type.
- Benchmark against k6 and Locust (`docs/benchmark.md`), godoc examples, a contributing guide and binaries attached to releases.
- Failures without an HTTP status are labelled "no HTTP status" in the live view, not "network/timeout".

Upgrade the master and the workers together: older workers get the ratio of user types wrong.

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
