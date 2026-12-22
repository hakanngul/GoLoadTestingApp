package store

import (
	"bytes"
	"context"
	"errors"
	"path/filepath"
	"strings"
	"testing"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
	"github.com/hakanngul/GoLoadTestingApp/internal/secret"
)

func testBox(t *testing.T, fill byte) *secret.Box {
	t.Helper()
	b, err := secret.New(bytes.Repeat([]byte{fill}, 32))
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func rawURLs(t *testing.T, s *SQLite) []string {
	t.Helper()
	rows, err := s.w.Query(`SELECT url FROM notification_channels ORDER BY created_at, id`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var u string
		if err := rows.Scan(&u); err != nil {
			t.Fatal(err)
		}
		out = append(out, u)
	}
	return out
}

func TestSQLiteEncryptsNotificationURLs(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "enc.db")
	s, err := NewSQLite(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	const hook1, hook2 = "https://hooks.slack.com/services/T0/B0/plain-one", "https://hooks.slack.com/services/T0/B0/sealed-two"
	mk := func(url string) model.NotificationChannel {
		return model.NotificationChannel{Name: "n", Kind: model.NotifySlack, URL: url, Events: []string{model.EventRunFinished}, Enabled: true}
	}

	// 1. Before a key is set, URLs are stored as plain text.
	plain, err := s.CreateNotificationChannel(ctx, mk(hook1))
	if err != nil {
		t.Fatal(err)
	}
	if got := rawURLs(t, s); len(got) != 1 || got[0] != hook1 {
		t.Fatalf("raw before key = %v", got)
	}

	// 2. With a key, new URLs are encrypted, reads decrypt, plain rows stay readable.
	s.SetSecretBox(testBox(t, 1))
	sealed, err := s.CreateNotificationChannel(ctx, mk(hook2))
	if err != nil || sealed.URL != hook2 {
		t.Fatalf("Create returned %q, %v; want the plain URL back", sealed.URL, err)
	}
	raw := rawURLs(t, s)
	if raw[0] != hook1 || !secret.IsEncrypted(raw[1]) || strings.Contains(raw[1], "sealed-two") {
		t.Fatalf("raw after Create = %v", raw)
	}
	list, err := s.ListNotificationChannels(ctx)
	if err != nil || len(list) != 2 || list[0].URL != hook1 || list[1].URL != hook2 {
		t.Fatalf("list = %+v, %v", list, err)
	}

	// 3. EncryptSecrets encrypts the plain row once and leaves updated_at alone.
	before, _ := s.GetNotificationChannel(ctx, plain.ID)
	n, err := s.EncryptSecrets(ctx)
	if err != nil || n != 1 {
		t.Fatalf("EncryptSecrets = %d, %v; want 1", n, err)
	}
	if n, _ := s.EncryptSecrets(ctx); n != 0 {
		t.Fatalf("second EncryptSecrets = %d, want 0", n)
	}
	after, err := s.GetNotificationChannel(ctx, plain.ID)
	if err != nil || after.URL != hook1 || !after.UpdatedAt.Equal(before.UpdatedAt) {
		t.Fatalf("after = %+v, %v", after, err)
	}
	for _, u := range rawURLs(t, s) {
		if !secret.IsEncrypted(u) {
			t.Fatalf("a plain URL is left: %q", u)
		}
	}

	// 4. Update re-encrypts.
	up := after
	up.URL = "https://hooks.slack.com/services/T0/B0/changed"
	if _, err := s.UpdateNotificationChannel(ctx, up); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.GetNotificationChannel(ctx, plain.ID); got.URL != up.URL {
		t.Fatalf("after update = %q", got.URL)
	}
	for _, u := range rawURLs(t, s) {
		if strings.Contains(u, "changed") {
			t.Fatalf("updated URL stored in the clear: %q", u)
		}
	}
	s.Close()

	// 5. Without the key the encrypted values cannot be read, with a wrong key neither.
	s, err = NewSQLite(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.ListNotificationChannels(ctx); !errors.Is(err, secret.ErrNoKey) {
		t.Fatalf("list without key: %v, want ErrNoKey", err)
	}
	s.SetSecretBox(testBox(t, 2))
	if _, err := s.ListNotificationChannels(ctx); !errors.Is(err, secret.ErrWrongKey) {
		t.Fatalf("list with a wrong key: %v, want ErrWrongKey", err)
	}
	s.SetSecretBox(testBox(t, 1))
	if list, err := s.ListNotificationChannels(ctx); err != nil || len(list) != 2 {
		t.Fatalf("list with the right key: %v, %v", list, err)
	}
	s.Close()
}
