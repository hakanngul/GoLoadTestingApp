// Package secret encrypts secrets (webhook URLs) before they are stored.
//
// A Box seals a string with AES-256-GCM and a random nonce per value. The
// result is "enc:v1:" followed by the unpadded base64 of nonce||ciphertext,
// so encrypted and plain values can live in the same column and a value
// that is not encrypted passes through Open unchanged. The context string
// (for example "notification_channels.url") is authenticated but not
// stored: a value copied into another column does not open.
//
// The key comes from the environment (GOLOAD_SECRET_KEY), never from the
// database. Losing the key loses the encrypted values.
package secret

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
)

// Prefix marks an encrypted value.
const Prefix = "enc:v1:"

// KeyEnv is the environment variable serve reads the key from.
const KeyEnv = "GOLOAD_SECRET_KEY"

// ErrNoKey is returned when an encrypted value is read without a key.
var ErrNoKey = errors.New("secret: value is encrypted but " + KeyEnv + " is not set")

// ErrWrongKey is returned when an encrypted value does not open with the
// key (wrong key, another column, or a damaged value).
var ErrWrongKey = errors.New("secret: cannot decrypt the value (wrong " + KeyEnv + " or damaged value)")

// IsEncrypted reports whether v is an encrypted value.
func IsEncrypted(v string) bool { return strings.HasPrefix(v, Prefix) }

// Box encrypts and decrypts values with one key. It is safe for
// concurrent use.
type Box struct{ aead cipher.AEAD }

// ParseKey decodes a 32-byte key given as base64 (standard or URL
// alphabet, padded or not) or as 64 hex characters. Generate one with
// `openssl rand -base64 32`.
func ParseKey(s string) ([]byte, error) {
	s = strings.TrimSpace(s)
	if len(s) == 64 {
		if k, err := hex.DecodeString(s); err == nil {
			return k, nil
		}
	}
	for _, enc := range []*base64.Encoding{base64.StdEncoding, base64.RawStdEncoding, base64.URLEncoding, base64.RawURLEncoding} {
		if k, err := enc.DecodeString(s); err == nil && len(k) == 32 {
			return k, nil
		}
	}
	return nil, fmt.Errorf("secret: %s must be 32 random bytes as base64 or 64 hex characters (openssl rand -base64 32)", KeyEnv)
}

// New returns a Box for a key from ParseKey.
func New(key []byte) (*Box, error) {
	if len(key) != 32 {
		return nil, errors.New("secret: key must be 32 bytes")
	}
	blk, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(blk)
	if err != nil {
		return nil, err
	}
	return &Box{aead: aead}, nil
}

// FromEnvValue builds a Box from the value of KeyEnv. An empty value
// returns (nil, nil): encryption is off.
func FromEnvValue(v string) (*Box, error) {
	if strings.TrimSpace(v) == "" {
		return nil, nil
	}
	k, err := ParseKey(v)
	if err != nil {
		return nil, err
	}
	return New(k)
}

// Seal encrypts plain. An empty value stays empty.
func (b *Box) Seal(plain, context string) (string, error) {
	if plain == "" {
		return "", nil
	}
	nonce := make([]byte, b.aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	out := b.aead.Seal(nonce, nonce, []byte(plain), []byte(context))
	return Prefix + base64.RawStdEncoding.EncodeToString(out), nil
}

// Open decrypts a value from Seal. A value without the prefix is plain
// text and is returned as is.
func (b *Box) Open(stored, context string) (string, error) {
	if !IsEncrypted(stored) {
		return stored, nil
	}
	raw, err := base64.RawStdEncoding.DecodeString(stored[len(Prefix):])
	if err != nil || len(raw) < b.aead.NonceSize()+b.aead.Overhead() {
		return "", ErrWrongKey
	}
	n := b.aead.NonceSize()
	plain, err := b.aead.Open(nil, raw[:n], raw[n:], []byte(context))
	if err != nil {
		return "", ErrWrongKey
	}
	return string(plain), nil
}
