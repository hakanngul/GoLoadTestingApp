package main

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
)

func TestParseStoreSpec(t *testing.T) {
	cases := []struct {
		in, kind, loc string
	}{
		{"memory", "memory", ""},
		{"MEMORY", "memory", ""},
		{defaultDB, "sqlite", "./goload.db"},
		{"sqlite:/data/goload.db", "sqlite", "/data/goload.db"},
		{"sqlite:///data/goload.db", "sqlite", "/data/goload.db"},
		{"sqlite::memory:", "sqlite", ":memory:"},
		{"./x.db", "sqlite", "./x.db"},
		{"/var/lib/goload/state.sqlite3", "sqlite", "/var/lib/goload/state.sqlite3"},
		{"postgres://u:p@db.example.com:5432/goload", "postgres", "postgres://u:p@db.example.com:5432/goload"},
		{"postgresql://u@localhost/goload?sslmode=disable", "postgres", "postgresql://u@localhost/goload?sslmode=disable"},
		{"POSTGRES://u:p@db/goload", "postgres", "POSTGRES://u:p@db/goload"},
		{"sqlserver://sa:p@db.example.com:1433?database=goload", "mssql", "sqlserver://sa:p@db.example.com:1433?database=goload"},
		{"mssql://sa:p@db.example.com?database=goload&encrypt=true", "mssql", "sqlserver://sa:p@db.example.com?database=goload&encrypt=true"},
		{"SQLSERVER://sa:p@db?database=goload", "mssql", "sqlserver://sa:p@db?database=goload"},
	}
	for _, c := range cases {
		got, err := parseStoreSpec(c.in)
		if err != nil {
			t.Errorf("parseStoreSpec(%q): %v", c.in, err)
			continue
		}
		if got.kind != c.kind || got.loc != c.loc {
			t.Errorf("parseStoreSpec(%q) = %+v, want %s %q", c.in, got, c.kind, c.loc)
		}
	}
	for _, bad := range []string{"", "sqlite:", "mysql://x", "goload", "postgres://", "postgres:///goload",
		"sqlserver://", "sqlserver://sa:p@db:1433", "sqlserver:///?database=goload"} {
		if _, err := parseStoreSpec(bad); err == nil {
			t.Errorf("parseStoreSpec(%q) accepted", bad)
		}
	}
}

func TestOpenStoreSQLiteCreatesDir(t *testing.T) {
	path := filepath.Join(t.TempDir(), "nested", "dir", "goload.db")
	spec, err := parseStoreSpec("sqlite:" + path)
	if err != nil {
		t.Fatal(err)
	}
	st, err := openStore(context.Background(), spec)
	if err != nil {
		t.Fatal(err)
	}
	st.Close()
}

// The connection string holds the password; what is logged and printed must
// not.
func TestPostgresSpecNeverShowsThePassword(t *testing.T) {
	spec, err := parseStoreSpec("postgres://goload:s3cr3t-pw@db.example.com:5432/goload?sslmode=require")
	if err != nil {
		t.Fatal(err)
	}
	for _, shown := range []string{spec.describe(), spec.String()} {
		if strings.Contains(shown, "s3cr3t-pw") || strings.Contains(shown, "goload:") || !strings.Contains(shown, "db.example.com:5432/goload") {
			t.Fatalf("shown = %q", shown)
		}
	}
}

func TestMSSQLSpecNeverShowsThePassword(t *testing.T) {
	spec, err := parseStoreSpec("sqlserver://sa:s3cr3t-pw@db.example.com:1433?database=goload&encrypt=true")
	if err != nil {
		t.Fatal(err)
	}
	for _, shown := range []string{spec.describe(), spec.String()} {
		if strings.Contains(shown, "s3cr3t-pw") || strings.Contains(shown, "sa:") || !strings.Contains(shown, "db.example.com:1433/goload") {
			t.Fatalf("shown = %q", shown)
		}
	}
}
