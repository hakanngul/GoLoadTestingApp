package scenario

import (
	"strings"
	"testing"
	"time"

	"gopkg.in/yaml.v3"
)

func TestDurationUnmarshal(t *testing.T) {
	tests := []struct {
		in      string
		want    time.Duration
		wantErr string
	}{
		{in: `d: 30s`, want: 30 * time.Second},
		{in: `d: 1m30s`, want: 90 * time.Second},
		{in: `d: 250ms`, want: 250 * time.Millisecond},
		{in: `d: "2h"`, want: 2 * time.Hour},
		{in: `d: 30`, wantErr: "has no unit"},
		{in: `d: 1.5`, wantErr: "has no unit"},
		{in: `d: "30"`, wantErr: "invalid duration"},
		{in: `d: soon`, wantErr: "invalid duration"},
		{in: `d: [1s]`, wantErr: "must be a string"},
	}
	for _, tt := range tests {
		t.Run(tt.in, func(t *testing.T) {
			var v struct {
				D Duration `yaml:"d"`
			}
			err := yaml.Unmarshal([]byte(tt.in), &v)
			if tt.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tt.wantErr) {
					t.Fatalf("err = %v, want containing %q", err, tt.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if v.D.Duration != tt.want {
				t.Fatalf("got %v, want %v", v.D.Duration, tt.want)
			}
		})
	}
}

func TestDurationMarshalRoundTrip(t *testing.T) {
	in := struct {
		D Duration `yaml:"d"`
	}{D: Duration{90 * time.Second}}
	b, err := yaml.Marshal(in)
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.TrimSpace(string(b)); got != "d: 1m30s" {
		t.Fatalf("marshal = %q", got)
	}
	var out struct {
		D Duration `yaml:"d"`
	}
	if err := yaml.Unmarshal(b, &out); err != nil {
		t.Fatal(err)
	}
	if out.D != in.D {
		t.Fatalf("round trip = %v, want %v", out.D, in.D)
	}
}

func TestThinkYAML(t *testing.T) {
	type doc struct {
		T Think `yaml:"think_time,omitempty"`
	}
	ok := map[string]Think{
		`3s`:         {Duration: 3 * time.Second},
		`"1s-5s"`:    {Duration: time.Second, Max: 5 * time.Second},
		`500ms-2s`:   {Duration: 500 * time.Millisecond, Max: 2 * time.Second},
		`"1m-1m30s"`: {Duration: time.Minute, Max: 90 * time.Second},
		`0s`:         {},
		`"0s-3s"`:    {Max: 3 * time.Second},
	}
	for in, want := range ok {
		var d doc
		if err := yaml.Unmarshal([]byte("think_time: "+in), &d); err != nil {
			t.Errorf("%s: %v", in, err)
			continue
		}
		if d.T != want {
			t.Errorf("%s: got %+v, want %+v", in, d.T, want)
		}
	}
	for _, in := range []string{`3`, `"1-5"`, `"1s-"`, `"a-b"`, `[1s]`, `"1s to 5s"`} {
		var d doc
		if err := yaml.Unmarshal([]byte("think_time: "+in), &d); err == nil {
			t.Errorf("%s: accepted, want an error", in)
		}
	}
	// Round trip, and a zero value is omitted.
	for _, th := range []Think{{Duration: 3 * time.Second}, {Duration: time.Second, Max: 5 * time.Second}} {
		out, err := yaml.Marshal(doc{T: th})
		if err != nil {
			t.Fatal(err)
		}
		var back doc
		if err := yaml.Unmarshal(out, &back); err != nil || back.T != th {
			t.Errorf("round trip of %+v via %q gave %+v, %v", th, out, back.T, err)
		}
	}
	if out, _ := yaml.Marshal(doc{}); strings.Contains(string(out), "think_time") {
		t.Errorf("zero think time not omitted: %q", out)
	}
}

func TestThinkSample(t *testing.T) {
	fixed := Think{Duration: 3 * time.Second}
	for i := 0; i < 50; i++ {
		if got := fixed.Sample(); got != 3*time.Second {
			t.Fatalf("fixed sample = %s", got)
		}
	}
	rng := Think{Duration: time.Second, Max: 5 * time.Second}
	var lo, hi time.Duration = time.Hour, 0
	var sum time.Duration
	const n = 4000
	for i := 0; i < n; i++ {
		d := rng.Sample()
		if d < time.Second || d > 5*time.Second {
			t.Fatalf("sample %s outside [1s, 5s]", d)
		}
		lo, hi, sum = min(lo, d), max(hi, d), sum+d
	}
	if avg := sum / n; avg < 2800*time.Millisecond || avg > 3200*time.Millisecond {
		t.Errorf("mean of 1s-5s = %s, want about 3s", avg)
	}
	if lo > 1100*time.Millisecond || hi < 4900*time.Millisecond {
		t.Errorf("range covered only [%s, %s]", lo, hi)
	}
	if rng.Longest() != 5*time.Second || fixed.Longest() != 3*time.Second {
		t.Error("Longest")
	}
}

func TestThinkRangeValidation(t *testing.T) {
	src := "name: t\ntarget: {base_url: http://x.test}\nload: {model: closed, stages: [{duration: 10s, target: 1}]}\nsteps:\n  - {name: a, path: /, think_time: \"5s-1s\"}\n"
	_, err := Parse([]byte(src))
	if err == nil || !strings.Contains(err.Error(), "upper bound") {
		t.Fatalf("a reversed range was accepted: %v", err)
	}
}

func TestThinkNegativeRangeRejected(t *testing.T) {
	src := "name: t\ntarget: {base_url: http://x.test}\nload: {model: closed, stages: [{duration: 10s, target: 1}]}\nsteps:\n  - {name: a, path: /, think_time: \"-5s-1s\"}\n"
	if _, err := Parse([]byte(src)); err == nil || !strings.Contains(err.Error(), "negative") {
		t.Fatalf("a negative lower bound was accepted: %v", err)
	}
}

func TestThinkSpreadUsesLongestBound(t *testing.T) {
	sc := &Scenario{Steps: []Step{
		{ThinkTime: Think{Duration: time.Second}},
		{ThinkTime: Think{Duration: 2 * time.Second, Max: 7 * time.Second}},
		{},
	}}
	if got := sc.ThinkSpread(); got != 7*time.Second {
		t.Fatalf("ThinkSpread = %s, want 7s", got)
	}
}
