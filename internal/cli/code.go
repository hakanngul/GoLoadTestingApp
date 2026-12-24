package cli

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"path/filepath"

	"github.com/hakanngul/GoLoadTestingApp/internal/codescn"
	"github.com/hakanngul/GoLoadTestingApp/internal/model"
	"github.com/hakanngul/GoLoadTestingApp/internal/scenario"
	"github.com/hakanngul/GoLoadTestingApp/internal/store"
)

// loadScenario returns the registered code scenario named arg, else loads arg
// as a YAML file. A name wins over a file of the same name (a binary is often
// called like its scenario); write ./name to force the file. Call done when
// the scenario's data file is no longer needed.
func loadScenario(arg string) (sc *scenario.Scenario, done func(), err error) {
	c, ok := codescn.Lookup(arg)
	if !ok {
		sc, err = scenario.LoadFile(arg)
		return sc, func() {}, err
	}
	if sc, err = scenario.Parse([]byte(c.YAML)); err != nil || c.DataName == "" {
		return sc, func() {}, err
	}
	// The embedded CSV is read like any data file.
	dir, err := os.MkdirTemp("", "goload-data-*")
	if err != nil {
		return nil, func() {}, err
	}
	done = func() { os.RemoveAll(dir) }
	sc.Data.File = filepath.Join(dir, c.DataName)
	if err := os.WriteFile(sc.Data.File, c.Data, 0o600); err != nil {
		done()
		return nil, func() {}, err
	}
	return sc, done, nil
}

// syncCodeTests creates a test for every code scenario that has none yet, so
// that it shows up in the UI, and attaches its CSV file where missing.
// Existing tests and files keep the user's edits.
func syncCodeTests(ctx context.Context, st store.Store, log *slog.Logger) error {
	all := codescn.All()
	if len(all) == 0 {
		return nil
	}
	tests, err := st.ListTests(ctx)
	if err != nil {
		return err
	}
	have := map[string][]string{} // scenario name -> test ids
	for _, t := range tests {
		if sc, err := scenario.Parse([]byte(t.YAML)); err == nil && sc.Code != "" {
			have[sc.Code] = append(have[sc.Code], t.ID)
		}
	}
	for _, c := range all {
		ids := have[c.Name]
		if len(ids) == 0 {
			t, err := st.CreateTest(ctx, model.Test{Name: c.Name, YAML: c.YAML})
			if err != nil {
				return err
			}
			ids = []string{t.ID}
			log.Info("added a test for a code scenario", "scenario", c.Name)
		}
		if c.DataName == "" {
			continue
		}
		for _, id := range ids {
			_, err := st.GetFile(ctx, id, c.DataName)
			if errors.Is(err, store.ErrNotFound) {
				err = st.PutFile(ctx, id, c.DataName, c.Data)
			}
			if err != nil {
				return err
			}
		}
	}
	return nil
}
