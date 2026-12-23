package appconfig

import (
	"sync"
	"testing"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/allowlist"
	"github.com/hakanngul/GoLoadTestingApp/internal/model"
)

func TestParseRetention(t *testing.T) {
	for in, want := range map[string]time.Duration{
		"": 0, "0": 0, " 90d ": 90 * 24 * time.Hour, "36h": 36 * time.Hour, "1d12h": 36 * time.Hour, "1h": time.Hour,
	} {
		if got, err := ParseRetention(in); err != nil || got != want {
			t.Errorf("ParseRetention(%q) = %v, %v; want %v", in, got, err, want)
		}
	}
	for _, in := range []string{"30m", "abc", "d", "-5h", "30s", "1.5d"} {
		if got, err := ParseRetention(in); err == nil {
			t.Errorf("ParseRetention(%q) = %v, want error", in, got)
		}
	}
}

func TestFormatRetention(t *testing.T) {
	for d, want := range map[time.Duration]string{0: "", -1: "", 90 * 24 * time.Hour: "90d", 36 * time.Hour: "36h0m0s"} {
		if got := FormatRetention(d); got != want {
			t.Errorf("FormatRetention(%v) = %q, want %q", d, got, want)
		}
	}
}

func TestParsePublicURL(t *testing.T) {
	for in, want := range map[string]string{
		"": "", "  ": "", "https://goload.example.com/": "https://goload.example.com",
		"http://localhost:8080": "http://localhost:8080", "https://x.test/goload//": "https://x.test/goload",
	} {
		if got, err := ParsePublicURL(in); err != nil || got != want {
			t.Errorf("ParsePublicURL(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
	for _, in := range []string{"goload.example.com", "ftp://x.test", "https://", "https://x.test/?a=1", "https://x.test/#f", "https://u:p@x.test"} {
		if got, err := ParsePublicURL(in); err == nil {
			t.Errorf("ParsePublicURL(%q) = %q, want error", in, got)
		}
	}
}

func TestLiveAllowlistIsLive(t *testing.T) {
	a, _ := allowlist.Parse("a.example.com")
	l := New(a, 0, "")
	check := l.Check // handed out once, like runner.Options.Allow
	if err := check("https://a.example.com/x"); err != nil {
		t.Fatalf("a.example.com should be allowed: %v", err)
	}
	if err := check("https://b.example.com/x"); err == nil {
		t.Fatal("b.example.com should be refused")
	}
	b, _ := allowlist.Parse("b.example.com")
	l.SetAllowlist(b)
	if err := check("https://b.example.com/x"); err != nil {
		t.Fatalf("after SetAllowlist b.example.com should be allowed: %v", err)
	}
	if err := check("https://a.example.com/x"); err == nil {
		t.Fatal("after SetAllowlist a.example.com should be refused")
	}
}

func TestLiveRetentionWakesTheLoop(t *testing.T) {
	l := New(nil, time.Hour, "")
	select {
	case <-l.RetentionChanged():
		t.Fatal("nothing changed yet")
	default:
	}
	l.SetRetention(48 * time.Hour)
	l.SetRetention(72 * time.Hour) // coalesced into one wake-up, never blocks
	if l.Retention() != 72*time.Hour {
		t.Fatalf("Retention = %v", l.Retention())
	}
	select {
	case <-l.RetentionChanged():
	default:
		t.Fatal("expected a wake-up")
	}
}

func TestLiveConcurrent(t *testing.T) {
	a, _ := allowlist.Parse("a.example.com")
	l := New(a, 0, "https://x.test")
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(2)
		go func() {
			defer wg.Done()
			for j := 0; j < 200; j++ {
				l.SetRetention(time.Duration(j) * time.Hour)
				l.SetPublicURL("https://y.test")
				l.SetAllowlist(a)
			}
		}()
		go func() {
			defer wg.Done()
			for j := 0; j < 200; j++ {
				_ = l.Check("https://a.example.com")
				_ = l.Retention()
				_ = l.PublicURL()
			}
		}()
	}
	wg.Wait()
}

func TestParseAllowlistAndEntries(t *testing.T) {
	l, err := ParseAllowlist([]string{" api.example.com ", "", "*.staging.example.com", "10.0.0.0/8"})
	if err != nil {
		t.Fatal(err)
	}
	got := Entries(l)
	if len(got) != 3 || got[0] != "api.example.com" || got[2] != "10.0.0.0/8" {
		t.Fatalf("Entries = %v", got)
	}
	if e := Entries(nil); e == nil || len(e) != 0 {
		t.Fatalf("Entries(nil) = %v, want empty non-nil", e)
	}
	for _, bad := range [][]string{nil, {}, {"  ", ""}, {"host:8080"}, {"*.*.x"}} {
		if _, err := ParseAllowlist(bad); err == nil {
			t.Errorf("ParseAllowlist(%q) should fail", bad)
		}
	}
}

func TestApplyStored(t *testing.T) {
	start, _ := allowlist.Parse("start.example.com")
	l := New(start, 24*time.Hour, "https://start.test")
	applied, warns := ApplyStored([]model.Setting{
		{Key: model.SettingRetention, Value: "90d"},
		{Key: model.SettingPublicURL, Value: "https://ui.test/"},
		{Key: model.SettingAllowlist, Value: "a.example.com,*.b.example.com"},
		{Key: model.SettingPalette, Value: "blue"}, // not a live setting: ignored
		{Key: "unknown", Value: "x"},
	}, l)
	if len(applied) != 3 || len(warns) != 0 {
		t.Fatalf("applied %v, warnings %v", applied, warns)
	}
	if l.Retention() != 90*24*time.Hour || l.PublicURL() != "https://ui.test" || l.Check("https://a.example.com") != nil || l.Check("https://start.example.com") == nil {
		t.Fatalf("not applied: %v %q %v", l.Retention(), l.PublicURL(), Entries(l.Allowlist()))
	}

	// Invalid stored values keep the startup value and warn.
	l = New(start, 24*time.Hour, "https://start.test")
	applied, warns = ApplyStored([]model.Setting{
		{Key: model.SettingRetention, Value: "5m"},
		{Key: model.SettingPublicURL, Value: "not a url"},
		{Key: model.SettingAllowlist, Value: ""},
	}, l)
	if len(applied) != 0 || len(warns) != 3 {
		t.Fatalf("applied %v, warnings %v", applied, warns)
	}
	if l.Retention() != 24*time.Hour || l.PublicURL() != "https://start.test" || l.Check("https://start.example.com") != nil {
		t.Fatal("startup values must stay in force")
	}
}
