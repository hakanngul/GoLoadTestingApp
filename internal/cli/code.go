package cli

import (
	"context"
	"log/slog"

	"github.com/hakanngul/GoLoadTestingApp/internal/codescn"
	"github.com/hakanngul/GoLoadTestingApp/internal/model"
	"github.com/hakanngul/GoLoadTestingApp/internal/scenario"
	"github.com/hakanngul/GoLoadTestingApp/internal/store"
)

// loadScenario returns the registered code scenario named arg, else loads arg
// as a YAML file. A name wins over a file of the same name (a binary is often
// called like its scenario); write ./name to force the file.
func loadScenario(arg string) (*scenario.Scenario, error) {
	if c, ok := codescn.Lookup(arg); ok {
		return scenario.Parse([]byte(c.YAML))
	}
	return scenario.LoadFile(arg)
}

// syncCodeTests creates a test for every code scenario that has none yet, so
// that it shows up in the UI. Existing tests keep the user's edits.
func syncCodeTests(ctx context.Context, st store.Store, log *slog.Logger) error {
	all := codescn.All()
	if len(all) == 0 {
		return nil
	}
	tests, err := st.ListTests(ctx)
	if err != nil {
		return err
	}
	have := map[string]bool{}
	for _, t := range tests {
		if sc, err := scenario.Parse([]byte(t.YAML)); err == nil {
			have[sc.Code] = true
		}
	}
	for _, c := range all {
		if have[c.Name] {
			continue
		}
		if _, err := st.CreateTest(ctx, model.Test{Name: c.Name, YAML: c.YAML}); err != nil {
			return err
		}
		log.Info("added a test for a code scenario", "scenario", c.Name)
	}
	return nil
}
