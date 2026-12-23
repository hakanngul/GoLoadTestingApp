package api

import (
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"net/mail"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// Password hashing: PBKDF2-HMAC-SHA256 from the standard library, encoded
// as "pbkdf2-sha256$<iterations>$<salt b64>$<key b64>". The iteration
// count is stored with each hash, so raising it later keeps old hashes
// valid.
const (
	passwordScheme  = "pbkdf2-sha256"
	passwordSaltLen = 16
	passwordKeyLen  = 32
)

// passwordIterations follows the OWASP recommendation for PBKDF2-SHA256.
// Tests lower it.
var passwordIterations = 600_000

// Account field limits.
const (
	minPasswordLen = 8
	maxPasswordLen = 128
	maxFullNameLen = 100
	maxEmailLen    = 254
	minQuestionLen = 3
	maxQuestionLen = 200
	maxAnswerLen   = 100
)

// hashSecret hashes a password or a (normalised) security answer.
func hashSecret(secret string) (string, error) {
	salt := make([]byte, passwordSaltLen)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	key, err := pbkdf2.Key(sha256.New, secret, salt, passwordIterations, passwordKeyLen)
	if err != nil {
		return "", err
	}
	enc := base64.RawStdEncoding
	return fmt.Sprintf("%s$%d$%s$%s", passwordScheme, passwordIterations, enc.EncodeToString(salt), enc.EncodeToString(key)), nil
}

// checkSecret reports whether secret matches encoded (from hashSecret).
// A malformed or empty hash never matches.
func checkSecret(encoded, secret string) bool {
	parts := strings.Split(encoded, "$")
	if len(parts) != 4 || parts[0] != passwordScheme {
		return false
	}
	iter, err := strconv.Atoi(parts[1])
	if err != nil || iter < 1 || iter > 10_000_000 {
		return false
	}
	enc := base64.RawStdEncoding
	salt, err1 := enc.DecodeString(parts[2])
	want, err2 := enc.DecodeString(parts[3])
	if err1 != nil || err2 != nil || len(want) == 0 {
		return false
	}
	got, err := pbkdf2.Key(sha256.New, secret, salt, iter, len(want))
	if err != nil {
		return false
	}
	return subtle.ConstantTimeCompare(got, want) == 1
}

// dummyHash is checked against when an account does not exist, so a
// wrong email costs as long as a wrong password.
var (
	dummyOnce sync.Once
	dummyHash string
)

func burnSecretCheck(secret string) {
	dummyOnce.Do(func() { dummyHash, _ = hashSecret("goload-dummy-password") })
	_ = checkSecret(dummyHash, secret)
}

// normEmail trims and lower-cases an email.
func normEmail(s string) string { return strings.ToLower(strings.TrimSpace(s)) }

// normAnswer makes security answers case- and spacing-insensitive. The
// Turkish dotless ı is folded to i, because strings.ToLower maps "I" to
// "i" (so "HANIM" and "Hanım" compare equal).
func normAnswer(s string) string {
	return strings.ReplaceAll(strings.ToLower(strings.Join(strings.Fields(s), " ")), "ı", "i")
}

// normName collapses inner whitespace in names and questions.
func normName(s string) string { return strings.Join(strings.Fields(s), " ") }

func validEmail(email string) error {
	if email == "" || len(email) > maxEmailLen {
		return errors.New("email: required, at most 254 characters")
	}
	a, err := mail.ParseAddress(email)
	if err != nil || a.Address != email || a.Name != "" || !strings.Contains(email[strings.LastIndexByte(email, '@')+1:], ".") {
		return errors.New("email: not a valid address")
	}
	return nil
}

func validPassword(field, pw string) error {
	if n := utf8.RuneCountInString(pw); n < minPasswordLen || n > maxPasswordLen {
		return fmt.Errorf("%s: %d to %d characters", field, minPasswordLen, maxPasswordLen)
	}
	return nil
}

func validFullName(name string) error {
	if n := utf8.RuneCountInString(name); n < 1 || n > maxFullNameLen {
		return fmt.Errorf("full_name: 1 to %d characters", maxFullNameLen)
	}
	return nil
}

// validSecurity checks a normalised question and answer.
func validSecurity(qField, aField, question, answer string) []string {
	var p []string
	if n := utf8.RuneCountInString(question); n < minQuestionLen || n > maxQuestionLen {
		p = append(p, fmt.Sprintf("%s: %d to %d characters", qField, minQuestionLen, maxQuestionLen))
	}
	if n := utf8.RuneCountInString(answer); n < 1 || n > maxAnswerLen {
		p = append(p, fmt.Sprintf("%s: required, at most %d characters", aField, maxAnswerLen))
	}
	return p
}

// Failed-attempt limiting for sign-in and password recovery: after
// maxFailures wrong answers for one key (purpose + email) the key is
// locked for lockoutFor. It is kept in memory (per server process).
const (
	maxFailures = 5
	lockoutFor  = 15 * time.Minute
	maxLimitKey = 10_000
)

type attemptLimiter struct {
	mu sync.Mutex
	m  map[string]*attempts
}

type attempts struct {
	fails int
	until time.Time // locked until
	last  time.Time
}

func newAttemptLimiter() *attemptLimiter { return &attemptLimiter{m: make(map[string]*attempts)} }

// locked returns how long key stays locked (0 = not locked).
func (l *attemptLimiter) locked(key string, now time.Time) time.Duration {
	l.mu.Lock()
	defer l.mu.Unlock()
	if a := l.m[key]; a != nil && now.Before(a.until) {
		return a.until.Sub(now)
	}
	return 0
}

// fail records a failure; it returns true when this one locked the key.
func (l *attemptLimiter) fail(key string, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.m) >= maxLimitKey {
		for k, a := range l.m {
			if now.Sub(a.last) > lockoutFor && !now.Before(a.until) {
				delete(l.m, k)
			}
		}
	}
	a := l.m[key]
	if a == nil || (now.Sub(a.last) > lockoutFor && !now.Before(a.until)) {
		a = &attempts{}
		l.m[key] = a
	}
	a.fails++
	a.last = now
	if a.fails >= maxFailures {
		a.fails = 0
		a.until = now.Add(lockoutFor)
		return true
	}
	return false
}

// reset forgets key (after a success).
func (l *attemptLimiter) reset(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.m, key)
}
