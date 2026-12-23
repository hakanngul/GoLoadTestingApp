package store

import (
	"errors"
	"reflect"
	"testing"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
)

func authProfileStore(t *testing.T, s Store) AuthProfileStore {
	t.Helper()
	as, ok := s.(AuthProfileStore)
	if !ok {
		t.Fatalf("%T does not implement AuthProfileStore", s)
	}
	return as
}

func sampleAuthProfile(name string) model.AuthProfile {
	return model.AuthProfile{
		ID:          "ignored",
		Name:        name,
		Description: "login for " + name,
		Login: model.AuthProfileLogin{
			Method:       "POST",
			URL:          "https://auth.example.com/login",
			Headers:      map[string]string{"X-Gateway": "{{gw}}"},
			Body:         `{"u":"{{username}}","p":"{{password}}"}`,
			Extract:      []model.AuthExtract{{Var: "token", From: "json", Expr: "$.token"}},
			ExpectStatus: 200,
		},
		Accounts: []model.AuthAccount{
			{Username: "alice", Password: "alice-pw-1"},
			{Username: "bob", Password: "bob-pw-2"},
		},
		SecretVars: map[string]string{"gw": "Basic c2VjcmV0", "api": "key-123"},
		Failure: model.AuthFailurePolicy{
			PermanentStatus: []int{403, 429}, PermanentBody: []string{"captcha"},
			Retries: 3, BetweenAccountsMs: 500,
		},
		TTLSeconds: 600,
		Environments: map[string]model.AuthProfileEnv{
			"dev": {
				URL:        "https://auth.dev.example.com/login",
				Accounts:   []model.AuthAccount{{Username: "dave", Password: "dave-dev-pw"}},
				SecretVars: map[string]string{"gw": "Basic ZGV2c2VjcmV0"},
			},
		},
	}
}

func testAuthProfiles(t *testing.T, s Store) {
	as := authProfileStore(t, s)
	c := ctx(t)

	list, err := as.ListAuthProfiles(c)
	if err != nil || list == nil || len(list) != 0 {
		t.Fatalf("empty list = %v, %v; want empty non-nil", list, err)
	}

	in := sampleAuthProfile("zeta")
	got, err := as.CreateAuthProfile(c, in)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if !isUUID(got.ID) || got.ID == "ignored" {
		t.Fatalf("ID %q not a fresh UUID", got.ID)
	}
	if got.CreatedAt.IsZero() || !got.CreatedAt.Equal(got.UpdatedAt) {
		t.Fatalf("timestamps = %v / %v", got.CreatedAt, got.UpdatedAt)
	}
	want := in
	want.ID, want.CreatedAt, want.UpdatedAt = got.ID, got.CreatedAt, got.UpdatedAt
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("created (secrets round-trip) =\n%+v\nwant\n%+v", got, want)
	}

	byID, err := as.GetAuthProfile(c, got.ID)
	if err != nil || !reflect.DeepEqual(byID, got) {
		t.Fatalf("GetAuthProfile = %+v, %v; want %+v", byID, err, got)
	}
	byName, err := as.GetAuthProfileByName(c, "zeta")
	if err != nil || !reflect.DeepEqual(byName, got) {
		t.Fatalf("GetAuthProfileByName = %+v, %v; want %+v", byName, err, got)
	}
	if _, err := as.GetAuthProfileByName(c, "ZETA"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("by name is exact: err = %v, want ErrNotFound", err)
	}

	// Name order, not creation order.
	alpha, err := as.CreateAuthProfile(c, sampleAuthProfile("alpha"))
	if err != nil {
		t.Fatalf("Create alpha: %v", err)
	}
	list, err = as.ListAuthProfiles(c)
	if err != nil || len(list) != 2 || list[0].ID != alpha.ID || list[1].ID != got.ID {
		t.Fatalf("list = %+v, %v; want alpha, zeta", list, err)
	}
	if list[1].Accounts[1].Password != "bob-pw-2" || list[1].SecretVars["api"] != "key-123" {
		t.Fatalf("list lost secrets: %+v", list[1])
	}

	// Duplicate name on create.
	if _, err := as.CreateAuthProfile(c, sampleAuthProfile("zeta")); !errors.Is(err, ErrConflict) {
		t.Fatalf("duplicate create: err = %v, want ErrConflict", err)
	}

	// Update replaces everything but ID and CreatedAt.
	up := got
	up.Name = "zeta2"
	up.Description = "changed"
	up.Accounts = []model.AuthAccount{{Username: "carol", Password: "carol-pw"}}
	up.SecretVars = map[string]string{"gw": "Basic bmV3"}
	up.Login.Extract = nil
	up.Login.Headers = nil
	up.Failure.PermanentStatus = nil
	up.Failure.PermanentBody = nil
	up.TTLSeconds = 0
	upd, err := as.UpdateAuthProfile(c, up)
	if err != nil {
		t.Fatalf("Update: %v", err)
	}
	if upd.ID != got.ID || !upd.CreatedAt.Equal(got.CreatedAt) || upd.UpdatedAt.Before(got.UpdatedAt) {
		t.Fatalf("update meta = %+v (created %v)", upd, got.CreatedAt)
	}
	if upd.Name != "zeta2" || upd.Description != "changed" || upd.TTLSeconds != 0 ||
		!reflect.DeepEqual(upd.Accounts, []model.AuthAccount{{Username: "carol", Password: "carol-pw"}}) ||
		!reflect.DeepEqual(upd.SecretVars, map[string]string{"gw": "Basic bmV3"}) {
		t.Fatalf("updated = %+v", upd)
	}
	// Nil slices and maps come back empty, never nil.
	if upd.Login.Extract == nil || upd.Login.Headers == nil ||
		upd.Failure.PermanentStatus == nil || upd.Failure.PermanentBody == nil {
		t.Fatalf("nil collections after update: %+v", upd)
	}
	if _, err := as.GetAuthProfileByName(c, "zeta"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("old name still found: %v", err)
	}
	if again, err := as.GetAuthProfile(c, got.ID); err != nil || !reflect.DeepEqual(again, upd) {
		t.Fatalf("Get after update = %+v, %v; want %+v", again, err, upd)
	}

	// Empty profile: collections are non-nil.
	empty, err := as.CreateAuthProfile(c, model.AuthProfile{Name: "empty"})
	if err != nil {
		t.Fatalf("Create empty: %v", err)
	}
	if empty.Accounts == nil || empty.SecretVars == nil || empty.Login.Headers == nil || empty.Login.Extract == nil ||
		empty.Failure.PermanentStatus == nil || empty.Failure.PermanentBody == nil ||
		len(empty.Accounts) != 0 || len(empty.SecretVars) != 0 {
		t.Fatalf("empty profile collections = %+v", empty)
	}
	if g, err := as.GetAuthProfile(c, empty.ID); err != nil || g.Accounts == nil || g.SecretVars == nil ||
		g.Login.Headers == nil || g.Login.Extract == nil || g.Failure.PermanentStatus == nil || g.Failure.PermanentBody == nil {
		t.Fatalf("empty profile after Get = %+v, %v", g, err)
	}

	// Duplicate name on update; the target is unchanged.
	clash := alpha
	clash.Name = "zeta2"
	if _, err := as.UpdateAuthProfile(c, clash); !errors.Is(err, ErrConflict) {
		t.Fatalf("duplicate update: err = %v, want ErrConflict", err)
	}
	if a, err := as.GetAuthProfile(c, alpha.ID); err != nil || a.Name != "alpha" {
		t.Fatalf("alpha after rejected update = %+v, %v", a, err)
	}
	// Renaming a profile to its own name is fine.
	if _, err := as.UpdateAuthProfile(c, alpha); err != nil {
		t.Fatalf("update with the same name: %v", err)
	}

	// Not found.
	missing := sampleAuthProfile("ghost")
	missing.ID = missingID
	if _, err := as.GetAuthProfile(c, missingID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Get missing: %v", err)
	}
	if _, err := as.GetAuthProfile(c, "not-a-uuid"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Get malformed: %v", err)
	}
	if _, err := as.GetAuthProfileByName(c, "ghost"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("GetByName missing: %v", err)
	}
	if _, err := as.UpdateAuthProfile(c, missing); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Update missing: %v", err)
	}
	if err := as.DeleteAuthProfile(c, missingID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Delete missing: %v", err)
	}

	// Delete.
	if err := as.DeleteAuthProfile(c, got.ID); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if _, err := as.GetAuthProfile(c, got.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Get after delete: %v", err)
	}
	if err := as.DeleteAuthProfile(c, got.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("second Delete: %v", err)
	}
	// The name is free again.
	if _, err := as.CreateAuthProfile(c, sampleAuthProfile("zeta2")); err != nil {
		t.Fatalf("Create after delete: %v", err)
	}

	// Returned values do not alias the store.
	g, _ := as.GetAuthProfile(c, alpha.ID)
	g.Accounts[0].Password = "tampered"
	g.SecretVars["api"] = "tampered"
	g.Failure.PermanentStatus[0] = 1
	if again, _ := as.GetAuthProfile(c, alpha.ID); again.Accounts[0].Password != "alice-pw-1" ||
		again.SecretVars["api"] != "key-123" || again.Failure.PermanentStatus[0] != 403 {
		t.Fatalf("store state changed through a returned value: %+v", again)
	}
}
