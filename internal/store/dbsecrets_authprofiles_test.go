package store

import (
	"context"
	"strings"
	"testing"

	"github.com/hakanngul/GoLoadTestingApp/internal/secret"
)

// authProfileSecretsStore is the part of the PostgreSQL and SQL Server
// stores the secrets test needs.
type authProfileSecretsStore interface {
	AuthProfileStore
	SetSecretBox(b *secret.Box)
	EncryptSecrets(ctx context.Context) (int, error)
}

// checkAuthProfileSecrets runs the same at-rest checks as the SQLite test
// on another backend: spec never holds secrets, a box encrypts new rows,
// EncryptSecrets seals the plain ones, reads always decrypt.
func checkAuthProfileSecrets(t *testing.T, s authProfileSecretsStore, raw func(id string) (spec, secrets string)) {
	t.Helper()
	ctx := context.Background()
	secrets := []string{"alice-pw-1", "bob-pw-2", "Basic c2VjcmV0", "key-123", "dave-dev-pw", "Basic ZGV2c2VjcmV0"}
	noSecretInSpec := func(spec string) {
		t.Helper()
		for _, v := range secrets {
			if strings.Contains(spec, v) {
				t.Fatalf("spec holds the secret %q: %s", v, spec)
			}
		}
	}

	plain, err := s.CreateAuthProfile(ctx, sampleAuthProfile("plain"))
	if err != nil {
		t.Fatal(err)
	}
	spec, sec := raw(plain.ID)
	noSecretInSpec(spec)
	if secret.IsEncrypted(sec) {
		t.Fatalf("secrets encrypted without a box: %q", sec)
	}

	s.SetSecretBox(testBox(t, 1))
	sealed, err := s.CreateAuthProfile(ctx, sampleAuthProfile("sealed"))
	if err != nil {
		t.Fatal(err)
	}
	spec, sec = raw(sealed.ID)
	noSecretInSpec(spec)
	if !secret.IsEncrypted(sec) || strings.Contains(sec, "alice-pw-1") {
		t.Fatalf("raw secrets with a box = %q", sec)
	}
	if n, err := s.EncryptSecrets(ctx); err != nil || n != 1 {
		t.Fatalf("EncryptSecrets = %d, %v; want 1 (the plain profile)", n, err)
	}
	if _, sec = raw(plain.ID); !secret.IsEncrypted(sec) {
		t.Fatalf("plain profile not encrypted by EncryptSecrets: %q", sec)
	}
	for _, id := range []string{plain.ID, sealed.ID} {
		got, err := s.GetAuthProfile(ctx, id)
		if err != nil || got.Accounts[0].Password != "alice-pw-1" || got.Accounts[1].Password != "bob-pw-2" || got.SecretVars["gw"] != "Basic c2VjcmV0" {
			t.Fatalf("read back %s = %+v, %v", id, got, err)
		}
	}
}

func TestPostgresEncryptsAuthProfileSecrets(t *testing.T) {
	s := newPostgresTestStore(t, postgresDSN(t))
	checkAuthProfileSecrets(t, s, func(id string) (spec, sec string) {
		if err := s.pool.QueryRow(context.Background(), `SELECT spec, secrets FROM auth_profiles WHERE id = $1`, id).Scan(&spec, &sec); err != nil {
			t.Fatal(err)
		}
		return spec, sec
	})
}

func TestMSSQLEncryptsAuthProfileSecrets(t *testing.T) {
	s := newMSSQLTestStore(t, mssqlTestDatabase(t))
	checkAuthProfileSecrets(t, s, func(id string) (spec, sec string) {
		if err := s.db.QueryRowContext(context.Background(), `SELECT spec, secrets FROM auth_profiles WHERE id = @p1`, id).Scan(&spec, &sec); err != nil {
			t.Fatal(err)
		}
		return spec, sec
	})
}
