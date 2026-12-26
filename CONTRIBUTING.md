# Contributing

Bug reports, ideas and pull requests are welcome. For a larger change, open an issue first so that we can agree on the approach.

## Setup

Go 1.24+ is enough for the framework. The web UI also needs Node 22 and pnpm 10.

```bash
go test -race ./...            # Go tests
cd web && pnpm install && pnpm test   # UI tests
make ui                        # rebuild web/dist after a UI change; commit it
```

## Pull requests

- Add a test for every fix or feature.
- Run `gofmt -s -w .` and `go vet ./...`.
- The public API is package `goload` and its subpackages. Keep it small, and note a change to it in `CHANGELOG.md`.
- UI texts exist in English and Turkish (`web/src/locales`).

## Security

Do not report a vulnerability in a public issue. Use "Report a vulnerability" on the repository's Security tab if it is offered, else ask for a private contact without details.
