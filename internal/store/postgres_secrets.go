package store

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"

	"github.com/hakanngul/GoLoadTestingApp/internal/secret"
)

var _ SecretEncrypter = (*Postgres)(nil)

// SetSecretBox implements SecretEncrypter.
func (p *Postgres) SetSecretBox(b *secret.Box) { p.box = b }

func (p *Postgres) sealSecret(plain string) (string, error)  { return sealURL(p.box, plain) }
func (p *Postgres) openSecret(stored string) (string, error) { return openURL(p.box, stored) }

// EncryptSecrets implements SecretEncrypter.
func (p *Postgres) EncryptSecrets(ctx context.Context) (int, error) {
	if p.box == nil {
		return 0, nil
	}
	n := 0
	err := pgx.BeginFunc(ctx, p.pool, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT id::text, url FROM notification_channels FOR UPDATE`)
		if err != nil {
			return mapErr(err)
		}
		type row struct{ id, url string }
		var plain []row
		for rows.Next() {
			var r row
			if err := rows.Scan(&r.id, &r.url); err != nil {
				rows.Close()
				return mapErr(err)
			}
			if !secret.IsEncrypted(r.url) {
				plain = append(plain, r)
			}
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return mapErr(err)
		}
		for _, r := range plain {
			sealed, err := p.box.Seal(r.url, notificationURLContext)
			if err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `UPDATE notification_channels SET url = $2 WHERE id = $1`, r.id, sealed); err != nil {
				return fmt.Errorf("store: encrypt channel %s: %w", r.id, mapErr(err))
			}
			n++
		}
		m, err := p.encryptAuthProfileSecrets(ctx, tx)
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
func (p *Postgres) encryptAuthProfileSecrets(ctx context.Context, tx pgx.Tx) (int, error) {
	rows, err := tx.Query(ctx, `SELECT id::text, secrets FROM auth_profiles FOR UPDATE`)
	if err != nil {
		return 0, mapErr(err)
	}
	type row struct{ id, secrets string }
	var plain []row
	for rows.Next() {
		var r row
		if err := rows.Scan(&r.id, &r.secrets); err != nil {
			rows.Close()
			return 0, mapErr(err)
		}
		if !secret.IsEncrypted(r.secrets) {
			plain = append(plain, r)
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, mapErr(err)
	}
	for _, r := range plain {
		sealed, err := sealAuthSecrets(p.box, r.secrets)
		if err != nil {
			return 0, err
		}
		if _, err := tx.Exec(ctx, `UPDATE auth_profiles SET secrets = $2 WHERE id = $1`, r.id, sealed); err != nil {
			return 0, fmt.Errorf("store: encrypt auth profile %s: %w", r.id, mapErr(err))
		}
	}
	return len(plain), nil
}
