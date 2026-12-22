package secret

import (
	"bytes"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"strings"
	"testing"
)

func testBox(t *testing.T, fill byte) *Box {
	t.Helper()
	b, err := New(bytes.Repeat([]byte{fill}, 32))
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestSealOpenRoundTrip(t *testing.T) {
	b := testBox(t, 1)
	const plain = "https://hooks.slack.com/services/T0/B0/secret1234"
	s1, err := b.Seal(plain, "col")
	if err != nil {
		t.Fatal(err)
	}
	s2, _ := b.Seal(plain, "col")
	if !IsEncrypted(s1) || strings.Contains(s1, "slack") || s1 == s2 {
		t.Fatalf("sealed values must be prefixed, opaque and use a fresh nonce: %q / %q", s1, s2)
	}
	for _, s := range []string{s1, s2} {
		if got, err := b.Open(s, "col"); err != nil || got != plain {
			t.Fatalf("Open = %q, %v", got, err)
		}
	}
}

func TestOpenPassesPlainValuesThrough(t *testing.T) {
	b := testBox(t, 1)
	if got, err := b.Open("https://plain.example/hook", "col"); err != nil || got != "https://plain.example/hook" {
		t.Fatalf("Open(plain) = %q, %v", got, err)
	}
	if s, err := b.Seal("", "col"); err != nil || s != "" {
		t.Fatalf("Seal(empty) = %q, %v", s, err)
	}
}

func TestOpenRejectsWrongKeyContextAndDamage(t *testing.T) {
	a, other := testBox(t, 1), testBox(t, 2)
	s, _ := a.Seal("secret", "col")
	if _, err := other.Open(s, "col"); !errors.Is(err, ErrWrongKey) {
		t.Fatalf("wrong key: %v", err)
	}
	if _, err := a.Open(s, "another.col"); !errors.Is(err, ErrWrongKey) {
		t.Fatalf("wrong context: %v", err)
	}
	for _, bad := range []string{Prefix, Prefix + "!!", Prefix + "AAAA", s[:len(s)-4]} {
		if _, err := a.Open(bad, "col"); !errors.Is(err, ErrWrongKey) {
			t.Fatalf("Open(%q) = %v, want ErrWrongKey", bad, err)
		}
	}
}

func TestParseKey(t *testing.T) {
	raw := bytes.Repeat([]byte{7}, 32)
	for _, in := range []string{
		base64.StdEncoding.EncodeToString(raw), base64.RawStdEncoding.EncodeToString(raw),
		base64.URLEncoding.EncodeToString(raw), hex.EncodeToString(raw), "  " + hex.EncodeToString(raw) + "\n",
	} {
		if k, err := ParseKey(in); err != nil || !bytes.Equal(k, raw) {
			t.Errorf("ParseKey(%q) = %x, %v", in, k, err)
		}
	}
	for _, in := range []string{"", "short", base64.StdEncoding.EncodeToString(raw[:16]), strings.Repeat("z", 64)} {
		if _, err := ParseKey(in); err == nil {
			t.Errorf("ParseKey(%q) should fail", in)
		}
	}
	if b, err := FromEnvValue("  "); b != nil || err != nil {
		t.Fatalf("FromEnvValue(empty) = %v, %v; want nil, nil", b, err)
	}
	if _, err := FromEnvValue("nope"); err == nil {
		t.Fatal("FromEnvValue(bad) should fail")
	}
}
