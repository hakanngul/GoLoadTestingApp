package store

import (
	"context"
	"database/sql"
	"errors"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
	"github.com/hakanngul/GoLoadTestingApp/internal/secret"
)

// testMSSQLDSNEnv names the environment variable holding a SQL Server
// connection string (any database the login may CREATE DATABASE from, e.g.
// sqlserver://sa:pw@localhost:1433?database=master) for the SQL Server
// conformance tests; they are skipped when it is unset.
const testMSSQLDSNEnv = "GOLOAD_TEST_MSSQL_DSN"

// mssqlTables lists every table, children first, for wiping between
// subtests.
var mssqlTables = []string{
	"auth_profiles", "audit_log", "settings", "user_sessions", "api_tokens", "users", "notification_channels",
	"schedules", "suite_runs", "suites", "run_errors", "run_metrics", "runs", "test_files", "tests",
}

// mssqlTestDatabase creates a fresh, randomly named database for one test
// and drops it when the test ends. It returns a DSN pointing at it.
func mssqlTestDatabase(t *testing.T) string {
	t.Helper()
	base := os.Getenv(testMSSQLDSNEnv)
	if base == "" {
		t.Skipf("%s not set; skipping SQL Server tests", testMSSQLDSNEnv)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()
	admin, err := sql.Open("sqlserver", base)
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close()
	// A server that is still starting needs a while.
	for {
		err := admin.PingContext(ctx)
		if err == nil {
			break
		}
		if ctx.Err() != nil {
			t.Fatalf("SQL Server not reachable: %v", err)
		}
		time.Sleep(2 * time.Second)
	}
	name := "goload_test_" + strings.ReplaceAll(newID(), "-", "")
	if _, err := admin.ExecContext(ctx, "CREATE DATABASE "+name); err != nil {
		t.Fatalf("create database: %v", err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		defer cancel()
		db, err := sql.Open("sqlserver", base)
		if err != nil {
			t.Errorf("cleanup open: %v", err)
			return
		}
		defer db.Close()
		if _, err := db.ExecContext(ctx, "ALTER DATABASE "+name+" SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE "+name); err != nil {
			t.Errorf("drop database: %v", err)
		}
	})
	u, err := url.Parse(base)
	if err != nil {
		t.Fatal(err)
	}
	q := u.Query()
	q.Set("database", name)
	u.RawQuery = q.Encode()
	return u.String()
}

// newMSSQLTestStore opens a store on dsn and empties every table, so each
// subtest of the conformance suite starts from an empty store.
func newMSSQLTestStore(t *testing.T, dsn string) *MSSQL {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	s, err := NewMSSQL(ctx, dsn)
	if err != nil {
		t.Fatalf("NewMSSQL: %v", err)
	}
	t.Cleanup(s.Close)
	for _, tbl := range mssqlTables {
		if _, err := s.db.ExecContext(ctx, "DELETE FROM "+tbl); err != nil {
			t.Fatalf("wipe %s: %v", tbl, err)
		}
	}
	return s
}

func TestMSSQL(t *testing.T) {
	dsn := mssqlTestDatabase(t)
	runStoreSuite(t, func(t *testing.T) Store { return newMSSQLTestStore(t, dsn) })
}

// TestMSSQLMigrations checks that migrations are recorded, idempotent on
// reopen, and safe when several masters open the same database at once.
func TestMSSQLMigrations(t *testing.T) {
	dsn := mssqlTestDatabase(t)
	ctx := context.Background()
	var wg sync.WaitGroup
	errs := make(chan error, 4)
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			s, err := NewMSSQL(ctx, dsn)
			if err != nil {
				errs <- err
				return
			}
			s.Close()
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatalf("concurrent open: %v", err)
	}

	s := newMSSQLTestStore(t, dsn)
	if _, err := s.CreateTest(ctx, model.Test{Name: "kept"}); err != nil {
		t.Fatal(err)
	}
	migs, err := loadMigrationsFrom(mssqlMigrationFS, "migrations_mssql")
	if err != nil {
		t.Fatal(err)
	}
	again, err := NewMSSQL(ctx, dsn)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer again.Close()
	var n, maxV int
	if err := again.db.QueryRowContext(ctx, "SELECT count(*), max(version) FROM schema_migrations").Scan(&n, &maxV); err != nil {
		t.Fatal(err)
	}
	if n != len(migs) || maxV != migs[len(migs)-1].version {
		t.Fatalf("schema_migrations: %d rows, max %d; want %d rows", n, maxV, len(migs))
	}
	if ts, err := again.ListTests(ctx); err != nil || len(ts) != 1 {
		t.Fatalf("data lost after reopen: %v %v", ts, err)
	}
}

// TestMSSQLCaseRules checks the collation choices: test names are unique
// exactly (as on SQLite), e-mail addresses ignoring case.
func TestMSSQLCaseRules(t *testing.T) {
	s := newMSSQLTestStore(t, mssqlTestDatabase(t))
	ctx := context.Background()
	if _, err := s.CreateTest(ctx, model.Test{Name: "Checkout"}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateTest(ctx, model.Test{Name: "checkout"}); err != nil {
		t.Fatalf("names differing in case must both be allowed: %v", err)
	}
	if _, err := s.CreateTest(ctx, model.Test{Name: "Checkout"}); !errors.Is(err, ErrConflict) {
		t.Fatalf("duplicate name: %v, want ErrConflict", err)
	}
	u := model.User{FullName: "A", Email: "a@example.com", Role: model.RoleMember}
	if _, err := s.CreateUser(ctx, u, UserSecrets{PasswordHash: "x"}); err != nil {
		t.Fatal(err)
	}
	u.Email = "A@Example.COM"
	if _, err := s.CreateUser(ctx, u, UserSecrets{PasswordHash: "x"}); !errors.Is(err, ErrConflict) {
		t.Fatalf("e-mail differing only in case: %v, want ErrConflict", err)
	}
	if got, _, err := s.UserByEmail(ctx, "A@EXAMPLE.com"); err != nil || got.Email != "a@example.com" {
		t.Fatalf("UserByEmail ignoring case = %+v, %v", got, err)
	}
}

// TestMSSQLEncryptsNotificationURLs mirrors the SQLite secrets test.
func TestMSSQLEncryptsNotificationURLs(t *testing.T) {
	s := newMSSQLTestStore(t, mssqlTestDatabase(t))
	ctx := context.Background()
	mk := func(url string) model.NotificationChannel {
		return model.NotificationChannel{Name: "n", Kind: model.NotifySlack, URL: url, Events: []string{model.EventRunFinished}, Enabled: true}
	}
	raw := func() []string {
		rows, err := s.db.QueryContext(ctx, `SELECT url FROM notification_channels ORDER BY created_at, id`)
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		var out []string
		for rows.Next() {
			var u string
			if err := rows.Scan(&u); err != nil {
				t.Fatal(err)
			}
			out = append(out, u)
		}
		return out
	}
	const hook1, hook2 = "https://hooks.slack.com/services/T0/B0/plain-one", "https://hooks.slack.com/services/T0/B0/sealed-two"
	if _, err := s.CreateNotificationChannel(ctx, mk(hook1)); err != nil {
		t.Fatal(err)
	}
	s.SetSecretBox(testBox(t, 1))
	got, err := s.CreateNotificationChannel(ctx, mk(hook2))
	if err != nil || got.URL != hook2 {
		t.Fatalf("Create returned %q, %v", got.URL, err)
	}
	if r := raw(); len(r) != 2 || r[0] != hook1 || !secret.IsEncrypted(r[1]) || strings.Contains(r[1], "sealed-two") {
		t.Fatalf("raw = %v", r)
	}
	if n, err := s.EncryptSecrets(ctx); err != nil || n != 1 {
		t.Fatalf("EncryptSecrets = %d, %v; want 1", n, err)
	}
	if n, _ := s.EncryptSecrets(ctx); n != 0 {
		t.Fatalf("second EncryptSecrets = %d", n)
	}
	list, err := s.ListNotificationChannels(ctx)
	if err != nil || len(list) != 2 || list[0].URL != hook1 || list[1].URL != hook2 {
		t.Fatalf("list = %+v, %v", list, err)
	}
	s.SetSecretBox(nil)
	if _, err := s.ListNotificationChannels(ctx); !errors.Is(err, secret.ErrNoKey) {
		t.Fatalf("list without key: %v", err)
	}
	s.SetSecretBox(testBox(t, 2))
	if _, err := s.ListNotificationChannels(ctx); !errors.Is(err, secret.ErrWrongKey) {
		t.Fatalf("list with a wrong key: %v", err)
	}
}

// The script splitter runs without a server.
func TestSplitMSSQLBatches(t *testing.T) {
	got := splitMSSQLBatches("-- header\nCREATE TABLE a (x INT);\nGO\n  go  \n-- only a comment\nGO\nCREATE TABLE b (y INT);\nCREATE INDEX b_y ON b (y);\n")
	if len(got) != 2 || !strings.Contains(got[0], "TABLE a") || !strings.Contains(got[1], "TABLE b") || !strings.Contains(got[1], "INDEX b_y") {
		t.Fatalf("batches = %q", got)
	}
	// "GO" inside a line is not a separator.
	if got := splitMSSQLBatches("SELECT 'GO' AS x; -- GO\n"); len(got) != 1 {
		t.Fatalf("batches = %q", got)
	}
	migs, err := loadMigrationsFrom(mssqlMigrationFS, "migrations_mssql")
	if err != nil || len(migs) == 0 {
		t.Fatalf("migrations: %v, %v", migs, err)
	}
	if n := len(splitMSSQLBatches(migs[0].sql)); n < 10 {
		t.Fatalf("0001 splits into %d batches; want one per table group", n)
	}
}
