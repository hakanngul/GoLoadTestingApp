package store

import (
	"context"
	"database/sql"
	"fmt"

	"github.com/hakanngul/GoLoadTestingApp/internal/secret"
)

// notificationURLContext binds an encrypted webhook URL to its column.
const notificationURLContext = "notification_channels.url"

// SecretEncrypter is implemented by stores that can encrypt the secrets
// they keep (webhook URLs). Without a box they keep them as plain text.
type SecretEncrypter interface {
	// SetSecretBox turns encryption on: new and updated secrets are
	// stored encrypted, encrypted ones are decrypted when read. Plain
	// values already stored stay readable. Call it before serving.
	SetSecretBox(b *secret.Box)
	// EncryptSecrets encrypts every secret still stored as plain text and
	// returns how many it changed (0 without a box). Timestamps are not
	// touched.
	EncryptSecrets(ctx context.Context) (int, error)
}

var _ SecretEncrypter = (*SQLite)(nil)

// SetSecretBox implements SecretEncrypter.
func (s *SQLite) SetSecretBox(b *secret.Box) { s.box = b }

// sealURL encrypts a webhook URL with b (plain text when b is nil).
func sealURL(b *secret.Box, plain string) (string, error) {
	if b == nil {
		return plain, nil
	}
	return b.Seal(plain, notificationURLContext)
}

// openURL decrypts a stored webhook URL; plain values pass through.
func openURL(b *secret.Box, stored string) (string, error) {
	if !secret.IsEncrypted(stored) {
		return stored, nil
	}
	if b == nil {
		return "", secret.ErrNoKey
	}
	return b.Open(stored, notificationURLContext)
}

func (s *SQLite) sealSecret(plain string) (string, error)  { return sealURL(s.box, plain) }
func (s *SQLite) openSecret(stored string) (string, error) { return openURL(s.box, stored) }

// EncryptSecrets implements SecretEncrypter.
func (s *SQLite) EncryptSecrets(ctx context.Context) (int, error) {
	if s.box == nil {
		return 0, nil
	}
	n := 0
	err := sqliteTx(ctx, s.w, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT id, url FROM notification_channels`)
		if err != nil {
			return sqliteErr(err)
		}
		type row struct{ id, url string }
		var plain []row
		for rows.Next() {
			var r row
			if err := rows.Scan(&r.id, &r.url); err != nil {
				rows.Close()
				return sqliteErr(err)
			}
			if !secret.IsEncrypted(r.url) {
				plain = append(plain, r)
			}
		}
		if err := rows.Close(); err != nil {
			return sqliteErr(err)
		}
		for _, r := range plain {
			sealed, err := s.box.Seal(r.url, notificationURLContext)
			if err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `UPDATE notification_channels SET url = ? WHERE id = ?`, sealed, r.id); err != nil {
				return fmt.Errorf("store: encrypt channel %s: %w", r.id, sqliteErr(err))
			}
			n++
		}
		m, err := s.encryptAuthProfileSecrets(ctx, tx)
		n += m
		return err
	})
	if err != nil {
		return 0, err
	}
	return n, nil
}

// encryptAuthProfileSecrets seals the auth_profiles.secrets values still
// stored as plain text and returns how many it changed.
func (s *SQLite) encryptAuthProfileSecrets(ctx context.Context, tx *sql.Tx) (int, error) {
	rows, err := tx.QueryContext(ctx, `SELECT id, secrets FROM auth_profiles`)
	if err != nil {
		return 0, sqliteErr(err)
	}
	type row struct{ id, secrets string }
	var plain []row
	for rows.Next() {
		var r row
		if err := rows.Scan(&r.id, &r.secrets); err != nil {
			rows.Close()
			return 0, sqliteErr(err)
		}
		if !secret.IsEncrypted(r.secrets) {
			plain = append(plain, r)
		}
	}
	if err := rows.Close(); err != nil {
		return 0, sqliteErr(err)
	}
	for _, r := range plain {
		sealed, err := sealAuthSecrets(s.box, r.secrets)
		if err != nil {
			return 0, err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE auth_profiles SET secrets = ? WHERE id = ?`, sealed, r.id); err != nil {
			return 0, fmt.Errorf("store: encrypt auth profile %s: %w", r.id, sqliteErr(err))
		}
	}
	return len(plain), nil
}
