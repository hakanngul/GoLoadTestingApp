package environ

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
	"github.com/hakanngul/GoLoadTestingApp/internal/scenario"
)

// A migrated test: hard-codes the stage addresses and the stage profile.
const stageAPI = `# Converted from locust (a comment mentioning https://api.stage.example.com stays)
name: API · Catalog · CreateItem
target:
  base_url: https://api.stage.example.com
load:
  model: closed
  stages:
  - {duration: 10s, target: 2}
auth:
  profile: example-stage-member
steps:
- name: launch
  method: POST
  path: /v3/CreateItem
  headers:
    token: '{{token}}'
    Origin: https://www.stage.example.com
  body: '{"homeUrl": "https://www.stage.example.com/de/slots", "other": "https://www.stage.example.dev/x"}'
  assert:
  - {type: status, value: "200"}
- name: socket
  type: ws
  path: wss://api.stage.example.com/hub
  ws:
    hold: 1s
`

// A new-style test: everything environment-specific is a {{env.KEY}}.
const keyed = `name: API · Catalog · Keyed
target:
  base_url: '{{env.api}}'
load:
  model: closed
  stages:
  - {duration: 10s, target: 2}
auth:
  profile: '{{env.member}}'
steps:
- name: game
  path: /v1/Games/{{env.game_id}}?lang={{ env.lang }}
  headers:
    Origin: '{{env.web}}'
`

// cfg: stage (base) and dev, with url, profile and text variables.
func cfg() model.EnvironmentConfig {
	c := model.EnvironmentConfig{Version: model.EnvironmentConfigVersion, Default: "stage",
		Variables: []model.EnvVar{
			{Key: "api", Type: model.EnvVarURL},
			{Key: "web", Type: model.EnvVarURL},
			{Key: "member", Type: model.EnvVarProfile},
			{Key: "game_id", Type: model.EnvVarText},
			{Key: "lang", Type: model.EnvVarText},
		},
		Environments: []model.Environment{
			{Name: "stage", Enabled: true, Base: true, Values: map[string]string{
				"api": "https://api.stage.example.com", "web": "https://www.stage.example.com",
				"member": "example-stage-member", "game_id": "95861", "lang": "de"}},
			{Name: "dev", Enabled: true, Values: map[string]string{
				"api": "https://api.dev.example.com", "web": "https://www.dev.example.com",
				"member": "example-dev-member", "game_id": "123", "lang": "tr"}},
		},
	}
	if d := Validate(&c); len(d) > 0 {
		panic(strings.Join(d, "; "))
	}
	return Derive(c)
}

func env(t *testing.T, c model.EnvironmentConfig, name string) model.Environment {
	t.Helper()
	e, err := Resolve(c, name)
	if err != nil {
		t.Fatal(err)
	}
	return e
}

func TestDeriveFromValues(t *testing.T) {
	c := cfg()
	dev := env(t, c, "dev")
	if len(dev.Hosts) != 2 || dev.Hosts[0] != (model.HostMapping{From: "https://api.stage.example.com", To: "https://api.dev.example.com"}) {
		t.Fatalf("hosts = %+v", dev.Hosts)
	}
	if len(dev.Profiles) != 1 || dev.Profiles[0].To != "example-dev-member" {
		t.Fatalf("profiles = %+v", dev.Profiles)
	}
	if st := env(t, c, "stage"); len(st.Hosts) != 0 || len(st.Profiles) != 0 {
		t.Fatalf("base has mappings: %+v", st)
	}
}

func TestApplyHardCodedStageTestInDev(t *testing.T) {
	c := cfg()
	out, err := Apply(stageAPI, c, env(t, c, "dev"))
	if err != nil {
		t.Fatalf("Apply: %v", err)
	}
	sc, err := scenario.Parse([]byte(out))
	if err != nil {
		t.Fatalf("result does not parse: %v\n%s", err, out)
	}
	if sc.Target.BaseURL != "https://api.dev.example.com" || sc.Auth.Profile != "example-dev-member" {
		t.Errorf("base_url %q, profile %q", sc.Target.BaseURL, sc.Auth.Profile)
	}
	st := sc.Steps[0]
	if st.Headers["Origin"] != "https://www.dev.example.com" || st.Headers["token"] != "{{token}}" {
		t.Errorf("headers = %v", st.Headers)
	}
	if !strings.Contains(st.Body, `"homeUrl": "https://www.dev.example.com/de/slots"`) || !strings.Contains(st.Body, "https://www.stage.example.dev/x") {
		t.Errorf("body = %s", st.Body)
	}
	if sc.Steps[1].Path != "wss://api.dev.example.com/hub" {
		t.Errorf("ws path = %q", sc.Steps[1].Path)
	}
	if !strings.Contains(out, "# Converted from locust") {
		t.Errorf("comment lost")
	}
}

func TestApplyKeyedTestInEveryEnvironment(t *testing.T) {
	c := cfg()
	for name, want := range map[string][4]string{
		"stage": {"https://api.stage.example.com", "example-stage-member", "/v1/Games/95861?lang=de", "https://www.stage.example.com"},
		"dev":   {"https://api.dev.example.com", "example-dev-member", "/v1/Games/123?lang=tr", "https://www.dev.example.com"},
	} {
		out, err := Apply(keyed, c, env(t, c, name))
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		sc, err := scenario.Parse([]byte(out))
		if err != nil {
			t.Fatalf("%s: %v\n%s", name, err, out)
		}
		got := [4]string{sc.Target.BaseURL, sc.Auth.Profile, sc.Steps[0].Path, sc.Steps[0].Headers["Origin"]}
		if got != want {
			t.Errorf("%s: got %v, want %v", name, got, want)
		}
		if scenario.UsesEnv([]byte(out)) {
			t.Errorf("%s: references left:\n%s", name, out)
		}
	}
}

func TestApplyBaseWithoutRefsIsUnchanged(t *testing.T) {
	c := cfg()
	out, err := Apply(stageAPI, c, env(t, c, "stage"))
	if err != nil || out != stageAPI {
		t.Fatalf("base environment changed the test (err %v)", err)
	}
}

func TestApplyRefusals(t *testing.T) {
	c := cfg()
	dev := env(t, c, "dev")

	// A value missing in dev, an unknown key.
	y := strings.Replace(keyed, "{{env.game_id}}", "{{env.nope}}", 1)
	d := dev
	d.Values = map[string]string{"api": dev.Values["api"], "web": dev.Values["web"], "member": "example-dev-member"}
	_, err := Apply(y, c, d)
	var e *Error
	if !errors.As(err, &e) {
		t.Fatalf("err = %v", err)
	}
	j := strings.Join(e.Details, "\n")
	if !strings.Contains(j, `there is no variable "nope"`) || !strings.Contains(j, "{{env.lang}} has no value in this environment") {
		t.Fatalf("details = %v", e.Details)
	}

	// A hard-coded host that is not an environment address.
	other := strings.Replace(stageAPI, "https://www.stage.example.com/de/slots", "x", 1)
	other = strings.Replace(other, "Origin: https://www.stage.example.com", "Origin: x", 1)
	other = strings.Replace(other, "base_url: https://api.stage.example.com", "base_url: https://payments.stage.example.com", 1)
	if _, err := Apply(other, c, dev); err == nil || !strings.Contains(err.Error(), "payments.stage.example.com is not an address of this environment") {
		t.Fatalf("unmapped host: %v", err)
	}

	// Disabled, and an empty enabled environment never runs the stage test.
	off := dev
	off.Enabled = false
	if _, err := Apply(stageAPI, c, off); err == nil || !strings.Contains(err.Error(), "disabled") {
		t.Fatalf("disabled: %v", err)
	}
	if _, err := Apply(stageAPI, c, model.Environment{Name: "prod", Enabled: true}); err == nil {
		t.Fatal("an empty environment ran the stage test")
	}
}

// A profile the table does not map is no longer refused: it keeps its name
// and the auth profile provider decides (a variant for the environment).
func TestApplyUnmappedProfileKeepsName(t *testing.T) {
	c := cfg()
	dev := env(t, c, "dev")
	noProf := dev
	noProf.Values = map[string]string{"api": dev.Values["api"], "web": dev.Values["web"]}
	c2 := c
	c2.Environments = []model.Environment{c.Environments[0], noProf}
	c2 = Derive(c2)
	r, err := ApplyResult(stageAPI, c2, env(t, c2, "dev"))
	if err != nil {
		t.Fatalf("unmapped profile refused: %v", err)
	}
	if r.ProfileRenamed || r.ProfileOwn || r.UseTopProfile() {
		t.Errorf("result = %+v, want the profile untouched", r)
	}
	sc, err := scenario.Parse([]byte(r.YAML))
	if err != nil || sc.Auth.Profile != "example-stage-member" {
		t.Errorf("profile = %v (err %v)", sc.Auth, err)
	}
}

func TestApplyResultProfileFlags(t *testing.T) {
	c := cfg()
	r, err := ApplyResult(stageAPI, c, env(t, c, "dev"))
	if err != nil || !r.ProfileRenamed || r.ProfileOwn || !r.UseTopProfile() {
		t.Errorf("renamed by the table: %+v, %v", r, err)
	}
	own := strings.Replace(stageAPI, "example-stage-member", "example-dev-member", 1)
	r, err = ApplyResult(own, c, env(t, c, "dev"))
	if err != nil || r.ProfileRenamed || !r.ProfileOwn || !r.UseTopProfile() {
		t.Errorf("the environment's own profile: %+v, %v", r, err)
	}
	r, err = ApplyResult(keyed, c, env(t, c, "dev"))
	if err != nil || !r.ProfileOwn {
		t.Errorf("{{env.member}}: %+v, %v", r, err)
	}
	r, err = ApplyResult(stageAPI, c, env(t, c, "stage"))
	if err != nil || r.UseTopProfile() {
		t.Errorf("base: %+v, %v", r, err)
	}
}

func TestHelpers(t *testing.T) {
	if got := MapOrigins("https://api.stage.example.com/auth/login", []model.HostMapping{{From: "https://api.stage.example.com", To: "https://api.dev.example.com"}}); got != "https://api.dev.example.com/auth/login" {
		t.Errorf("MapOrigins = %q", got)
	}
	if got, miss := ExpandRefs("{{env.api}}/x/{{ env.lang }}", map[string]string{"api": "https://a.b", "lang": "tr"}); got != "https://a.b/x/tr" || miss != "" {
		t.Errorf("ExpandRefs = %q, %q", got, miss)
	}
	if got, miss := ExpandRefs("{{env.api}}/x", nil); got != "{{env.api}}/x" || miss != "api" {
		t.Errorf("ExpandRefs missing = %q, %q", got, miss)
	}
	for in, want := range map[string]string{"HTTPS://Api.X.de:8443/p?q": "https://api.x.de:8443", "api.x.de": "", "ftp://x.de": ""} {
		if got := Origin(in); got != want {
			t.Errorf("Origin(%q) = %q, want %q", in, got, want)
		}
	}
	if !HasRefPrefix(" {{env.api}}/x") || HasRefPrefix("https://x/{{env.api}}") {
		t.Error("HasRefPrefix")
	}
}

func TestReplaceOrigin(t *testing.T) {
	cases := []struct{ in, want string }{
		{"https://a.x.de/p?q", "https://b.y.de/p?q"},
		{"HTTPS://A.X.DE/p", "https://b.y.de/p"},
		{"https://a.x.dev/p", "https://a.x.dev/p"},
		{"https://a.x.de:8443/p", "https://a.x.de:8443/p"},
		{`{"u":"https://a.x.de","v":"https://a.x.de/z"}`, `{"u":"https://b.y.de","v":"https://b.y.de/z"}`},
		{"no url", "no url"},
	}
	for _, c := range cases {
		if got := replaceOrigin(c.in, "https://a.x.de", "https://b.y.de"); got != c.want {
			t.Errorf("replaceOrigin(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}

func TestDefaults(t *testing.T) {
	c := Defaults()
	if d := Validate(&c); len(d) != 0 {
		t.Fatalf("defaults invalid: %v", d)
	}
	c = Derive(c)
	stage, _ := c.Find("stage")
	if stage.Values["api"] != "https://api.stage.example.com" || !stage.Base {
		t.Fatalf("stage = %+v", stage)
	}
	dev, _ := c.Find("dev")
	if len(dev.Hosts) != 8 || len(dev.Profiles) != 0 {
		t.Fatalf("dev: %d hosts, %d profiles; want the 8 of hosts.py and none", len(dev.Hosts), len(dev.Profiles))
	}
	if p, _ := c.Find("prod"); p.Enabled || len(p.Values) != 0 {
		t.Fatal("prod must start disabled and empty")
	}
	for _, v := range c.Variables {
		if v.Type == model.EnvVarProfile {
			t.Fatalf("defaults have profile variable %q: auth profiles hold their environments", v.Key)
		}
	}
}

// Profile variables that rename nothing (a value only in the base
// environment) are dropped; one that maps a profile in another environment
// stays.
func TestDropInertProfiles(t *testing.T) {
	c := model.EnvironmentConfig{Version: 2, Default: "stage",
		Variables: []model.EnvVar{
			{Key: "api", Type: model.EnvVarURL},
			{Key: "member", Type: model.EnvVarProfile},
			{Key: "finance_login", Type: model.EnvVarProfile},
		},
		Environments: []model.Environment{
			{Name: "stage", Enabled: true, Base: true, Values: map[string]string{"api": "https://a.x.de", "member": "stage-member", "finance_login": "stage-fin"}},
			{Name: "finance", Enabled: true, Values: map[string]string{"api": "https://f.x.de", "finance_login": "fin-special"}},
		}}
	if !DropInertProfiles(&c) {
		t.Fatal("nothing dropped")
	}
	if len(c.Variables) != 2 || c.Variables[0].Key != "api" || c.Variables[1].Key != "finance_login" {
		t.Fatalf("variables = %+v", c.Variables)
	}
	if _, ok := c.Environments[0].Values["member"]; ok {
		t.Fatal("the dropped variable's value stayed")
	}
	if DropInertProfiles(&c) {
		t.Fatal("second call dropped again")
	}
}

func TestValidate(t *testing.T) {
	bad := model.EnvironmentConfig{Version: 2, Default: "nope",
		Variables: []model.EnvVar{{Key: "api", Type: model.EnvVarURL}, {Key: "api", Type: "x"}, {Key: "1bad", Type: model.EnvVarText}},
		Environments: []model.Environment{
			{Name: "Stage", Enabled: true, Base: true, Values: map[string]string{"api": "https://a.x/path", "ghost": "v"}},
			{Name: "dev", Enabled: true, Base: true},
			{Name: "dev"},
		}}
	d := strings.Join(Validate(&bad), "\n")
	for _, want := range []string{`variables[1].key: "api" is used twice`, "variables[1].type", "variables[2].key", "environments[0].name",
		"values.api", `values.ghost: "ghost" is not a variable`, "is used twice", "exactly one environment must be the base", `default: "nope"`} {
		if !strings.Contains(d, want) {
			t.Errorf("missing %q in:\n%s", want, d)
		}
	}

	dup := cfg()
	dup.Variables = append(dup.Variables, model.EnvVar{Key: "api2", Type: model.EnvVarURL})
	dup.Environments[0].Values["api2"] = "https://api.stage.example.com"
	if d := strings.Join(Validate(&dup), " "); !strings.Contains(d, "every address and profile must belong to one variable") {
		t.Fatalf("duplicate base address accepted: %s", d)
	}

	norm := cfg()
	norm.Environments[1].Values["api"] = " HTTPS://API.Y.DE/ "
	if d := Validate(&norm); len(d) != 0 {
		t.Fatalf("valid config rejected: %v", d)
	}
	if norm.Environments[1].Values["api"] != "https://api.y.de" {
		t.Fatalf("origin not normalized: %q", norm.Environments[1].Values["api"])
	}
}

// A version 1 configuration (from→to mappings per environment, what the
// first release stored) becomes variables with values; nothing is lost.
func TestUpgradeVersion1(t *testing.T) {
	const v1 = `{"default":"stage","environments":[
	 {"name":"stage","label":"Stage","enabled":true,"base":true,"hosts":[],"profiles":[]},
	 {"name":"dev","enabled":true,"hosts":[
	   {"from":"https://www.stage.example.com","to":"https://www.dev.example.com"},
	   {"from":"https://api.stage.example.com","to":"https://api.dev.example.com"},
	   {"from":"https://catalog.stage.example.com","to":"https://catalog.dev.example.com"}],
	  "profiles":[{"from":"example-stage-member","to":"example-dev-member"}]},
	 {"name":"localdev","enabled":true,"hosts":[{"from":"http://127.0.0.1:18991","to":"http://127.0.0.1:18992"}],"profiles":[]},
	 {"name":"prod","enabled":false,"hosts":[],"profiles":[]}]}`
	var c model.EnvironmentConfig
	if err := json.Unmarshal([]byte(v1), &c); err != nil {
		t.Fatal(err)
	}
	if d := Validate(&c); len(d) != 0 {
		t.Fatalf("upgraded config invalid: %v", d)
	}
	c = Derive(c)
	if c.Version != model.EnvironmentConfigVersion {
		t.Fatalf("version = %d", c.Version)
	}
	keys := []string{}
	for _, v := range c.Variables {
		keys = append(keys, v.Key+":"+v.Type)
	}
	if got := strings.Join(keys, ","); got != "web:url,api:url,catalog:url,example-stage-member:profile,v_127:url" {
		t.Fatalf("variables = %s", got)
	}
	stage, _ := c.Find("stage")
	dev, _ := c.Find("dev")
	if stage.Values["web"] != "https://www.stage.example.com" || dev.Values["catalog"] != "https://catalog.dev.example.com" {
		t.Fatalf("values: stage %v, dev %v", stage.Values, dev.Values)
	}
	if len(dev.Hosts) != 3 || len(dev.Profiles) != 1 {
		t.Fatalf("dev mappings: %+v %+v", dev.Hosts, dev.Profiles)
	}
	ld, _ := c.Find("localdev")
	if len(ld.Hosts) != 1 || ld.Hosts[0].To != "http://127.0.0.1:18992" {
		t.Fatalf("localdev = %+v", ld.Hosts)
	}
}
