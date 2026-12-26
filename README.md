# GoLoad

A load testing framework for Go with a web UI. Describe how a user behaves in Go (or YAML), then run it from the terminal, from the browser, or across many workers.

[![CI](https://github.com/hakanngul/GoLoadTestingApp/actions/workflows/ci.yml/badge.svg)](https://github.com/hakanngul/GoLoadTestingApp/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[Türkçe dokümantasyon](README.tr.md)

![Live run](docs/img/live-run.png)

## Quick start

Requires Go 1.24+. The UI is already built into the module.

```bash
go get github.com/hakanngul/GoLoadTestingApp/goload@latest
```

```go
package main

import (
	"time"

	"github.com/hakanngul/GoLoadTestingApp/goload"
)

func main() {
	goload.Scenario("browse", func(u *goload.User) error {
		u.Get("/products")
		u.ThinkBetween(200*time.Millisecond, time.Second)
		return nil
	},
		goload.BaseURL("http://localhost:9000"),
		goload.Users(goload.Stage(10*time.Second, 50), goload.Stage(time.Minute, 50)),
		goload.Threshold("latency.p95", "lt", 300),
	)
	goload.Main()
}
```

```bash
go run . run browse     # headless; exit code 1 if a threshold fails
```

To try the examples from a clone:

```bash
go run ./examples/go/demotarget       # a local target, in its own terminal
go run ./examples/go/shop run shop    # login, CSV data, weighted tasks, WebSocket
```

## Web UI

The same binary serves the UI and API:

```bash
GOLOAD_ALLOWED_TARGETS=localhost go run ./examples/go/shop serve -addr 127.0.0.1:8080 -grpc-addr ""
```

Open http://localhost:8080. Every scenario shows up as a test: edit its load profile and thresholds, run it, compare runs, schedule it. Data is kept in `./goload.db` (SQLite). Without `GOLOAD_TOKEN` there is **no authentication**, so this command listens on localhost only.

![Run report](docs/img/report.png)

## Writing scenarios

| Need | API |
|---|---|
| Requests | `u.Get`, `u.Post`, `u.Put`, `u.Delete`, `u.Do` |
| Assertions | `goload.Expect(201)`, `goload.Check(func(*goload.Response) error)` |
| Stable report names | `goload.Name("GET /orders/:id")` |
| Think time | `u.Think`, `u.ThinkBetween` |
| Log in once per user | `goload.OnStart`, `u.SetHeader`, `u.Store` / `u.Load` (cookies are automatic) |
| Log out when a user ends | `goload.OnStop` |
| Test data | `goload.CSV("users.csv", content, goload.Sequential)`, then `u.Var("user")` |
| Weighted behaviour | `goload.Weighted(goload.Task(9, browse), goload.Task(1, buy))` |
| Kinds of users | `goload.Mix("store", []goload.UserType{...})` |
| WebSocket | `u.WebSocket`, then `Send` / `Expect` |
| gRPC (unary) | `grpc.WithUnaryInterceptor(grpcload.Unary())` |
| Anything else (SQL, Redis, Kafka, an SDK) | `u.Measure("name", func(ctx context.Context) error)` |
| Virtual users (closed model) | `goload.Users(goload.Stage(...))` |
| Arrival rate (open model) | `goload.Rate(goload.Stage(...))` |

A request fails on a transport error, a status of 400 or above (unless `Expect` says otherwise) or a failed `Check`. Requests to hosts other than the base URL are checked against the server's target allowlist.

### Kinds of users

`Weighted` picks a behaviour per iteration. With `Mix` a user keeps its type for life, so only buyers log in:

```go
goload.Mix("store", []goload.UserType{
	{Name: "visitor", Weight: 7, Run: visit},
	{Name: "buyer", Weight: 3, Run: buy, OnStart: login},
}, goload.BaseURL(url))
```

The ratio also holds when the load is split over workers. All types share one load profile. Example: [`examples/go/usertypes`](examples/go/usertypes/main.go).

### gRPC and other protocols

`u.Measure` times any Go code and reports it like a request, so a client library is all a new protocol needs. Pass on the `ctx` it gives you. For gRPC, package `goload/grpcload` has an interceptor that measures every unary call made with `u.Context()`. Example: [`examples/go/grpc`](examples/go/grpc/main.go).

The target allowlist only covers HTTP and WebSocket: what your own code connects to is up to you.

### Test data

Embed a CSV file, so that the server and every worker have it wherever the binary runs. Each iteration gets one row (`Sequential`, `Random` or `Unique`; `Unique` ends the run when the rows run out).

```go
//go:embed users.csv
var users []byte

goload.Scenario("login", login, goload.BaseURL(url),
	goload.CSV("users.csv", users, goload.Sequential))
```

`OnStart` sees the row of the user's first iteration; `OnStop` has no row, so keep what it needs with `u.Store`. The web UI copies the file to the test once; a file you replace there is kept.

## Distributed load

Start a master with a worker token, then point workers at it. Workers must run **the same binary** as the master, because Go code cannot be sent over the wire.

```bash
export GOLOAD_WORKER_TOKEN=$(openssl rand -hex 32)   # master and workers
export GOLOAD_TOKEN=$(openssl rand -hex 24)          # master: protects the UI and API
export GOLOAD_ALLOWED_TARGETS=api.example.com        # master: hosts that may be tested
./mytest serve                                  # master: UI on :8080, workers on :9090
./mytest worker -master master-host:9090        # on each load generator, same token
```

The worker port is plaintext by default: keep it on a private network. See [docs/workers.md](docs/workers.md).

## How it works

```
Go scenario / YAML ─► engine (open or closed model) ─► HTTP / WebSocket / your code ─► target
                          │ per-second HDR histograms
                          ▼
        CLI summary · web UI · REST API · MCP        (master ◄─gRPC─ workers)
```

- A Go scenario is stored as YAML with `code: <name>` instead of steps, so reports, suites, schedules and workers treat it like any other test.
- The first request of an iteration is timed from its *scheduled* start, so a slow target cannot hide queueing delay (coordinated omission).
- Latencies are merged as HDR histograms, never as averaged percentiles.

## Compared with other tools

| | GoLoad | Locust | Gatling | k6 |
|---|---|---|---|---|
| Scenarios in | Go or YAML | Python | Java, Kotlin, Scala, JS/TS | JavaScript/TypeScript |
| Web UI | Built in | Built in | HTML reports | Terminal, optional dashboard |

On one CPU core GoLoad generated about 2 times the requests of k6 and 4.8 times those of Locust in a simple HTTP test: [benchmark, method and limits](docs/benchmark.md).

GoLoad is a young project. The others are mature, with far larger ecosystems and many more protocols; use them when you need that.

## Status and limits

Early release (v0.x): the Go API may still change. See the [changelog](CHANGELOG.md).

- Built-in clients: HTTP, WebSocket and unary gRPC. gRPC streams and other protocols need `u.Measure`.
- User types share one load profile; there are no separate ramps per type.
- Go scenarios cannot use the server's auth profiles; log in with `OnStart`.
- In the open model every iteration is a new user, so `OnStart` and `OnStop` run each time.
- `OnStop` gets at most 10 seconds.
- More than 100 distinct step names are grouped as `(other)`.

## Development

```bash
make ui      # rebuild web/dist (needs Node 22 and pnpm 10); commit the result
make test
```

See [CONTRIBUTING.md](CONTRIBUTING.md). More: [benchmark](docs/benchmark.md) · [database](docs/database.md) · [security](docs/security.md) · [MCP](docs/mcp.md) · [auth profiles](docs/auth-profiles.md)

## License

[MIT](LICENSE)
