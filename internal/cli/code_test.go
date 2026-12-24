package cli

import (
	"log/slog"
	"os"
	"testing"

	"github.com/hakanngul/GoLoadTestingApp/internal/codescn"
	"github.com/hakanngul/GoLoadTestingApp/internal/store"
)

// A binary is often named like its scenario: "./shop run shop" must run the
// scenario, not read the binary as YAML.
func TestScenarioNameWinsOverFile(t *testing.T) {
	err := codescn.Register(codescn.Scenario{Name: "cli-shop",
		YAML: "name: cli-shop\ncode: cli-shop\ntarget: {base_url: \"http://localhost\"}\nload: {stages: [{duration: 1s, target: 1}]}\n"})
	if err != nil {
		t.Fatal(err)
	}
	t.Chdir(t.TempDir())
	if err := os.WriteFile("cli-shop", []byte("\x00\x01"), 0o600); err != nil {
		t.Fatal(err)
	}
	sc, done, err := loadScenario("cli-shop")
	defer done()
	if err != nil || sc.Code != "cli-shop" {
		t.Fatalf("got %+v, %v", sc, err)
	}
}

func TestEmbeddedCSVReachesRunsAndStore(t *testing.T) {
	err := codescn.Register(codescn.Scenario{Name: "cli-csv", DataName: "u.csv", Data: []byte("user\nann\n"),
		YAML: "name: cli-csv\ncode: cli-csv\ndata: {file: u.csv}\ntarget: {base_url: \"http://localhost\"}\nload: {stages: [{duration: 1s, target: 1}]}\n"})
	if err != nil {
		t.Fatal(err)
	}
	sc, done, err := loadScenario("cli-csv")
	if err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(sc.Data.File); err != nil || string(b) != "user\nann\n" {
		t.Errorf("data file: %q, %v", b, err)
	}
	done()

	st := store.NewMemory()
	for range 2 { // a restart must not duplicate the test
		if err := syncCodeTests(t.Context(), st, slog.New(slog.DiscardHandler)); err != nil {
			t.Fatal(err)
		}
	}
	tests, _ := st.ListTests(t.Context())
	n := 0
	for _, test := range tests {
		if test.Name == "cli-csv" {
			n++
			if b, err := st.GetFile(t.Context(), test.ID, "u.csv"); err != nil || string(b) != "user\nann\n" {
				t.Errorf("stored file: %q, %v", b, err)
			}
		}
	}
	if n != 1 {
		t.Errorf("%d tests", n)
	}
}
