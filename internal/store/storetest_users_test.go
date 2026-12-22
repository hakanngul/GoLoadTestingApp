package store

import (
	"errors"
	"testing"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
)

func testUsers(t *testing.T, s Store) {
	us, ok := s.(UserStore)
	if !ok {
		t.Fatalf("%T does not implement UserStore", s)
	}
	c := ctx(t)

	if n, err := us.CountUsers(c); err != nil || n != 0 {
		t.Fatalf("CountUsers empty = %d, %v", n, err)
	}
	if list, err := us.ListUsers(c); err != nil || list == nil || len(list) != 0 {
		t.Fatalf("ListUsers empty = %v, %v", list, err)
	}
	if _, _, err := us.UserByEmail(c, "nobody@x.io"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("UserByEmail unknown = %v", err)
	}
	if _, err := us.GetUser(c, "not-a-uuid"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("GetUser bad id = %v", err)
	}

	admin, err := us.CreateUser(c, model.User{FullName: "Ada Admin", Email: "ada@x.io", Role: model.RoleSuperadmin},
		UserSecrets{PasswordHash: "pw-a"})
	if err != nil {
		t.Fatalf("CreateUser: %v", err)
	}
	if !isUUID(admin.ID) || admin.Email != "ada@x.io" || admin.Role != model.RoleSuperadmin ||
		admin.CreatedAt.IsZero() || !admin.UpdatedAt.Equal(admin.CreatedAt) || admin.SecurityQuestion != "" {
		t.Fatalf("created = %+v", admin)
	}
	time.Sleep(2 * time.Millisecond) // distinct created_at for ordering
	mem, err := us.CreateUser(c, model.User{FullName: "Mel Member", Email: "mel@x.io", Role: model.RoleMember,
		SecurityQuestion: "First pet?"}, UserSecrets{PasswordHash: "pw-m", AnswerHash: "ans-m"})
	if err != nil {
		t.Fatalf("CreateUser member: %v", err)
	}
	// Email is unique, case-insensitively.
	if _, err := us.CreateUser(c, model.User{FullName: "Dup", Email: "MEL@x.io", Role: model.RoleMember},
		UserSecrets{PasswordHash: "x"}); !errors.Is(err, ErrConflict) {
		t.Fatalf("duplicate email = %v, want ErrConflict", err)
	}

	if n, _ := us.CountUsers(c); n != 2 {
		t.Fatalf("CountUsers = %d", n)
	}
	list, err := us.ListUsers(c)
	if err != nil || len(list) != 2 || list[0].ID != admin.ID || list[1].ID != mem.ID {
		t.Fatalf("ListUsers = %+v, %v; want oldest first", list, err)
	}
	u, sec, err := us.UserByEmail(c, "mel@x.io")
	if err != nil || u.ID != mem.ID || sec.PasswordHash != "pw-m" || sec.AnswerHash != "ans-m" || u.SecurityQuestion != "First pet?" {
		t.Fatalf("UserByEmail = %+v %+v %v", u, sec, err)
	}

	// Update; email conflicts; last superadmin cannot be demoted.
	mem.FullName, mem.Email = "Mel M.", "mel2@x.io"
	got, err := us.UpdateUser(c, mem)
	if err != nil || got.FullName != "Mel M." || got.Email != "mel2@x.io" || got.Role != model.RoleMember {
		t.Fatalf("UpdateUser = %+v, %v", got, err)
	}
	mem = got
	dup := mem
	dup.Email = "ada@x.io"
	if _, err := us.UpdateUser(c, dup); !errors.Is(err, ErrConflict) {
		t.Fatalf("UpdateUser dup email = %v", err)
	}
	demote := admin
	demote.Role = model.RoleMember
	if _, err := us.UpdateUser(c, demote); !errors.Is(err, ErrLastSuperadmin) {
		t.Fatalf("demote last superadmin = %v", err)
	}
	if err := us.DeleteUser(c, admin.ID); !errors.Is(err, ErrLastSuperadmin) {
		t.Fatalf("delete last superadmin = %v", err)
	}
	missing := model.User{ID: missingID, FullName: "x", Email: "q@x.io", Role: model.RoleMember}
	if _, err := us.UpdateUser(c, missing); !errors.Is(err, ErrNotFound) {
		t.Fatalf("UpdateUser missing = %v", err)
	}

	// Sessions.
	at := time.Now()
	if err := us.CreateSession(c, mem.ID, "sess-1", at.Add(time.Hour)); err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	if err := us.CreateSession(c, mem.ID, "sess-2", at.Add(time.Hour)); err != nil {
		t.Fatalf("CreateSession 2: %v", err)
	}
	if err := us.CreateSession(c, missingID, "sess-x", at.Add(time.Hour)); !errors.Is(err, ErrNotFound) {
		t.Fatalf("CreateSession unknown user = %v", err)
	}
	if got, err := us.SessionUser(c, "sess-1", at); err != nil || got.ID != mem.ID {
		t.Fatalf("SessionUser = %+v, %v", got, err)
	}
	if _, err := us.SessionUser(c, "sess-1", at.Add(2*time.Hour)); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expired session = %v", err)
	}
	if _, err := us.SessionUser(c, "nope", at); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unknown session = %v", err)
	}

	// A password change ends every other session.
	if err := us.SetUserPassword(c, mem.ID, "pw-m2", "sess-2"); err != nil {
		t.Fatalf("SetUserPassword: %v", err)
	}
	if _, err := us.SessionUser(c, "sess-1", at); !errors.Is(err, ErrNotFound) {
		t.Fatalf("other session kept after password change: %v", err)
	}
	if _, err := us.SessionUser(c, "sess-2", at); err != nil {
		t.Fatalf("kept session gone: %v", err)
	}
	if _, sec, _ := us.UserByEmail(c, "mel2@x.io"); sec.PasswordHash != "pw-m2" {
		t.Fatalf("password hash = %q", sec.PasswordHash)
	}
	if err := us.SetUserPassword(c, missingID, "x", ""); !errors.Is(err, ErrNotFound) {
		t.Fatalf("SetUserPassword missing = %v", err)
	}
	if err := us.DeleteSession(c, "sess-2"); err != nil {
		t.Fatalf("DeleteSession: %v", err)
	}
	if err := us.DeleteSession(c, "sess-2"); err != nil {
		t.Fatalf("DeleteSession twice: %v", err)
	}
	if _, err := us.SessionUser(c, "sess-2", at); !errors.Is(err, ErrNotFound) {
		t.Fatalf("deleted session = %v", err)
	}

	// Security question.
	if err := us.SetUserSecurity(c, admin.ID, "Favourite city?", "ans-a"); err != nil {
		t.Fatalf("SetUserSecurity: %v", err)
	}
	if u, sec, _ := us.UserByEmail(c, "ada@x.io"); u.SecurityQuestion != "Favourite city?" || sec.AnswerHash != "ans-a" {
		t.Fatalf("security = %+v %+v", u, sec)
	}
	if err := us.SetUserSecurity(c, missingID, "q", "a"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("SetUserSecurity missing = %v", err)
	}

	// Token ownership: owner fields are filled; deleting the owner deletes
	// its tokens and sessions.
	ts := s.(TokenStore)
	tok, err := ts.CreateToken(c, model.APIToken{Name: "mel-ci", Scope: model.ScopeRun, Prefix: "glt_mel1", OwnerID: mem.ID}, "hash-mel")
	if err != nil || tok.OwnerID != mem.ID || tok.OwnerEmail != "mel2@x.io" || tok.OwnerRole != model.RoleMember {
		t.Fatalf("CreateToken owned = %+v, %v", tok, err)
	}
	if _, err := ts.CreateToken(c, model.APIToken{Name: "ghost", Scope: model.ScopeRun, Prefix: "glt_gh", OwnerID: missingID}, "hash-gh"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("CreateToken unknown owner = %v", err)
	}
	if got, err := ts.TokenByHash(c, "hash-mel"); err != nil || got.OwnerRole != model.RoleMember || got.OwnerEmail != "mel2@x.io" {
		t.Fatalf("TokenByHash owned = %+v, %v", got, err)
	}

	// A second superadmin makes demoting the first possible.
	mem.Role = model.RoleSuperadmin
	if _, err := us.UpdateUser(c, mem); err != nil {
		t.Fatalf("promote: %v", err)
	}
	if got, _ := ts.TokenByHash(c, "hash-mel"); got.OwnerRole != model.RoleSuperadmin {
		t.Fatalf("owner role not current: %+v", got)
	}
	if _, err := us.UpdateUser(c, demote); err != nil {
		t.Fatalf("demote with another superadmin: %v", err)
	}

	if err := us.CreateSession(c, mem.ID, "sess-3", at.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	if err := us.DeleteUser(c, admin.ID); err != nil {
		t.Fatalf("DeleteUser: %v", err)
	}
	// mem is now the only superadmin.
	if err := us.DeleteUser(c, mem.ID); !errors.Is(err, ErrLastSuperadmin) {
		t.Fatalf("delete last superadmin = %v", err)
	}
	mem.Role = model.RoleSuperadmin
	other, _ := us.CreateUser(c, model.User{FullName: "O", Email: "o@x.io", Role: model.RoleSuperadmin}, UserSecrets{PasswordHash: "x"})
	if err := us.DeleteUser(c, mem.ID); err != nil {
		t.Fatalf("DeleteUser mem: %v", err)
	}
	if _, err := ts.TokenByHash(c, "hash-mel"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("owned token survived its owner: %v", err)
	}
	if _, err := us.SessionUser(c, "sess-3", at); !errors.Is(err, ErrNotFound) {
		t.Fatalf("session survived its user: %v", err)
	}
	if err := us.DeleteUser(c, mem.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("second delete = %v", err)
	}
	if n, _ := us.CountUsers(c); n != 1 {
		t.Fatalf("CountUsers = %d", n)
	}
	_ = other
}
