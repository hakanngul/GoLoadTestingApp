package store

import (
	"errors"
	"testing"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
)

func testDeleteSuiteRun(t *testing.T, s Store) {
	ss := suiteStore(t, s)
	c := ctx(t)
	a := mustTest(t, s, "del-run-a")
	su, err := ss.CreateSuite(c, model.Suite{Name: "s", Mode: model.SuiteSequential,
		Items: []model.SuiteItem{{TestID: a.ID}}})
	if err != nil {
		t.Fatal(err)
	}
	run, err := s.CreateRun(c, model.Run{TestID: a.ID, Status: model.RunPassed, StartedAt: base})
	if err != nil {
		t.Fatal(err)
	}
	mk := func() model.SuiteRun {
		r, err := ss.CreateSuiteRun(c, model.SuiteRun{SuiteID: su.ID, SuiteName: "s", Status: model.RunPassed,
			Mode: model.SuiteSequential, StartedAt: base, FinishedAt: tp(base),
			Items: []model.SuiteRunItem{{TestID: a.ID, RunID: run.ID}}})
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	r1, r2 := mk(), mk()

	if err := ss.DeleteSuiteRun(c, r1.ID); err != nil {
		t.Fatalf("DeleteSuiteRun: %v", err)
	}
	if _, err := ss.GetSuiteRun(c, r1.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("get deleted: %v", err)
	}
	if _, err := ss.GetSuiteRun(c, r2.ID); err != nil {
		t.Fatalf("other suite run: %v", err)
	}
	// The test run the suite run started and the suite stay.
	if _, err := s.GetRun(c, run.ID); err != nil {
		t.Fatalf("test run after suite run delete: %v", err)
	}
	if _, err := ss.GetSuite(c, su.ID); err != nil {
		t.Fatalf("suite after suite run delete: %v", err)
	}
	for _, id := range []string{r1.ID, missingID, "nope"} {
		if err := ss.DeleteSuiteRun(c, id); !errors.Is(err, ErrNotFound) {
			t.Fatalf("delete %q: %v", id, err)
		}
	}
}

func testMaintenance(t *testing.T, s Store) {
	m, ok := s.(Maintenance)
	if !ok {
		t.Fatalf("%T does not implement Maintenance", s)
	}
	c := ctx(t)
	switch m.Kind() {
	case KindSQLite, KindPostgres, KindSQLServer, KindMemory:
	default:
		t.Fatalf("Kind = %q", m.Kind())
	}
	n, known, err := m.DatabaseSize(c)
	if err != nil {
		t.Fatalf("DatabaseSize: %v", err)
	}
	if known && n <= 0 {
		t.Fatalf("DatabaseSize = %d, known", n)
	}
	if !known && n != 0 {
		t.Fatalf("DatabaseSize = %d, unknown", n)
	}
	if _, err := m.Reclaim(c); err != nil {
		t.Fatalf("Reclaim: %v", err)
	}
	// Still usable after a reclaim.
	mustTest(t, s, "after-reclaim")
}
