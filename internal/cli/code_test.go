package cli

import (
	"os"
	"testing"

	"github.com/hakanngul/GoLoadTestingApp/internal/codescn"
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
	sc, err := loadScenario("cli-shop")
	if err != nil || sc.Code != "cli-shop" {
		t.Fatalf("got %+v, %v", sc, err)
	}
}
