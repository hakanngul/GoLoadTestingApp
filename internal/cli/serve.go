package cli

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"google.golang.org/grpc"

	"github.com/hakanngul/GoLoadTestingApp/internal/allowlist"
	"github.com/hakanngul/GoLoadTestingApp/internal/api"
	"github.com/hakanngul/GoLoadTestingApp/internal/appconfig"
	"github.com/hakanngul/GoLoadTestingApp/internal/authprofile"
	"github.com/hakanngul/GoLoadTestingApp/internal/cluster"
	"github.com/hakanngul/GoLoadTestingApp/internal/environ"
	"github.com/hakanngul/GoLoadTestingApp/internal/mcpguide"
	"github.com/hakanngul/GoLoadTestingApp/internal/mcpserver"
	"github.com/hakanngul/GoLoadTestingApp/internal/model"
	"github.com/hakanngul/GoLoadTestingApp/internal/notify"
	"github.com/hakanngul/GoLoadTestingApp/internal/provision"
	"github.com/hakanngul/GoLoadTestingApp/internal/runner"
	"github.com/hakanngul/GoLoadTestingApp/internal/scheduler"
	"github.com/hakanngul/GoLoadTestingApp/internal/secret"
	"github.com/hakanngul/GoLoadTestingApp/internal/store"
	"github.com/hakanngul/GoLoadTestingApp/internal/suite"
	"github.com/hakanngul/GoLoadTestingApp/web"
)

// cmdServe runs the master: REST API, live stream, embedded UI and the
// run manager. Runs execute in-process until workers are connected.
func cmdServe(args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("serve", flag.ContinueOnError)
	flags.SetOutput(stderr)
	addr := flags.String("addr", envOr("GOLOAD_ADDR", ":8080"), "HTTP listen address")
	db := flags.String("db", envOr("GOLOAD_DB", defaultDB),
		`store: "sqlite:<path>" (or a path ending in .db), "postgres://user:password@host:5432/dbname" (PostgreSQL), "sqlserver://user:password@host:1433?database=dbname" (SQL Server), or "memory" for a throwaway in-memory store. Prefer the GOLOAD_DB environment variable for a URL with a password: flags show up in ps`)
	token := flags.String("token", os.Getenv("GOLOAD_TOKEN"), "require this bearer token on /api (empty = no auth)")
	registerDomainsFlag := flags.String("register-domains", os.Getenv("GOLOAD_REGISTER_DOMAINS"),
		`email domains allowed to create their own account, e.g. "example.com,corp.example"; "*" = anyone; empty (default) = closed, superadmins add users`)
	devCORS := flags.Bool("dev-cors", false, "allow the Vite dev server (localhost:5173) to call the API")
	allowTargets := flags.String("allow-targets", os.Getenv("GOLOAD_ALLOWED_TARGETS"),
		`target hosts runs may hit: "api.example.com,*.staging.example.com,10.0.0.0/8"; "*" allows all (development only)`)
	grpcAddr := flags.String("grpc-addr", envOr("GOLOAD_GRPC_ADDR", ":9090"), `gRPC listen address for workers ("" disables distributed mode)`)
	workerToken := flags.String("worker-token", os.Getenv("GOLOAD_WORKER_TOKEN"), "token workers must present (required when -grpc-addr is set)")
	retentionFlag := flags.String("retention", os.Getenv("GOLOAD_RETENTION"),
		`delete finished runs older than this, checked at start and hourly: e.g. 90d, 720h (min 1h; 0 or empty = keep forever). A test's baseline and latest run are always kept`)
	publicURL := flags.String("public-url", os.Getenv("GOLOAD_PUBLIC_URL"),
		`externally reachable base URL of this server (e.g. https://goload.example.com), used for links in notifications; empty = no links`)
	allowReset := flags.Bool("allow-reset", envBool("GOLOAD_ALLOW_RESET"),
		"allow the full data reset in Settings -> Data cleanup (env GOLOAD_ALLOW_RESET=1); off by default, for local development")
	mcpOn := flags.Bool("mcp", envBool("GOLOAD_MCP"), "serve an MCP (Streamable HTTP) endpoint at /mcp for remote AI agents; uses the caller's bearer token against the API (env GOLOAD_MCP)")
	mcpReadOnly := flags.Bool("mcp-read-only", false, "with -mcp: hide every MCP tool that changes anything")
	mcpMaxUsers := flags.Int("mcp-max-users", mcpserver.DefaultMaxUsers, "with -mcp: refuse runs with more virtual users")
	mcpMaxDuration := flags.Duration("mcp-max-duration", mcpserver.DefaultMaxDuration, "with -mcp: refuse runs that last longer")
	if err := flags.Parse(args); err != nil {
		return exitUsage
	}
	if *mcpOn && (*mcpMaxUsers < 1 || *mcpMaxDuration <= 0) {
		fmt.Fprintln(stderr, "serve: -mcp-max-users must be at least 1 and -mcp-max-duration positive")
		return exitUsage
	}
	retention, err := parseRetention(*retentionFlag)
	if err != nil {
		fmt.Fprintf(stderr, "serve: -retention: %v\n", err)
		return exitUsage
	}

	log := slog.New(slog.NewTextHandler(stderr, &slog.HandlerOptions{Level: slog.LevelInfo}))
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	spec, err := parseStoreSpec(*db)
	if err != nil {
		fmt.Fprintf(stderr, "serve: -db: %v\n", err)
		return exitUsage
	}
	st, err := openStore(ctx, spec)
	if err != nil {
		fmt.Fprintf(stderr, "store: %v\n", err)
		return exitUsage
	}
	defer st.Close()
	log.Info("store opened", "kind", spec.kind, "location", spec.describe())
	if n, err := st.MarkInterrupted(ctx, "master restarted while the run was active"); err != nil {
		log.Warn("mark interrupted runs", "error", err)
	} else if n > 0 {
		log.Info("marked interrupted runs", "count", n)
	}
	if err := syncCodeTests(ctx, st, log); err != nil {
		fmt.Fprintf(stderr, "serve: code scenarios: %v\n", err)
		return exitRun
	}
	// Secrets (webhook URLs) are encrypted at rest when GOLOAD_SECRET_KEY is
	// set; values stored earlier as plain text are encrypted once now.
	box, err := secret.FromEnvValue(os.Getenv(secret.KeyEnv))
	if err != nil {
		fmt.Fprintf(stderr, "serve: %v\n", err)
		return exitUsage
	}
	if se, ok := st.(store.SecretEncrypter); ok && box != nil {
		se.SetSecretBox(box)
		if n, err := se.EncryptSecrets(ctx); err != nil {
			fmt.Fprintf(stderr, "serve: encrypt stored secrets: %v\n", err)
			return exitRun
		} else if n > 0 {
			log.Info("encrypted stored secrets", "count", n)
		}
		log.Info("secret encryption is on: webhook URLs, Slack tokens and auth profile secrets are stored encrypted")
	} else if box == nil {
		log.Info("secret encryption is off: webhook URLs, Slack tokens and auth profile secrets are stored as plain text; set " + secret.KeyEnv + " (openssl rand -base64 32) to encrypt them")
	}

	if ns, ok := st.(store.NotificationStore); ok {
		if _, err := ns.ListNotificationChannels(ctx); errors.Is(err, secret.ErrNoKey) || errors.Is(err, secret.ErrWrongKey) {
			log.Error("stored webhook URLs are encrypted, but "+secret.KeyEnv+" is missing or wrong: notification channels are unavailable until the right key is set", "error", err)
		}
	}

	allow, err := allowlist.Parse(*allowTargets)
	if err != nil {
		fmt.Fprintf(stderr, "serve: %v\n", err)
		return exitUsage
	}
	pubURL, err := appconfig.ParsePublicURL(*publicURL)
	if err != nil {
		fmt.Fprintf(stderr, "serve: -public-url: %v\n", err)
		return exitUsage
	}
	// Retention, public URL and the allowlist can be changed while running
	// (Settings > General); what a superadmin saved there wins over the
	// flags and environment this process started with.
	live := appconfig.New(allow, retention, pubURL)
	if ss, ok := st.(store.SettingsStore); ok {
		rows, err := ss.ListSettings(ctx)
		if err != nil {
			fmt.Fprintf(stderr, "serve: load settings: %v\n", err)
			return exitRun
		}
		applied, warns := appconfig.ApplyStored(rows, live)
		for _, w := range warns {
			log.Warn("ignoring a stored setting", "problem", w)
		}
		if len(applied) > 0 {
			log.Info("settings saved in the UI override the flags / environment", "keys", strings.Join(applied, ","))
		}
	}
	switch cur := live.Allowlist(); {
	case cur.Empty():
		fmt.Fprintln(stderr, "serve: -allow-targets (or GOLOAD_ALLOWED_TARGETS) is required: list the hosts you own or have written permission to test; use \"*\" only for local development")
		return exitUsage
	case cur.AllowsAll():
		log.Warn("target allowlist is \"*\": runs may send load to any host")
	default:
		log.Info("target allowlist", "entries", cur.String())
	}
	{
		rctx, cancel := context.WithCancel(ctx)
		wait, err := startRetention(rctx, st, live, log)
		if err != nil {
			cancel()
			fmt.Fprintf(stderr, "serve: -retention: %v\n", err)
			return exitUsage
		}
		// Runs before st.Close (deferred earlier): stop pruning first.
		defer func() { cancel(); wait() }()
	}

	ropts := runner.Options{Store: st, Version: version, Logger: log, Allow: live.Check}
	// Every run starts in an environment (docs/environments-plan.md): the
	// one it names or the default, read from the settings at start.
	if ss, ok := st.(store.SettingsStore); ok {
		ropts.Environments = func(ctx context.Context) (model.EnvironmentConfig, error) { return environ.Load(ctx, ss) }
	}
	// Auth profiles: one shared, cached login per profile for every run,
	// suite and worker (docs/auth-profiles.md). Login URLs are vetted by
	// the same allowlist as targets.
	var profiles *authprofile.Provider
	if ps, ok := st.(store.AuthProfileStore); ok {
		profiles = authprofile.New(authprofile.Options{Store: ps, Allow: live.Check})
		ropts.AuthProfiles = profiles
	}
	// Notifications (Slack / webhook) when runs and suite runs finish. Every
	// built-in store keeps the channels.
	var notifier *notify.Notifier
	var onSuiteFinish func(model.SuiteRun)
	if ns, ok := st.(store.NotificationStore); ok {
		notifier = notify.New(notify.Options{Store: ns, PublicURLFunc: live.PublicURL, Logger: log, Report: api.RunReportHTML(st)})
		ropts.OnFinish = notifier.RunFinished
		onSuiteFinish = notifier.SuiteFinished
	}
	if *grpcAddr != "" {
		if *workerToken == "" {
			fmt.Fprintln(stderr, "serve: -worker-token (or GOLOAD_WORKER_TOKEN) is required with -grpc-addr; use -grpc-addr \"\" for single-node mode")
			return exitUsage
		}
		master := cluster.NewMaster(cluster.MasterOptions{Token: *workerToken, Logger: log})
		gs := grpc.NewServer()
		master.Register(gs)
		lis, err := net.Listen("tcp", *grpcAddr)
		if err != nil {
			fmt.Fprintf(stderr, "grpc listen: %v\n", err)
			return exitUsage
		}
		go func() {
			if err := gs.Serve(lis); err != nil {
				log.Error("grpc serve", "error", err)
			}
		}()
		// Not GracefulStop: worker streams never end on their own, so it
		// would wait forever and leave a half-dead master that workers stay
		// attached to. Active runs are already stopped by mgr.Shutdown
		// (deferred calls run after it); Stop drops the streams so workers
		// reconnect to the next master.
		defer gs.Stop()
		ropts.Dispatcher = master
		ropts.WorkerToken = *workerToken
		ropts.MasterAddr = os.Getenv("GOLOAD_MASTER_ADVERTISE_ADDR")
		prov, err := provisionerFromEnv(ctx, log)
		if err != nil {
			fmt.Fprintf(stderr, "provisioner: %v\n", err)
			return exitUsage
		}
		if prov != nil {
			ropts.Provisioner = prov
			go reapStaleWorkers(ctx, prov, log)
		}
		fmt.Fprintf(stdout, "worker coordinator listening on %s\n", *grpcAddr)
	}
	mgr := runner.NewManager(ropts)

	// Test suites run their tests through mgr too. Suite runs left active
	// by a previous process are recorded as error (like runs above).
	var suites *suite.Service
	if ss, ok := st.(suite.Store); ok {
		suites = suite.New(suite.Options{Store: ss, Runner: mgr, Logger: log, OnFinish: onSuiteFinish})
		if n, err := suites.Recover(ctx); err != nil {
			log.Warn("recover suite runs", "error", err)
		} else if n > 0 {
			log.Info("marked interrupted suite runs as error", "count", n)
		}
	}

	// The scheduler starts planned runs through mgr (same allowlist and
	// validation as the API) and start suite runs through suites for
	// suite schedules. Every built-in store supports schedules.
	var sched *scheduler.Scheduler
	schedDone := make(chan struct{})
	schedCtx, stopSched := context.WithCancel(context.Background())
	defer stopSched()
	if ss, ok := st.(scheduler.Store); ok {
		sched = scheduler.New(scheduler.Options{Store: ss, Runner: mgr, Suites: suiteStarterOrNil(suites), Logger: log})
		go func() { sched.Run(schedCtx); close(schedDone) }()
	} else {
		close(schedDone)
	}

	registerDomains, err := api.ParseRegisterDomains(*registerDomainsFlag)
	if err != nil {
		fmt.Fprintf(stderr, "serve: -register-domains (GOLOAD_REGISTER_DOMAINS): %v\n", err)
		return exitUsage
	}
	if *token != "" {
		switch {
		case len(registerDomains) == 0:
			log.Info("self sign-up is closed; superadmins add users in Settings → Users")
		case registerDomains[0] == "*":
			log.Warn("self sign-up is open to any email (GOLOAD_REGISTER_DOMAINS=*); anyone who reaches the UI can create a member account")
		default:
			log.Info("self sign-up is limited to email domains", "domains", strings.Join(registerDomains, ","))
		}
	}

	ui, err := fs.Sub(web.Dist, "dist")
	if err != nil {
		fmt.Fprintf(stderr, "ui: %v\n", err)
		return exitRun
	}
	// User accounts are active with auth: an empty user table gets the
	// first superadmin (GOLOAD_ADMIN_EMAIL / GOLOAD_ADMIN_PASSWORD). Without
	// a configured password a random one is generated and printed once to
	// stderr; a configured password is never printed.
	if *token != "" {
		email, password := os.Getenv("GOLOAD_ADMIN_EMAIL"), os.Getenv("GOLOAD_ADMIN_PASSWORD")
		generated := password == ""
		if generated {
			if password, err = api.GenerateSuperadminPassword(); err != nil {
				fmt.Fprintf(stderr, "serve: generate superadmin password: %v\n", err)
				return exitRun
			}
		}
		if email == "" {
			email = api.DefaultSuperadminEmail
		}
		created, err := api.EnsureDefaultSuperadmin(ctx, st, email, password)
		if err != nil {
			fmt.Fprintf(stderr, "serve: create the first superadmin (GOLOAD_ADMIN_EMAIL / GOLOAD_ADMIN_PASSWORD): %v\n", err)
			return exitUsage
		}
		switch {
		case created && generated:
			log.Warn("created the first superadmin with a generated password; sign in and change it, it is not shown again",
				"email", email)
			fmt.Fprintf(stderr, "\n  GoLoad first superadmin\n  email:    %s\n  password: %s\n  (set GOLOAD_ADMIN_PASSWORD to choose it; shown only once)\n\n", email, password)
		case created:
			log.Info("created the first superadmin from GOLOAD_ADMIN_EMAIL / GOLOAD_ADMIN_PASSWORD", "email", email)
		}
	}
	apiHandler := api.NewServer(api.Config{
		Store: st, Runner: mgr, UI: ui, Version: version,
		Logger: log, AuthToken: *token, RegisterDomains: registerDomains, DevCORS: *devCORS, Retention: live.Retention(), Runtime: live,
		AllowReset:   *allowReset,
		Scheduler:    schedulerOrNil(sched),
		Suites:       suitesOrNil(suites),
		Notifier:     notifierOrNil(notifier),
		AuthProfiles: authProfilesOrNil(profiles),
	})
	var handler http.Handler = apiHandler
	if *mcpOn {
		if *token == "" {
			log.Warn("MCP endpoint is open without auth: set -token (GOLOAD_TOKEN) so /mcp requires a bearer token")
		}
		mcpHandler := mcpserver.HTTPHandler(apiHandler, mcpserver.HTTPOptions{
			Version: version, ReadOnly: *mcpReadOnly, MaxUsers: *mcpMaxUsers, MaxDuration: *mcpMaxDuration,
			Guide: mcpguide.Guide(), CreateTestPrompt: mcpguide.CreateTestPrompt,
			AuthRequired: *token != "", Logger: log, PublicURLFunc: live.PublicURL,
		})
		handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == mcpserver.HTTPPath {
				mcpHandler.ServeHTTP(w, r)
				return
			}
			apiHandler.ServeHTTP(w, r)
		})
		log.Info("MCP endpoint enabled", "path", mcpserver.HTTPPath, "read_only", *mcpReadOnly,
			"max_users", *mcpMaxUsers, "max_duration", mcpMaxDuration.String())
	}
	srv := &http.Server{
		Addr:              *addr,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
	}

	errc := make(chan error, 1)
	go func() { errc <- srv.ListenAndServe() }()
	fmt.Fprintf(stdout, "goload %s listening on %s (store: %s)\n", version, *addr, spec.String())

	select {
	case err := <-errc:
		if !errors.Is(err, http.ErrServerClosed) {
			fmt.Fprintf(stderr, "http: %v\n", err)
			return exitRun
		}
	case <-ctx.Done():
	}
	// Restore default signal handling: a second Ctrl-C / SIGTERM kills the
	// process if graceful shutdown hangs.
	stop()

	log.Info("shutting down")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	// Stop scheduling first so no new run starts while runs are stopped.
	stopSched()
	select {
	case <-schedDone:
	case <-shutdownCtx.Done():
	}
	if suites != nil {
		if err := suites.Shutdown(shutdownCtx); err != nil {
			log.Warn("stop active suite runs", "error", err)
		}
	}
	if err := mgr.Shutdown(shutdownCtx); err != nil {
		log.Warn("stop active runs", "error", err)
	}
	if err := srv.Shutdown(shutdownCtx); err != nil {
		log.Warn("http shutdown", "error", err)
	}
	// Last: runs stopped above may still have notifications queued.
	if notifier != nil {
		notifier.Close(shutdownCtx)
	}
	return exitOK
}

// notifierOrNil keeps a nil *Notifier from becoming a non-nil
// api.NotificationSender interface value.
func notifierOrNil(n *notify.Notifier) api.NotificationSender {
	if n == nil {
		return nil
	}
	return n
}

// schedulerOrNil keeps a nil *Scheduler from becoming a non-nil
// api.Scheduler interface value.
func schedulerOrNil(s *scheduler.Scheduler) api.Scheduler {
	if s == nil {
		return nil
	}
	return s
}

// defaultDB is the -db default: a SQLite file in the working directory,
// so a plain `serve` keeps its data without any database server.
const defaultDB = "sqlite:./goload.db"

// storeSpec is a parsed -db value.
type storeSpec struct {
	kind string // "memory", "sqlite", "postgres" or "mssql"
	loc  string // sqlite: file path; postgres, mssql: the connection string (holds the password: never log it)
}

// parseStoreSpec interprets -db: "memory", "sqlite:<path>", a bare path
// ending in .db / .sqlite / .sqlite3, a "postgres://" / "postgresql://"
// URL, or a "sqlserver://" URL (SQL Server; "mssql://" is accepted too).
func parseStoreSpec(v string) (storeSpec, error) {
	v = strings.TrimSpace(v)
	lower := strings.ToLower(v)
	switch {
	case v == "":
		return storeSpec{}, errors.New(`empty; use "sqlite:<path>" or "memory"`)
	case lower == "memory":
		return storeSpec{kind: "memory"}, nil
	case strings.HasPrefix(lower, "postgres://"), strings.HasPrefix(lower, "postgresql://"):
		if u, err := url.Parse(v); err != nil || u.Hostname() == "" {
			return storeSpec{}, errors.New(`a PostgreSQL URL needs a host: postgres://user:password@host:5432/dbname`)
		}
		return storeSpec{kind: "postgres", loc: v}, nil
	case strings.HasPrefix(lower, "sqlserver://"), strings.HasPrefix(lower, "mssql://"):
		// The driver only knows the sqlserver scheme.
		v = "sqlserver://" + v[strings.Index(v, "://")+3:]
		u, err := url.Parse(v)
		if err != nil || u.Hostname() == "" {
			return storeSpec{}, errors.New(`a SQL Server URL needs a host: sqlserver://user:password@host:1433?database=dbname`)
		}
		if u.Query().Get("database") == "" {
			return storeSpec{}, errors.New(`a SQL Server URL needs the database: sqlserver://user:password@host:1433?database=dbname`)
		}
		return storeSpec{kind: "mssql", loc: v}, nil
	case strings.HasPrefix(lower, "sqlite://"):
		return sqliteSpec(v[len("sqlite://"):])
	case strings.HasPrefix(lower, "sqlite:"):
		return sqliteSpec(v[len("sqlite:"):])
	case strings.HasSuffix(lower, ".db"), strings.HasSuffix(lower, ".sqlite"), strings.HasSuffix(lower, ".sqlite3"):
		return sqliteSpec(v)
	default:
		return storeSpec{}, fmt.Errorf(`unrecognised store; use "sqlite:<path>", a path ending in .db, "postgres://user:password@host/dbname", "sqlserver://user:password@host:1433?database=dbname" or "memory"`)
	}
}

func sqliteSpec(path string) (storeSpec, error) {
	if path == "" {
		return storeSpec{}, errors.New(`"sqlite:" needs a file path, e.g. sqlite:./goload.db`)
	}
	return storeSpec{kind: "sqlite", loc: path}, nil
}

// describe is a log-safe location: the SQLite path.
func (s storeSpec) describe() string {
	switch s.kind {
	case "sqlite":
		if abs, err := filepath.Abs(s.loc); err == nil && s.loc != ":memory:" {
			return abs
		}
		return s.loc
	case "postgres":
		// Host and database only: the connection string holds the password.
		if u, err := url.Parse(s.loc); err == nil {
			return u.Host + u.Path
		}
		return "postgres"
	case "mssql":
		// Host and database only: the connection string holds the password.
		if u, err := url.Parse(s.loc); err == nil {
			return u.Host + "/" + u.Query().Get("database")
		}
		return "sqlserver"
	default:
		return "in-memory"
	}
}

// String is the store description printed on startup.
func (s storeSpec) String() string {
	switch s.kind {
	case "memory":
		return "memory (data is lost on exit)"
	case "postgres":
		return "postgres " + s.describe()
	case "mssql":
		return "sqlserver " + s.describe()
	default:
		return "sqlite " + s.describe()
	}
}

func openStore(ctx context.Context, spec storeSpec) (store.Store, error) {
	switch spec.kind {
	case "memory":
		return store.NewMemory(), nil
	case "postgres":
		return store.NewPostgres(ctx, spec.loc)
	case "mssql":
		return store.NewMSSQL(ctx, spec.loc)
	case "sqlite":
		if dir := filepath.Dir(spec.loc); spec.loc != ":memory:" {
			if err := os.MkdirAll(dir, 0o755); err != nil {
				return nil, fmt.Errorf("sqlite: create directory %s: %w", dir, err)
			}
		}
		return store.NewSQLite(ctx, spec.loc)
	default:
		return nil, fmt.Errorf("unsupported store kind %q", spec.kind)
	}
}

func envOr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

// envBool reports whether the variable is set to 1/true/yes/on.
func envBool(key string) bool {
	switch strings.ToLower(os.Getenv(key)) {
	case "1", "true", "yes", "on":
		return true
	}
	return false
}

// provisionerFromEnv builds the worker provisioner configured through
// GOLOAD_PROVISIONER (none | aws) and the GOLOAD_AWS_* variables.
func provisionerFromEnv(ctx context.Context, log *slog.Logger) (*provision.AWS, error) {
	switch v := envOr("GOLOAD_PROVISIONER", "none"); v {
	case "none":
		return nil, nil
	case "aws":
		if os.Getenv("GOLOAD_MASTER_ADVERTISE_ADDR") == "" {
			return nil, fmt.Errorf("GOLOAD_MASTER_ADVERTISE_ADDR is required with GOLOAD_PROVISIONER=aws")
		}
		return provision.NewAWS(ctx, provision.AWSConfig{
			Region:           os.Getenv("GOLOAD_AWS_REGION"),
			LaunchTemplateID: os.Getenv("GOLOAD_AWS_LAUNCH_TEMPLATE_ID"),
			SubnetIDs:        splitList(os.Getenv("GOLOAD_AWS_SUBNET_IDS")),
			InstanceTypes:    splitList(os.Getenv("GOLOAD_AWS_INSTANCE_TYPES")),
			MaxPrice:         os.Getenv("GOLOAD_AWS_MAX_PRICE"),
			SpotOnly:         os.Getenv("GOLOAD_AWS_SPOT_ONLY") == "true",
			WorkerImage:      os.Getenv("GOLOAD_WORKER_IMAGE"),
			Logger:           log,
		})
	default:
		return nil, fmt.Errorf("unknown GOLOAD_PROVISIONER %q (want none or aws)", v)
	}
}

// reapStaleWorkers terminates orphaned workers (e.g. left behind by a
// master crash) every 10 minutes. Workers older than the default 6h
// lifetime cap are considered stale.
func reapStaleWorkers(ctx context.Context, p *provision.AWS, log *slog.Logger) {
	t := time.NewTicker(10 * time.Minute)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			ids, err := p.TerminateStale(ctx, 6*time.Hour)
			if err != nil {
				log.Warn("terminate stale workers", "error", err)
			} else if len(ids) > 0 {
				log.Info("terminated stale workers", "count", len(ids))
			}
		}
	}
}

func splitList(s string) []string {
	var out []string
	for _, p := range strings.Split(s, ",") {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}

// suitesOrNil keeps a nil *suite.Service from becoming a non-nil
// api.Suites interface value.
func suitesOrNil(s *suite.Service) api.Suites {
	if s == nil {
		return nil
	}
	return s
}

// suiteStarterOrNil keeps a nil *suite.Service from becoming a non-nil
// scheduler.SuiteStarter interface value.
func suiteStarterOrNil(s *suite.Service) scheduler.SuiteStarter {
	if s == nil {
		return nil
	}
	return s
}

// authProfilesOrNil keeps a nil *authprofile.Provider a nil interface.
func authProfilesOrNil(p *authprofile.Provider) api.AuthProfileService {
	if p == nil {
		return nil
	}
	return p
}
