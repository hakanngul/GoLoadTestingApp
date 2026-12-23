// Package environ applies an environment to a saved test: the test is
// written for the base environment (e.g. stage) and a run in another
// environment (dev, finance, ...) sends the same requests to that
// environment's addresses. See docs/environments-plan.md.
//
// The rewrite works on a copy of the scenario YAML: every scalar value that
// contains a mapped origin gets the environment's origin instead (base_url,
// step paths, header values, bodies, the login request, assertion values),
// and auth.profile is renamed by the profile mapping. Keys and comments are
// kept. In a non-base environment every host the test targets must be one
// of the environment's own: a run never silently goes to the base
// environment. An auth profile that the table does not map keeps its name;
// the auth profile provider then needs a variant of it for the
// environment (docs/auth-profiles.md).
package environ

import (
	"bytes"
	"fmt"
	"net/url"
	"regexp"
	"sort"
	"strings"

	"gopkg.in/yaml.v3"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
	"github.com/hakanngul/GoLoadTestingApp/internal/scenario"
)

// Limits of a configuration.
const (
	MaxEnvironments = 50
	MaxVariables    = 300
	maxTextValue    = 2000
)

var (
	nameRE = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,39}$`)
	keyRE  = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_-]{0,59}$`)
	// refRE finds {{env.KEY}} (spaces inside the braces allowed).
	refRE = regexp.MustCompile(`\{\{\s*env\.([A-Za-z0-9_-]+)\s*\}\}`)
)

// RefPrefix starts every environment reference in a test ("{{env.api}}").
const RefPrefix = "{{env."

// HasRefs reports whether src uses {{env.KEY}} somewhere (it then needs an
// environment to run: the server's, not a file run).
func HasRefs(src string) bool { return refRE.MatchString(src) }

// Defaults is the configuration used until one is saved, after the Locust
// project's locustfiles/utils/hosts.py: one url variable per service with
// the stage (base, default) and dev addresses, and prod disabled and empty
// (its addresses are not known yet). Auth profiles hold their own
// per-environment logins (model.AuthProfile.Environments), so there are no
// profile variables.
func Defaults() model.EnvironmentConfig {
	type row struct{ key, desc, stage, dev string }
	urls := []row{
		{"web", "Web site (UI tests)", "https://www.stage.example.com", "https://www.dev.example.com"},
		{"api", "Site API", "https://api.stage.example.com", "https://api.dev.example.com"},
		{"catalog", "Catalog API", "https://catalog.stage.example.com", "https://catalog.dev.example.com"},
		{"gateway", "Gateway", "https://gateway.stage.example.com", "https://gateway.dev.example.com"},
		{"news", "News API", "https://news.stage.example.com", "https://news.dev.example.com"},
		{"feed", "Feed API", "https://feed.stage.example.com", "https://feed.dev.example.com"},
		{"customer_internal", "Customer internal API", "https://customer-internal-api.stage.example.com", "https://customer-internal-api.dev.example.com"},
		{"comment", "Comment API", "https://comment-api.stage.example.com", "https://comment-api.dev.example.com"},
	}
	cfg := model.EnvironmentConfig{Version: model.EnvironmentConfigVersion, Default: "stage"}
	stage := map[string]string{}
	dev := map[string]string{}
	for _, r := range urls {
		cfg.Variables = append(cfg.Variables, model.EnvVar{Key: r.key, Type: model.EnvVarURL, Description: r.desc})
		stage[r.key], dev[r.key] = r.stage, r.dev
	}
	cfg.Environments = []model.Environment{
		{Name: "stage", Label: "Stage", Description: "Testler stage için yazılır ve burada olduğu gibi çalışır.",
			Enabled: true, Base: true, Values: stage},
		{Name: "dev", Label: "Dev (dev)", Description: "Adresler Locust projesindeki locustfiles/utils/hosts.py dosyasından.",
			Enabled: true, Values: dev},
		{Name: "prod", Label: "Prod", Description: "Kapalı: prod adresleri ve test izni henüz belli değil.",
			Enabled: false, Values: map[string]string{}},
	}
	return Derive(cfg)
}

// NormalizeOrigin returns "scheme://host[:port]" in lower case for an
// absolute http(s) URL without path, query or fragment ("/" is accepted).
func NormalizeOrigin(s string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(s))
	if err != nil || u.Host == "" {
		return "", fmt.Errorf("%q is not an absolute URL like https://api.example.com", s)
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", fmt.Errorf("%q must start with http:// or https://", s)
	}
	if (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" || u.User != nil {
		return "", fmt.Errorf("%q must be only scheme and host (no path, query or user), e.g. https://api.example.com", s)
	}
	return scheme + "://" + strings.ToLower(u.Host), nil
}

// legacyKeys names the services of hosts.py by the first label of their
// stage host, for upgrading version 0/1 configurations.
var legacyKeys = map[string]string{
	"www": "web", "catalog": "catalog", "customer-internal-api": "customer_internal", "comment-api": "comment",
}

// upgrade turns a version 0/1 configuration (per-environment from→to
// mappings) into variables with values. The base environment gets the
// "from" side of every mapping.
func upgrade(cfg *model.EnvironmentConfig) {
	if cfg.Version >= model.EnvironmentConfigVersion {
		return
	}
	cfg.Version = model.EnvironmentConfigVersion
	baseIdx := -1
	for i, e := range cfg.Environments {
		if e.Base {
			baseIdx = i
		}
	}
	keyOf := map[string]string{} // from value -> key
	used := map[string]bool{}
	newKey := func(want string) string {
		want = strings.Trim(regexp.MustCompile(`[^A-Za-z0-9_-]+`).ReplaceAllString(want, "_"), "_-")
		if want == "" || !keyRE.MatchString(want) {
			want = "v_" + want
		}
		k := want
		for n := 2; used[k]; n++ {
			k = fmt.Sprintf("%s_%d", want, n)
		}
		used[k] = true
		return k
	}
	for i := range cfg.Environments {
		e := &cfg.Environments[i]
		if e.Values == nil {
			e.Values = map[string]string{}
		}
		for _, h := range e.Hosts {
			from, err := NormalizeOrigin(h.From)
			if err != nil {
				from = strings.TrimSpace(h.From)
			}
			k, ok := keyOf["u:"+from]
			if !ok {
				label := strings.SplitN(hostOf(from), ".", 2)[0]
				if alias, ok := legacyKeys[label]; ok {
					label = alias
				}
				k = newKey(label)
				keyOf["u:"+from] = k
				cfg.Variables = append(cfg.Variables, model.EnvVar{Key: k, Type: model.EnvVarURL})
				if baseIdx >= 0 {
					if cfg.Environments[baseIdx].Values == nil {
						cfg.Environments[baseIdx].Values = map[string]string{}
					}
					cfg.Environments[baseIdx].Values[k] = from
				}
			}
			e.Values[k] = h.To
		}
		for _, p := range e.Profiles {
			from := strings.TrimSpace(p.From)
			k, ok := keyOf["p:"+from]
			if !ok {
				k = newKey(from)
				keyOf["p:"+from] = k
				cfg.Variables = append(cfg.Variables, model.EnvVar{Key: k, Type: model.EnvVarProfile})
				if baseIdx >= 0 {
					if cfg.Environments[baseIdx].Values == nil {
						cfg.Environments[baseIdx].Values = map[string]string{}
					}
					cfg.Environments[baseIdx].Values[k] = from
				}
			}
			e.Values[k] = p.To
		}
		e.Hosts, e.Profiles = nil, nil
	}
}

// DropInertProfiles removes profile variables that rename nothing: a value
// only in the base environment (or none) maps no profile anywhere. Auth
// profiles keep their per-environment logins themselves, so such rows only
// confused the Environments page (they were the built-in defaults until
// 2026-12). It reports whether something was removed.
func DropInertProfiles(cfg *model.EnvironmentConfig) bool {
	keep := cfg.Variables[:0:0]
	removed := false
	for _, v := range cfg.Variables {
		if v.Type == model.EnvVarProfile {
			used := false
			for _, e := range cfg.Environments {
				if !e.Base && strings.TrimSpace(e.Values[v.Key]) != "" {
					used = true
				}
			}
			if !used {
				removed = true
				for i := range cfg.Environments {
					delete(cfg.Environments[i].Values, v.Key)
				}
				continue
			}
		}
		keep = append(keep, v)
	}
	cfg.Variables = keep
	return removed
}

// Derive fills each environment's Hosts and Profiles from the variables:
// the base environment's value → this environment's value, for every url
// and profile variable both have. The base environment gets none.
func Derive(cfg model.EnvironmentConfig) model.EnvironmentConfig {
	base, _ := cfg.Base()
	envs := make([]model.Environment, len(cfg.Environments))
	for i, e := range cfg.Environments {
		e.Hosts, e.Profiles = []model.HostMapping{}, []model.ProfileMapping{}
		if e.Values == nil {
			e.Values = map[string]string{}
		}
		if !e.Base {
			for _, v := range cfg.Variables {
				from, to := base.Values[v.Key], e.Values[v.Key]
				if from == "" || to == "" {
					continue
				}
				switch v.Type {
				case model.EnvVarURL:
					e.Hosts = append(e.Hosts, model.HostMapping{From: from, To: to})
				case model.EnvVarProfile:
					e.Profiles = append(e.Profiles, model.ProfileMapping{From: from, To: to})
				}
			}
		}
		envs[i] = e
	}
	cfg.Environments = envs
	if cfg.Variables == nil {
		cfg.Variables = []model.EnvVar{}
	}
	return cfg
}

// Validate upgrades and normalizes cfg (origins, trimming, empty maps) and
// reports every problem as "path: message". Derived Hosts and Profiles are
// dropped (Derive recomputes them).
func Validate(cfg *model.EnvironmentConfig) []string {
	upgrade(cfg)
	var d []string
	add := func(f string, a ...any) { d = append(d, fmt.Sprintf(f, a...)) }

	if len(cfg.Variables) > MaxVariables {
		add("variables: at most %d", MaxVariables)
	}
	types := map[string]string{}
	for i := range cfg.Variables {
		v := &cfg.Variables[i]
		p := fmt.Sprintf("variables[%d]", i)
		v.Key, v.Description = strings.TrimSpace(v.Key), strings.TrimSpace(v.Description)
		switch {
		case !keyRE.MatchString(v.Key):
			add("%s.key: %q must start with a letter and use only letters, digits, '_' or '-' (at most 60)", p, v.Key)
		case types[v.Key] != "":
			add("%s.key: %q is used twice", p, v.Key)
		}
		switch v.Type {
		case model.EnvVarURL, model.EnvVarProfile, model.EnvVarText:
		default:
			add("%s.type: must be %q, %q or %q, got %q", p, model.EnvVarURL, model.EnvVarProfile, model.EnvVarText, v.Type)
		}
		if len(v.Description) > 500 {
			add("%s.description: at most 500 characters", p)
		}
		if types[v.Key] == "" {
			types[v.Key] = v.Type // the first one counts
		}
	}

	if len(cfg.Environments) == 0 {
		add("environments: at least one environment is needed")
	}
	if len(cfg.Environments) > MaxEnvironments {
		add("environments: at most %d", MaxEnvironments)
	}
	seen := map[string]bool{}
	bases := 0
	for i := range cfg.Environments {
		e := &cfg.Environments[i]
		p := fmt.Sprintf("environments[%d]", i)
		e.Name, e.Label, e.Description = strings.TrimSpace(e.Name), strings.TrimSpace(e.Label), strings.TrimSpace(e.Description)
		e.Hosts, e.Profiles = nil, nil
		if !nameRE.MatchString(e.Name) {
			add("%s.name: %q must be 1-40 lower-case letters, digits or '-', starting with a letter or digit", p, e.Name)
		} else if seen[e.Name] {
			add("%s.name: %q is used twice", p, e.Name)
		}
		seen[e.Name] = true
		if len(e.Label) > 100 {
			add("%s.label: at most 100 characters", p)
		}
		if len(e.Description) > 1000 {
			add("%s.description: at most 1000 characters", p)
		}
		if e.Base {
			bases++
			if !e.Enabled {
				add("%s.enabled: the base environment cannot be disabled", p)
			}
		}
		vals := map[string]string{}
		keys := make([]string, 0, len(e.Values))
		for k := range e.Values {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		byValue := map[string]string{}
		for _, k := range keys {
			raw := strings.TrimSpace(e.Values[k])
			vp := fmt.Sprintf("%s.values.%s", p, k)
			t, ok := types[k]
			if !ok {
				add("%s: %q is not a variable (add it to the table first)", vp, k)
				continue
			}
			if raw == "" {
				continue
			}
			switch t {
			case model.EnvVarURL:
				o, err := NormalizeOrigin(raw)
				if err != nil {
					add("%s: %v", vp, err)
					continue
				}
				raw = o
			case model.EnvVarText:
				if len(raw) > maxTextValue {
					add("%s: at most %d characters", vp, maxTextValue)
				}
			}
			if e.Base && t != model.EnvVarText {
				if other, dup := byValue[t+"\x00"+raw]; dup {
					add("%s: %q is also the value of %s; in the base environment every address and profile must belong to one variable", vp, raw, other)
				}
				byValue[t+"\x00"+raw] = k
			}
			vals[k] = raw
		}
		e.Values = vals
	}
	if len(cfg.Environments) > 0 && bases != 1 {
		add("environments: exactly one environment must be the base (the one the tests are written for), found %d", bases)
	}
	cfg.Default = strings.TrimSpace(cfg.Default)
	if def, ok := cfg.Find(cfg.Default); !ok {
		add("default: %q is not one of the environments", cfg.Default)
	} else if !def.Enabled {
		add("default: %q is disabled", cfg.Default)
	}
	if cfg.Variables == nil {
		cfg.Variables = []model.EnvVar{}
	}
	return d
}

// Error is a problem applying an environment to a test; Details lists
// every reason (a run is refused).
type Error struct {
	Env     string
	Details []string
}

func (e *Error) Error() string {
	return fmt.Sprintf("environment %s: %s", e.Env, strings.Join(e.Details, "; "))
}

// Result is the outcome of ApplyResult.
type Result struct {
	// YAML is the scenario for the environment.
	YAML string
	// ProfileRenamed reports that auth.profile was replaced by the
	// environment's profile of the mapping table.
	ProfileRenamed bool
	// ProfileOwn reports that auth.profile already is one of the
	// environment's own profile values.
	ProfileOwn bool
}

// UseTopProfile reports that the auth profile is the environment's own
// (renamed by the table or written as such): its top-level login settings
// apply, not a variant.
func (r Result) UseTopProfile() bool { return r.ProfileRenamed || r.ProfileOwn }

// Apply returns src for a run in env (taken from cfg, see Derive):
//
//  1. every {{env.KEY}} becomes env's value of KEY (an unknown key or a
//     value missing in env refuses the run);
//  2. outside the base environment, the base environment's addresses
//     written in the test become env's (Hosts), and auth.profile is
//     renamed when the table maps it (Profiles); every host the test then
//     targets must be one of env's addresses.
//
// An auth profile that is not mapped keeps its name: whether it can log in
// to env is decided by the auth profile provider (a variant of the profile
// for env). A base-environment test without references is returned
// unchanged.
func Apply(src string, cfg model.EnvironmentConfig, env model.Environment) (string, error) {
	r, err := ApplyResult(src, cfg, env)
	return r.YAML, err
}

// ApplyResult is Apply that also reports what happened to auth.profile.
func ApplyResult(src string, cfg model.EnvironmentConfig, env model.Environment) (Result, error) {
	if !env.Enabled {
		return Result{}, &Error{Env: env.Name, Details: []string{"the environment is disabled"}}
	}
	if env.Base && !HasRefs(src) {
		return Result{YAML: src}, nil
	}
	var doc yaml.Node
	if err := yaml.Unmarshal([]byte(src), &doc); err != nil {
		return Result{}, fmt.Errorf("scenario: %w", err)
	}
	var details []string
	var res Result
	missing := map[string]bool{}
	walkScalars(&doc, func(n *yaml.Node) {
		n.Value = refRE.ReplaceAllStringFunc(n.Value, func(m string) string {
			key := refRE.FindStringSubmatch(m)[1]
			if _, ok := cfg.Var(key); !ok {
				if !missing["u"+key] {
					details = append(details, fmt.Sprintf("{{env.%s}}: there is no variable %q (Settings › Environments)", key, key))
				}
				missing["u"+key] = true
				return m
			}
			v := env.Values[key]
			if v == "" {
				if !missing["e"+key] {
					details = append(details, fmt.Sprintf("{{env.%s}} has no value in this environment (Settings › Environments)", key))
				}
				missing["e"+key] = true
				return m
			}
			return v
		})
	})
	if !env.Base {
		reps := replacements(env.Hosts)
		walkScalars(&doc, func(n *yaml.Node) {
			for _, r := range reps {
				n.Value = replaceOrigin(n.Value, r.from, r.to)
			}
		})
		if prof := authProfileNode(&doc); prof != nil && strings.TrimSpace(prof.Value) != "" && !strings.Contains(prof.Value, RefPrefix) {
			name := strings.TrimSpace(prof.Value)
			for _, v := range cfg.Variables {
				if v.Type == model.EnvVarProfile && env.Values[v.Key] == name {
					res.ProfileOwn = true
				}
			}
			if !res.ProfileOwn {
				for _, m := range env.Profiles {
					if m.From == name {
						prof.Value, res.ProfileRenamed = m.To, true
					}
				}
			}
		}
	}
	if len(details) > 0 {
		return Result{}, &Error{Env: env.Name, Details: details}
	}
	var buf bytes.Buffer
	enc := yaml.NewEncoder(&buf)
	enc.SetIndent(2)
	if err := enc.Encode(&doc); err != nil {
		return Result{}, fmt.Errorf("scenario: %w", err)
	}
	_ = enc.Close()
	out := buf.String()
	sc, err := scenario.Parse([]byte(out))
	if err != nil {
		return Result{}, fmt.Errorf("scenario in environment %s: %w", env.Name, err)
	}
	res.YAML = out
	if env.Base {
		return res, nil
	}
	own := map[string]bool{}
	for _, v := range cfg.Variables {
		if v.Type == model.EnvVarURL && env.Values[v.Key] != "" {
			own[hostOf(env.Values[v.Key])] = true
		}
	}
	var unmapped []string
	for _, u := range sc.TargetURLs() {
		if h := hostOf(u); h != "" && !own[h] && !contains(unmapped, h) {
			unmapped = append(unmapped, h)
		}
	}
	sort.Strings(unmapped)
	for _, h := range unmapped {
		details = append(details, fmt.Sprintf("%s is not an address of this environment (Settings › Environments)", h))
	}
	if len(details) > 0 {
		return Result{}, &Error{Env: env.Name, Details: details}
	}
	return res, nil
}

// MapOrigins replaces the base environment's origins in s by hosts' To
// values (what Apply does to every scalar of a test), e.g. a login URL.
func MapOrigins(s string, hosts []model.HostMapping) string {
	for _, r := range replacements(hosts) {
		s = replaceOrigin(s, r.from, r.to)
	}
	return s
}

// ExpandRefs replaces every {{env.KEY}} in s by values[KEY]. missing is
// the first key that has no (or an empty) value, "" when all were set; s
// is then returned unchanged.
func ExpandRefs(s string, values map[string]string) (out, missing string) {
	out = refRE.ReplaceAllStringFunc(s, func(m string) string {
		key := refRE.FindStringSubmatch(m)[1]
		if values[key] == "" {
			if missing == "" {
				missing = key
			}
			return m
		}
		return values[key]
	})
	if missing != "" {
		return s, missing
	}
	return out, ""
}

// Origin returns "scheme://host[:port]" in lower case of an absolute http(s)
// URL, "" for anything else.
func Origin(s string) string {
	u, err := url.Parse(strings.TrimSpace(s))
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return ""
	}
	return strings.ToLower(u.Scheme) + "://" + strings.ToLower(u.Host)
}

// HasRefPrefix reports whether s starts with an {{env.KEY}} reference.
func HasRefPrefix(s string) bool {
	loc := refRE.FindStringIndex(strings.TrimSpace(s))
	return loc != nil && loc[0] == 0
}

type replacement struct{ from, to string }

// replacements lists the strings to replace: each origin, and its
// WebSocket form (wss:// for https, ws:// for http). Longer origins go
// first so that https://a.b.c:8443 is not cut by https://a.b.c.
func replacements(hosts []model.HostMapping) []replacement {
	var out []replacement
	for _, h := range hosts {
		out = append(out, replacement{h.From, h.To})
		out = append(out, replacement{wsForm(h.From), wsForm(h.To)})
	}
	sort.SliceStable(out, func(i, j int) bool { return len(out[i].from) > len(out[j].from) })
	return out
}

// replaceOrigin replaces every occurrence of origin in s that is a whole
// origin: case-insensitive, and not followed by a character that would make
// it a different host or port (a letter, digit, '-', '.', ':' or '_').
// "https://api.x.de" is replaced in "https://api.x.de/a?b" but not in
// "https://api.x.dev" or "https://api.x.de:8443".
func replaceOrigin(s, origin, to string) string {
	if origin == "" {
		return s
	}
	lower := strings.ToLower(s)
	if len(lower) != len(s) { // non-ASCII text changed length: match exactly
		lower = s
	}
	var b strings.Builder
	i := 0
	for {
		j := strings.Index(lower[i:], origin)
		if j < 0 {
			break
		}
		j += i
		end := j + len(origin)
		if end < len(s) && isHostChar(s[end]) {
			b.WriteString(s[i:end])
			i = end
			continue
		}
		b.WriteString(s[i:j])
		b.WriteString(to)
		i = end
	}
	if i == 0 {
		return s
	}
	b.WriteString(s[i:])
	return b.String()
}

func isHostChar(c byte) bool {
	return c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '.' || c == ':' || c == '_'
}

func wsForm(origin string) string {
	switch {
	case strings.HasPrefix(origin, "https://"):
		return "wss://" + strings.TrimPrefix(origin, "https://")
	case strings.HasPrefix(origin, "http://"):
		return "ws://" + strings.TrimPrefix(origin, "http://")
	}
	return origin
}

// hostOf returns the lower-case host[:port] of an absolute URL, "" if none.
func hostOf(s string) string {
	u, err := url.Parse(strings.TrimSpace(s))
	if err != nil {
		return ""
	}
	return strings.ToLower(u.Host)
}

func contains(v []string, s string) bool {
	for _, x := range v {
		if x == s {
			return true
		}
	}
	return false
}

// walkScalars calls f for every scalar value node (never for mapping keys).
func walkScalars(n *yaml.Node, f func(*yaml.Node)) {
	switch n.Kind {
	case yaml.DocumentNode, yaml.SequenceNode:
		for _, c := range n.Content {
			walkScalars(c, f)
		}
	case yaml.MappingNode:
		for i := 1; i < len(n.Content); i += 2 {
			walkScalars(n.Content[i], f)
		}
	case yaml.ScalarNode:
		f(n)
	case yaml.AliasNode:
		// Aliases point at nodes visited through their anchor.
	}
}

// authProfileNode returns the value node of auth.profile, nil if absent.
func authProfileNode(doc *yaml.Node) *yaml.Node {
	if doc.Kind != yaml.DocumentNode || len(doc.Content) == 0 {
		return nil
	}
	auth := mapValue(doc.Content[0], "auth")
	if auth == nil {
		return nil
	}
	p := mapValue(auth, "profile")
	if p == nil || p.Kind != yaml.ScalarNode {
		return nil
	}
	return p
}

func mapValue(m *yaml.Node, key string) *yaml.Node {
	if m == nil || m.Kind != yaml.MappingNode {
		return nil
	}
	for i := 0; i+1 < len(m.Content); i += 2 {
		if m.Content[i].Value == key {
			return m.Content[i+1]
		}
	}
	return nil
}
