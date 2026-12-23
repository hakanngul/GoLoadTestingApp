package store

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"testing"

	"github.com/hakanngul/GoLoadTestingApp/internal/secret"
)

func rawAuthProfile(t *testing.T, s *SQLite, id string) (spec, secrets string) {
	t.Helper()
	if err := s.r.QueryRow(`SELECT spec, secrets FROM auth_profiles WHERE id = ?`, id).Scan(&spec, &secrets); err != nil {
		t.Fatal(err)
	}
	return spec, secrets
}

func TestSQLiteEncryptsAuthProfileSecrets(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "auth.db")
	s, err := NewSQLite(ctx, path)
	if err != nil {
		t.Fatal(err)
	}

	// 1. Before a key is set, secrets are stored as plain JSON, but never in spec.
	plain, err := s.CreateAuthProfile(ctx, sampleAuthProfile("plain"))
	if err != nil {
		t.Fatal(err)
	}
	spec, secrets := rawAuthProfile(t, s, plain.ID)
	if secret.IsEncrypted(secrets) || !strings.Contains(secrets, "alice-pw-1") {
		t.Fatalf("raw secrets before key = %q", secrets)
	}
	for _, v := range []string{"alice-pw-1", "bob-pw-2", "Basic c2VjcmV0", "key-123", "dave-dev-pw", "Basic ZGV2c2VjcmV0"} {
		if strings.Contains(spec, v) {
			t.Fatalf("spec holds the secret %q: %s", v, spec)
		}
	}
	if !strings.Contains(spec, "alice") || !strings.Contains(spec, `"gw"`) {
		t.Fatalf("spec lost usernames or secret var names: %s", spec)
	}

	// 2. With a key, new profiles are encrypted, reads decrypt, plain rows stay readable.
	s.SetSecretBox(testBox(t, 1))
	sealed, err := s.CreateAuthProfile(ctx, sampleAuthProfile("sealed"))
	if err != nil || sealed.Accounts[0].Password != "alice-pw-1" || sealed.SecretVars["gw"] != "Basic c2VjcmV0" {
		t.Fatalf("Create returned %+v, %v; want the plain values back", sealed, err)
	}
	spec, secrets = rawAuthProfile(t, s, sealed.ID)
	if !secret.IsEncrypted(secrets) || strings.Contains(secrets, "alice-pw-1") {
		t.Fatalf("raw secrets after Create = %q", secrets)
	}
	for _, v := range []string{"alice-pw-1", "bob-pw-2", "Basic c2VjcmV0", "key-123", "dave-dev-pw", "Basic ZGV2c2VjcmV0"} {
		if strings.Contains(spec, v) {
			t.Fatalf("spec holds the secret %q: %s", v, spec)
		}
	}
	if _, rawPlain := rawAuthProfile(t, s, plain.ID); secret.IsEncrypted(rawPlain) {
		t.Fatalf("the plain row was encrypted by reading")
	}
	list, err := s.ListAuthProfiles(ctx)
	if err != nil || len(list) != 2 || list[0].Name != "plain" || list[0].Accounts[1].Password != "bob-pw-2" ||
		list[1].Name != "sealed" || list[1].SecretVars["api"] != "key-123" {
		t.Fatalf("list = %+v, %v", list, err)
	}

	// 3. EncryptSecrets encrypts the plain row once and leaves updated_at alone.
	before, _ := s.GetAuthProfile(ctx, plain.ID)
	n, err := s.EncryptSecrets(ctx)
	if err != nil || n != 1 {
		t.Fatalf("EncryptSecrets = %d, %v; want 1", n, err)
	}
	if n, _ := s.EncryptSecrets(ctx); n != 0 {
		t.Fatalf("second EncryptSecrets = %d, want 0", n)
	}
	_, secrets = rawAuthProfile(t, s, plain.ID)
	if !secret.IsEncrypted(secrets) || strings.Contains(secrets, "alice-pw-1") {
		t.Fatalf("raw secrets after EncryptSecrets = %q", secrets)
	}
	after, err := s.GetAuthProfile(ctx, plain.ID)
	if err != nil || after.Accounts[0].Password != "alice-pw-1" || !after.UpdatedAt.Equal(before.UpdatedAt) {
		t.Fatalf("after = %+v, %v", after, err)
	}

	// 4. Update re-encrypts.
	up := after
	up.Accounts[0].Password = "changed-pw"
	if _, err := s.UpdateAuthProfile(ctx, up); err != nil {
		t.Fatal(err)
	}
	if _, secrets = rawAuthProfile(t, s, plain.ID); !secret.IsEncrypted(secrets) || strings.Contains(secrets, "changed-pw") {
		t.Fatalf("updated secrets stored in the clear: %q", secrets)
	}
	if got, _ := s.GetAuthProfile(ctx, plain.ID); got.Accounts[0].Password != "changed-pw" {
		t.Fatalf("after update = %+v", got)
	}
	s.Close()

	// 5. Without the key the encrypted values cannot be read, with a wrong key neither.
	s, err = NewSQLite(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.ListAuthProfiles(ctx); !errors.Is(err, secret.ErrNoKey) {
		t.Fatalf("list without key: %v, want ErrNoKey", err)
	}
	s.SetSecretBox(testBox(t, 2))
	if _, err := s.ListAuthProfiles(ctx); !errors.Is(err, secret.ErrWrongKey) {
		t.Fatalf("list with a wrong key: %v, want ErrWrongKey", err)
	}
	s.SetSecretBox(testBox(t, 1))
	if list, err := s.ListAuthProfiles(ctx); err != nil || len(list) != 2 {
		t.Fatalf("list with the right key: %v, %v", list, err)
	}
	s.Close()
}
