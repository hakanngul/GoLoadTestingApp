package secret

import (
	"bytes"
	"encoding/json"
	"errors"
	"testing"
)

func TestPassphraseRoundTrip(t *testing.T) {
	plain := []byte(`{"shop":{"accounts":[{"username":"u","password":"p"}]}}`)
	blob, err := SealWithPassphrase("correct horse", plain)
	if err != nil {
		t.Fatal(err)
	}
	if blob.KDF != KDFPBKDF2SHA256 || blob.Iter != PassphraseIterations || len(blob.Salt) != passphraseSaltLen || len(blob.Nonce) != 12 {
		t.Fatalf("blob = %+v", blob)
	}
	if bytes.Contains(blob.Data, []byte("password")) {
		t.Fatal("data is not encrypted")
	}

	// It survives JSON (the ZIP stores it as secrets.json).
	b, err := json.Marshal(blob)
	if err != nil {
		t.Fatal(err)
	}
	var back PassphraseBlob
	if err := json.Unmarshal(b, &back); err != nil {
		t.Fatal(err)
	}
	got, err := OpenWithPassphrase("correct horse", back)
	if err != nil || !bytes.Equal(got, plain) {
		t.Fatalf("open = %q, %v", got, err)
	}

	if _, err := OpenWithPassphrase("wrong horse", back); !errors.Is(err, ErrWrongPassphrase) {
		t.Fatalf("wrong passphrase: %v", err)
	}
	back.Data[0] ^= 1
	if _, err := OpenWithPassphrase("correct horse", back); !errors.Is(err, ErrWrongPassphrase) {
		t.Fatalf("damaged data: %v", err)
	}
}

func TestPassphraseFreshSaltAndNonce(t *testing.T) {
	a, _ := SealWithPassphrase("correct horse", []byte("x"))
	b, _ := SealWithPassphrase("correct horse", []byte("x"))
	if bytes.Equal(a.Salt, b.Salt) || bytes.Equal(a.Nonce, b.Nonce) || bytes.Equal(a.Data, b.Data) {
		t.Fatal("salt, nonce and data must differ per blob")
	}
}

func TestPassphraseRejects(t *testing.T) {
	if _, err := SealWithPassphrase("short", []byte("x")); err == nil {
		t.Fatal("a short passphrase must be refused")
	}
	blob, _ := SealWithPassphrase("correct horse", []byte("x"))
	for name, mutate := range map[string]func(*PassphraseBlob){
		"kdf":       func(b *PassphraseBlob) { b.KDF = "scrypt" },
		"iter low":  func(b *PassphraseBlob) { b.Iter = 1 },
		"iter high": func(b *PassphraseBlob) { b.Iter = 1 << 30 },
		"salt":      func(b *PassphraseBlob) { b.Salt = nil },
		"nonce":     func(b *PassphraseBlob) { b.Nonce = b.Nonce[:3] },
	} {
		c := blob
		c.Nonce = append([]byte(nil), blob.Nonce...)
		mutate(&c)
		_, err := OpenWithPassphrase("correct horse", c)
		if err == nil || errors.Is(err, ErrWrongPassphrase) {
			t.Errorf("%s: err = %v, want a parameter error", name, err)
		}
	}
}
