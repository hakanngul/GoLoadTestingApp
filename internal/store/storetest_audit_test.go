package store

import (
	"fmt"
	"testing"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
)

func testAudit(t *testing.T, s Store) {
	as, ok := s.(AuditStore)
	if !ok {
		t.Fatalf("%T does not implement AuditStore", s)
	}
	c := ctx(t)

	list, err := as.ListAudit(c, 0, 0)
	if err != nil || list == nil || len(list) != 0 {
		t.Fatalf("empty list = %v, %v; want empty non-nil", list, err)
	}
	for i := 0; i < 5; i++ {
		e := model.AuditEntry{ID: "ignored", Actor: "admin@x", Action: model.AuditSettingChanged,
			Target: fmt.Sprintf("key%d", i), Detail: fmt.Sprintf("a -> b%d", i)}
		if err := as.AppendAudit(c, e); err != nil {
			t.Fatalf("AppendAudit: %v", err)
		}
	}
	list, err = as.ListAudit(c, 0, 0)
	if err != nil || len(list) != 5 {
		t.Fatalf("list = %d entries, %v", len(list), err)
	}
	if list[0].Target != "key4" || list[4].Target != "key0" {
		t.Fatalf("not newest first: %q ... %q", list[0].Target, list[4].Target)
	}
	if !isUUID(list[0].ID) || list[0].ID == "ignored" || list[0].At.IsZero() ||
		list[0].Actor != "admin@x" || list[0].Action != model.AuditSettingChanged || list[0].Detail != "a -> b4" {
		t.Fatalf("entry = %+v", list[0])
	}
	page, err := as.ListAudit(c, 2, 1)
	if err != nil || len(page) != 2 || page[0].Target != "key3" || page[1].Target != "key2" {
		t.Fatalf("page = %+v, %v; want key3, key2", page, err)
	}
	if rest, _ := as.ListAudit(c, 10, 99); rest == nil || len(rest) != 0 {
		t.Fatalf("past the end = %v; want empty non-nil", rest)
	}
	if capped, _ := as.ListAudit(c, MaxAuditList+1, 0); len(capped) != 5 {
		t.Fatalf("out-of-range limit should fall back to the default, got %d", len(capped))
	}
}
