BIN     := bin/goloadtest
PKG     := ./...
VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)

.PHONY: all build ui run serve serve-cluster worker test fmt vet tidy clean

all: fmt vet test build

ui:
	cd web && pnpm install --frozen-lockfile && pnpm build

build: ui
	go build -ldflags "-X main.version=$(VERSION)" -o $(BIN) ./cmd/goloadtest

run:
	go run ./cmd/goloadtest

# Local UI on http://localhost:8080: data persists in ./goload.db (SQLite),
# single node, any target allowed. For development only.
# GOLOAD_DB=memory for a throwaway store.
# GOLOAD_RETENTION=90d deletes finished runs older than 90 days (default: keep forever).
# Auth and MCP are on by default: GOLOAD_TOKEN wins when set; otherwise a random
# token is generated once into $(GOLOAD_TOKEN_FILE) (git/docker-ignored, mode
# 600) and reused on every start. Sign in to the UI with it; it is also the
# master token for API tokens and the MCP endpoint (/mcp).
# GOLOAD_MCP=0 turns the MCP endpoint off.
# Secrets in the database (auth profile passwords, webhook URLs, Slack token)
# are encrypted with GOLOAD_SECRET_KEY: when it is not set, the key is read
# from $(GOLOAD_SECRET_FILE) (generated once if missing; git/docker-ignored,
# mode 600). Back this file up apart from the database: without it the
# encrypted values cannot be read.
GOLOAD_DB ?= sqlite:./goload.db
GOLOAD_RETENTION ?= 0
GOLOAD_MCP ?= 1
# Local development allows the full reset in Settings -> Data cleanup; production defaults to off.
GOLOAD_ALLOW_RESET ?= 1
# Local development keeps self sign-up open; production defaults to closed.
GOLOAD_REGISTER_DOMAINS ?= *
GOLOAD_TOKEN_FILE ?= .env.goload-token
GOLOAD_SECRET_FILE ?= .env.goload-secret

GOLOAD_WORKER_TOKEN_FILE ?= .env.goload-worker-token
# make worker: master gRPC address and optional worker name.
MASTER ?= 127.0.0.1:9090
WORKER_ID ?=

# Shell prelude shared by serve and serve-cluster: exports GOLOAD_TOKEN and
# GOLOAD_SECRET_KEY, from the environment or from their files.
define LOCAL_SECRETS
if [ -z "$$GOLOAD_TOKEN" ]; then \
	if [ ! -s '$(GOLOAD_TOKEN_FILE)' ]; then \
		(umask 077 && openssl rand -hex 24 > '$(GOLOAD_TOKEN_FILE)') || exit 1; \
		echo "goload: generated a local token in $(GOLOAD_TOKEN_FILE): $$(cat '$(GOLOAD_TOKEN_FILE)')"; \
	else \
		echo "goload: using the token in $(GOLOAD_TOKEN_FILE) (cat $(GOLOAD_TOKEN_FILE) to sign in)"; \
	fi; \
	GOLOAD_TOKEN="$$(cat '$(GOLOAD_TOKEN_FILE)')"; export GOLOAD_TOKEN; \
fi; \
if [ -z "$$GOLOAD_SECRET_KEY" ]; then \
	if [ ! -s '$(GOLOAD_SECRET_FILE)' ]; then \
		(umask 077 && openssl rand -base64 32 > '$(GOLOAD_SECRET_FILE)') || exit 1; \
		echo "goload: generated a secret key in $(GOLOAD_SECRET_FILE); back it up apart from the database"; \
	else \
		echo "goload: using the secret key in $(GOLOAD_SECRET_FILE)"; \
	fi; \
	GOLOAD_SECRET_KEY="$$(cat '$(GOLOAD_SECRET_FILE)')"; export GOLOAD_SECRET_KEY; \
fi
endef

# Shell prelude: exports GOLOAD_WORKER_TOKEN from the environment or from
# $(GOLOAD_WORKER_TOKEN_FILE) (generated once; git/docker-ignored, mode 600).
define WORKER_SECRET
if [ -z "$$GOLOAD_WORKER_TOKEN" ]; then \
	if [ ! -s '$(GOLOAD_WORKER_TOKEN_FILE)' ]; then \
		(umask 077 && openssl rand -hex 32 > '$(GOLOAD_WORKER_TOKEN_FILE)') || exit 1; \
		echo "goload: generated a worker token in $(GOLOAD_WORKER_TOKEN_FILE)"; \
	fi; \
	GOLOAD_WORKER_TOKEN="$$(cat '$(GOLOAD_WORKER_TOKEN_FILE)')"; export GOLOAD_WORKER_TOKEN; \
fi
endef

LOCAL_ENV = GOLOAD_ALLOWED_TARGETS='*' GOLOAD_DB='$(GOLOAD_DB)' GOLOAD_RETENTION='$(GOLOAD_RETENTION)' GOLOAD_MCP='$(GOLOAD_MCP)' GOLOAD_REGISTER_DOMAINS='$(GOLOAD_REGISTER_DOMAINS)' GOLOAD_ALLOW_RESET='$(GOLOAD_ALLOW_RESET)'

# Single node: no workers accepted, load runs inside the master.
serve: build
	@$(LOCAL_SECRETS); \
	$(LOCAL_ENV) exec ./$(BIN) serve -grpc-addr ""

# Same as serve, plus the worker port :9090. Start workers with `make worker`
# (same machine) or copy $(GOLOAD_WORKER_TOKEN_FILE) to the worker hosts.
serve-cluster: build
	@$(LOCAL_SECRETS); \
	$(WORKER_SECRET); \
	echo "goload: accepting workers on :9090 (token in $(GOLOAD_WORKER_TOKEN_FILE))"; \
	$(LOCAL_ENV) exec ./$(BIN) serve -grpc-addr :9090

# One worker for a local serve-cluster: make worker [MASTER=host:9090] [WORKER_ID=w1]
worker:
	@test -x $(BIN) || $(MAKE) build
	@$(WORKER_SECRET); \
	exec ./$(BIN) worker -master '$(MASTER)' $(if $(WORKER_ID),-id '$(WORKER_ID)')

test:
	go test -race -count=1 $(PKG)

fmt:
	gofmt -s -w .

vet:
	go vet $(PKG)

tidy:
	go mod tidy

clean:
	rm -rf bin web/dist

# Regenerate gRPC code. Needs protoc + protoc-gen-go + protoc-gen-go-grpc on PATH.
.PHONY: proto
proto:
	protoc -I proto --go_out=. --go_opt=module=github.com/hakanngul/GoLoadTestingApp \
		--go-grpc_out=. --go-grpc_opt=module=github.com/hakanngul/GoLoadTestingApp proto/cluster.proto
