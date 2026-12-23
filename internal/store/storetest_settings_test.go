package store

import (
	"testing"
	"time"
)

func testSettings(t *testing.T, s Store) {
	ss, ok := s.(SettingsStore)
	if !ok {
		t.Fatalf("%T does not implement SettingsStore", s)
	}
	c := ctx(t)

	list, err := ss.ListSettings(c)
	if err != nil || list == nil || len(list) != 0 {
		t.Fatalf("empty list = %v, %v; want empty non-nil", list, err)
	}
	if err := ss.SetSettings(c, "nobody", nil); err != nil {
		t.Fatalf("SetSettings(nil): %v", err)
	}

	if err := ss.SetSettings(c, "admin@x", map[string]string{"b.key": "two", "a.key": "one"}); err != nil {
		t.Fatalf("SetSettings: %v", err)
	}
	list, err = ss.ListSettings(c)
	if err != nil || len(list) != 2 {
		t.Fatalf("list = %+v, %v", list, err)
	}
	if list[0].Key != "a.key" || list[0].Value != "one" || list[1].Key != "b.key" || list[1].Value != "two" {
		t.Fatalf("not ordered by key / wrong values: %+v", list)
	}
	first := list[0]
	if first.UpdatedBy != "admin@x" || first.UpdatedAt.IsZero() || time.Since(first.UpdatedAt) > time.Minute {
		t.Fatalf("stamp = %v by %q", first.UpdatedAt, first.UpdatedBy)
	}

	// Upsert replaces the value and the stamp; other keys are untouched.
	if err := ss.SetSettings(c, "other@x", map[string]string{"a.key": "uno"}); err != nil {
		t.Fatalf("SetSettings upsert: %v", err)
	}
	list, _ = ss.ListSettings(c)
	if len(list) != 2 || list[0].Value != "uno" || list[0].UpdatedBy != "other@x" || list[1].Value != "two" || list[1].UpdatedBy != "admin@x" {
		t.Fatalf("after upsert = %+v", list)
	}
}
