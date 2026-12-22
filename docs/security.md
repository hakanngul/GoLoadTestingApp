# Security

A load tester is a tool for generating a lot of traffic. Most of the controls below exist so that this traffic only ever reaches systems you are allowed to test.

## Target allowlist (required)

`serve` will not start without `-allow-targets` or `GOLOAD_ALLOWED_TARGETS`. Entries:

| Entry | Matches |
|---|---|
| `api.example.com` | that host only |
| `*.staging.example.com` | any subdomain, not the apex itself |
| `10.0.0.0/8` | targets given as IP literals in that range |
| `*` | everything (local development only; logged as a warning, rejected by the Terraform module) |

Matching ignores ports and schemes.

The master checks the scenario's `base_url` and every absolute step URL (for example `ws://` URLs) before a run starts. A run that fails the check gets HTTP 403 and no run record is created.

**Redirects.** Steps follow redirects by default, so every hop is checked as well, while the run is going:

- A hop to the **same host** as the request being redirected is always followed (scheme and port may change, e.g. `http` → `https`; the allowlist ignores both anyway). It is not a new target.
- A hop to **another host** is followed only if that host is on the allowlist. Otherwise nothing is sent to it and the step fails with `redirect to https://other.example/ not allowed (host not in allowlist)`. This applies to runs executed by the master, to Test request, and to redirect chains (each hop is checked against the host it comes from).
- **Workers** do not receive the master's allowlist. A worker therefore follows a redirect to another host only if that host is one of the scenario's own targets (`base_url` or an absolute step URL), which the master checked before the run started; anything else fails with `redirect to … not allowed (host is not a target of this scenario; …)`. To let workers follow redirects to further hosts, start them with their own list: `goloadtest worker -allow-targets '…'` or `GOLOAD_ALLOWED_TARGETS` (same syntax; hops are then checked against it).
- `goloadtest run` and `goloadtest try` have no allowlist and follow every http(s) redirect, like curl `-L`.
- Credentials stay with the host they were written for: `Authorization`, `Proxy-Authorization`, the header injected by `auth:`, an explicit `Cookie` header and a `Host` override are dropped when a redirect leaves the host of the step's first request (or downgrades it from https to http). Cookies from the jar follow the usual cookie rules (domain, path, `Secure`).

**Known limitation.** A step path made entirely of a template (`path: "{{url}}"`) is resolved per iteration from CSV data or extracted values, so the master cannot vet it up front. Plain HTTP paths must start with `/`, which keeps the request on the base host. If you allow scenario authors you do not trust, also restrict worker egress at the network level: `worker_egress_cidrs` in `deploy/aws`, or a security group or firewall.

Before any test against a shared or production system:
- Get written permission from the system owner.
- Agree on a time window.
- Share the worker egress IPs so WAF and rate-limit rules don't skew the result.
- On AWS, check the current network stress test policy: https://aws.amazon.com/ec2/testing/.

## API and UI authentication

`-token` / `GOLOAD_TOKEN` sets a bearer token. When it is set, every `/api/*` route except `/api/health` requires it. The token is compared in constant time. The live stream also accepts `?access_token=` because browsers cannot set headers on EventSource. The UI asks for the token on its sign-in screen and keeps it in localStorage.

That token is the master (admin) token. For CI and agents, mint scoped API tokens (`read`, `run`, `write`, `admin`) with `POST /api/tokens` instead; they are stored only as SHA-256 hashes, can expire, are revoked immediately with `DELETE /api/tokens/{id}`, and every run records who started it (`started_by`). See the README section "API tokens and audit".

With `-token` set, user accounts are active too: email and password sign-in with two roles, `superadmin` (admin scope) and `member` (write scope). Only superadmins manage users, API tokens of other users, the settings and the notification channels. There is no multi-tenancy. Port 8080 is plain HTTP. Put TLS in front of it (a reverse proxy, an ALB, or SSM port forwarding as described in docs/aws.md) whenever the network between you and the master is not trusted.

## Settings and audit log

The Settings screen (superadmins only; `/api/settings`, `/api/notifications` and `/api/audit` need admin scope) changes the colour palette, the target allowlist, the data retention, the public URL and the notification channels while the server runs. A value saved there wins over the flag or environment variable the server started with, and it is applied at once: the next run is checked against the new allowlist. The allowlist cannot be saved empty, and `*` (any host) needs an explicit confirmation.

Every change to settings, notification channels, users and API tokens is recorded in the audit log (Settings > Activity, `GET /api/audit`): who, when, what. Sign-ins are recorded too: successful ones (`auth.login_succeeded`), failed ones (`auth.login_failed`, with the email as typed, cut to 254 characters; the entry is the same for an unknown email and a wrong password) and attempts refused because the email is temporarily locked (`auth.login_locked`). Sign-in entries carry the client address of the TCP connection; `X-Forwarded-For` is ignored, so behind a reverse proxy this is the proxy's address. Entries never contain secrets (webhook URLs, passwords, token secrets). The log is append-only through the API and is not pruned, neither by retention nor otherwise, so repeated failed sign-ins grow it. Runs are not part of it (runs record `started_by`).

## Worker authentication

Workers present `GOLOAD_WORKER_TOKEN` as gRPC metadata. `serve` refuses to open the worker port without one. Pass the token through the environment, never as a flag, because flags are visible in `ps`.

The gRPC link is plaintext by default (`-insecure=true`). It is meant for a private network or VPC: on AWS, port 9090 is reachable only from the worker security group. Workers launched by the AWS provisioner receive the token in their user data. Anyone allowed `ec2:DescribeInstanceAttribute` in the account can read it, so scope that permission accordingly.

## Data

- **Database connection string.** With PostgreSQL or SQL Server (docs/database.md) `GOLOAD_DB` holds the database password: pass it in the environment, never as `-db`, and use TLS to the database (`sslmode=require`, `encrypt=true`) unless it is on a private network. GoLoad logs only host and database.
- **Scenarios and CSV files** are stored in the master's database: by default the SQLite file `goload.db` (`/data/goload.db` in Docker). CSV files can contain test credentials, so treat the database file and its backups as secrets: keep it on an encrypted volume (the AWS master's root volume is encrypted), readable only by the service user, and out of version control (`goload.db*` is in `.gitignore`). Use dedicated test accounts, never real users.
- **Error samples:** at most 100 per run, each message capped at 1 KB. They may contain fragments of response bodies.
- **Restarts:** runs that were active when the master restarted are marked `error`. They are not resumed.

## Encrypting stored secrets

Notification webhook URLs grant posting rights, so they can be encrypted at rest: set `GOLOAD_SECRET_KEY` to 32 random bytes (`openssl rand -base64 32`, or 64 hex characters). New and edited URLs are then stored as AES-256-GCM (`enc:v1:...`), and URLs stored earlier as plain text are encrypted once at the next start. Keep the key outside the database and outside the backups of the database: anyone with both can read the URLs. Without the key the encrypted channels cannot be read at all (the server then refuses to list them), so back the key up separately; if it is lost, delete the channels and add them again. Without `GOLOAD_SECRET_KEY` nothing changes and URLs stay plain text (the log says so at start). The SQLite, PostgreSQL and SQL Server stores encrypt; `-db memory` does not. User passwords and API tokens are hashed, not encrypted, and are unaffected. Scenario CSV files are not encrypted by this.

## Reporting

Report security issues privately to the repository owner, not in public issues.
