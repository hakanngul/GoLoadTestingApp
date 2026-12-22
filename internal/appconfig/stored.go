package appconfig

import (
	"fmt"
	"strings"

	"github.com/hakanngul/GoLoadTestingApp/internal/allowlist"
	"github.com/hakanngul/GoLoadTestingApp/internal/model"
)

// ParseAllowlist builds a list from entries. It must have at least one
// entry; "*" is accepted here (the API asks for a confirmation first).
func ParseAllowlist(entries []string) (*allowlist.List, error) {
	var clean []string
	for _, e := range entries {
		if e = strings.TrimSpace(e); e != "" {
			clean = append(clean, e)
		}
	}
	if len(clean) == 0 {
		return nil, fmt.Errorf("at least one entry is required (a host name, *.domain, IP or CIDR)")
	}
	return allowlist.Parse(strings.Join(clean, ","))
}

// Entries returns the entries of a list ("" gives none).
func Entries(l *allowlist.List) []string {
	if l.Empty() {
		return []string{}
	}
	return strings.Split(l.String(), ",")
}

// ApplyStored overrides the live settings with the values a superadmin
// stored in Settings. A stored value that no longer parses is skipped and
// reported in the returned warnings; the startup value stays in force.
func ApplyStored(rows []model.Setting, l *Live) (applied []string, warnings []string) {
	for _, r := range rows {
		switch r.Key {
		case model.SettingRetention:
			d, err := ParseRetention(r.Value)
			if err != nil {
				warnings = append(warnings, fmt.Sprintf("stored %s: %v", r.Key, err))
				continue
			}
			l.SetRetention(d)
		case model.SettingPublicURL:
			u, err := ParsePublicURL(r.Value)
			if err != nil {
				warnings = append(warnings, fmt.Sprintf("stored %s: %v", r.Key, err))
				continue
			}
			l.SetPublicURL(u)
		case model.SettingAllowlist:
			a, err := ParseAllowlist(strings.Split(r.Value, ","))
			if err != nil {
				warnings = append(warnings, fmt.Sprintf("stored %s: %v", r.Key, err))
				continue
			}
			l.SetAllowlist(a)
		default:
			continue
		}
		applied = append(applied, r.Key)
	}
	return applied, warnings
}
