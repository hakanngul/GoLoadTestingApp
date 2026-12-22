package secret

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
)

// Passphrase-protected blobs (the secrets of a data export, see
// docs/import-plan.md). The key is PBKDF2-SHA256(passphrase, salt, iter) and
// the cipher AES-256-GCM. Unlike a Box, the key is not stored anywhere: it
// is derived again from the passphrase when the blob is opened.

const (
	// KDFPBKDF2SHA256 is the only key derivation function in use.
	KDFPBKDF2SHA256 = "pbkdf2-sha256"
	// PassphraseIterations is the PBKDF2 iteration count of new blobs.
	PassphraseIterations = 600_000
	// MinPassphraseLen is the shortest passphrase accepted for new blobs.
	MinPassphraseLen = 8

	passphraseSaltLen = 16
	// Bounds for the iteration count read from a blob (it comes from an
	// uploaded file, so it must not be able to stall the server).
	minPassphraseIter = 10_000
	maxPassphraseIter = 5_000_000
)

// ErrWrongPassphrase is returned when a blob does not open with the
// passphrase (wrong passphrase or damaged blob; AES-GCM cannot tell which).
var ErrWrongPassphrase = errors.New("secret: wrong passphrase or damaged data")

// PassphraseBlob is a sealed value with the parameters needed to open it
// again. Salt, Nonce and Data are base64 in JSON.
type PassphraseBlob struct {
	KDF   string `json:"kdf"`
	Iter  int    `json:"iter"`
	Salt  []byte `json:"salt"`
	Nonce []byte `json:"nonce"`
	Data  []byte `json:"data"`
}

func passphraseAEAD(passphrase string, salt []byte, iter int) (cipher.AEAD, error) {
	key, err := pbkdf2.Key(sha256.New, passphrase, salt, iter, 32)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

// SealWithPassphrase encrypts plain with a key derived from passphrase.
func SealWithPassphrase(passphrase string, plain []byte) (PassphraseBlob, error) {
	if len([]rune(passphrase)) < MinPassphraseLen {
		return PassphraseBlob{}, fmt.Errorf("secret: passphrase must have at least %d characters", MinPassphraseLen)
	}
	salt := make([]byte, passphraseSaltLen)
	if _, err := rand.Read(salt); err != nil {
		return PassphraseBlob{}, err
	}
	aead, err := passphraseAEAD(passphrase, salt, PassphraseIterations)
	if err != nil {
		return PassphraseBlob{}, err
	}
	nonce := make([]byte, aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return PassphraseBlob{}, err
	}
	return PassphraseBlob{
		KDF: KDFPBKDF2SHA256, Iter: PassphraseIterations,
		Salt: salt, Nonce: nonce, Data: aead.Seal(nil, nonce, plain, nil),
	}, nil
}

// OpenWithPassphrase decrypts b. A wrong passphrase or damaged data is
// ErrWrongPassphrase; unsupported parameters are other errors.
func OpenWithPassphrase(passphrase string, b PassphraseBlob) ([]byte, error) {
	if b.KDF != KDFPBKDF2SHA256 {
		return nil, fmt.Errorf("secret: unsupported key derivation %q", b.KDF)
	}
	if b.Iter < minPassphraseIter || b.Iter > maxPassphraseIter {
		return nil, fmt.Errorf("secret: unsupported iteration count %d", b.Iter)
	}
	if len(b.Salt) == 0 {
		return nil, errors.New("secret: salt is missing")
	}
	aead, err := passphraseAEAD(passphrase, b.Salt, b.Iter)
	if err != nil {
		return nil, err
	}
	if len(b.Nonce) != aead.NonceSize() {
		return nil, errors.New("secret: invalid nonce")
	}
	plain, err := aead.Open(nil, b.Nonce, b.Data, nil)
	if err != nil {
		return nil, ErrWrongPassphrase
	}
	return plain, nil
}
