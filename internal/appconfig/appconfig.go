// Package appconfig holds the settings that can change while the server
// runs: the target allowlist, the data retention and the public URL. serve
// builds one Live from its flags / environment, lets stored settings
// override them, and hands it to the runner (allowlist), the retention
// loop, the notifier (public URL) and the API (Settings > General).
package appconfig

import (
	"fmt"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/allowlist"
)

// MinRetention is the shortest accepted retention: a typo such as "90m"
// for "90d" must not wipe the run history.
const MinRetention = time.Hour

// ParseRetention parses a retention age: a Go duration ("720h", "90m")
// optionally led by whole days ("90d", "1d12h"). "" and "0" mean 0
// (keep forever). Anything else must be at least MinRetention.
func ParseRetention(v string) (time.Duration, error) {
	v = strings.TrimSpace(v)
	if v == "" || v == "0" {
		return 0, nil
	}
	var d time.Duration
	rest := v
	if i := strings.IndexByte(v, 'd'); i >= 0 {
		days, err := strconv.ParseUint(v[:i], 10, 32)
		if err != nil {
			return 0, fmt.Errorf("invalid duration %q: want e.g. 90d, 36h or 1d12h", v)
		}
		d = time.Duration(days) * 24 * time.Hour
		rest = v[i+1:]
	}
	if rest != "" {
		x, err := time.ParseDuration(rest)
		if err != nil || x < 0 {
			return 0, fmt.Errorf("invalid duration %q: want e.g. 90d, 36h or 1d12h", v)
		}
		d += x
	}
	if d < MinRetention {
		return 0, fmt.Errorf("duration %q is below the 1h minimum", v)
	}
	return d, nil
}

// FormatRetention renders d as days when it is a whole number of days; ""
// for 0 (keep forever).
func FormatRetention(d time.Duration) string {
	switch {
	case d <= 0:
		return ""
	case d%(24*time.Hour) == 0:
		return fmt.Sprintf("%dd", d/(24*time.Hour))
	default:
		return d.String()
	}
}

// ParsePublicURL validates and normalises a public base URL: "" (none) or
// an absolute http(s) URL without query or fragment; a trailing slash is
// dropped.
func ParsePublicURL(v string) (string, error) {
	v = strings.TrimSpace(v)
	if v == "" {
		return "", nil
	}
	if len(v) > 2048 {
		return "", fmt.Errorf("public URL must be at most 2048 characters")
	}
	u, err := parseAbs(v)
	if err != nil {
		return "", err
	}
	return strings.TrimRight(u, "/"), nil
}

// Live is the set of runtime-changeable settings. It is safe for
// concurrent use; the zero value is not usable, call New.
type Live struct {
	allow     atomic.Pointer[allowlist.List]
	retention atomic.Int64 // time.Duration
	publicURL atomic.Pointer[string]

	mu      sync.Mutex
	changed chan struct{} // 1-buffered; pinged when the retention changes
}

// New returns a Live with the given initial values.
func New(allow *allowlist.List, retention time.Duration, publicURL string) *Live {
	l := &Live{changed: make(chan struct{}, 1)}
	l.allow.Store(allow)
	l.retention.Store(int64(retention))
	l.publicURL.Store(&publicURL)
	return l
}

// Check is the runner's target check (allowlist.List.Check on the current
// list). It is safe to hand out as a func value: it always uses the list
// that is current when it is called.
func (l *Live) Check(rawURL string) error { return l.allow.Load().Check(rawURL) }

// Allowlist returns the current list.
func (l *Live) Allowlist() *allowlist.List { return l.allow.Load() }

// SetAllowlist replaces the list.
func (l *Live) SetAllowlist(a *allowlist.List) { l.allow.Store(a) }

// Retention returns the current retention (0 = keep forever).
func (l *Live) Retention() time.Duration { return time.Duration(l.retention.Load()) }

// SetRetention replaces the retention and wakes the retention loop, which
// then prunes with the new value right away.
func (l *Live) SetRetention(d time.Duration) {
	l.retention.Store(int64(d))
	select {
	case l.changed <- struct{}{}:
	default:
	}
}

// RetentionChanged receives a value after every SetRetention.
func (l *Live) RetentionChanged() <-chan struct{} { return l.changed }

// PublicURL returns the current public base URL ("" = none).
func (l *Live) PublicURL() string { return *l.publicURL.Load() }

// SetPublicURL replaces the public base URL (see ParsePublicURL).
func (l *Live) SetPublicURL(v string) { l.publicURL.Store(&v) }
