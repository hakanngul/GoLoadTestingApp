package goload

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strings"
	"testing"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/codescn"
	"github.com/hakanngul/GoLoadTestingApp/internal/protocol"
	"github.com/hakanngul/GoLoadTestingApp/internal/scenario"
)

func noop(*User) error { return nil }

var sevenThree = []UserType{{Name: "a", Weight: 7, Run: noop}, {Name: "b", Weight: 3, Run: noop}}

func TestTypeRatioIsExactAcrossWorkers(t *testing.T) {
	for _, workers := range []int{1, 2, 3, 5, 10} {
		for _, users := range []int{1, 2, 10, 20, 37, 100} {
			b := 0
			for w := range workers {
				a := newAssigner(sevenThree, codescn.Options{WorkerIndex: w, WorkerCount: workers})
				mine := users / workers // as cluster.ShareLoad
				if w < users%workers {
					mine++
				}
				for range mine {
					b += a.user(protocol.NewSession())
				}
			}
			if want := float64(users) * 0.3; math.Abs(float64(b)-want) > 1 {
				t.Errorf("%d users on %d workers: %d buyers, want about %.1f", users, workers, b, want)
			}
		}
	}
}

func TestTypeRatioSurvivesUsersLeaving(t *testing.T) {
	a := newAssigner(sevenThree, codescn.Options{})
	live, types := make([]*protocol.Session, 20), make([]int, 20)
	for i := range live {
		live[i] = protocol.NewSession()
		types[i] = a.user(live[i])
	}
	for i := 5; i < 15; i++ {
		live[i].Close()
	}
	for i := 5; i < 15; i++ {
		types[i] = a.user(protocol.NewSession())
	}
	b := 0
	for _, typ := range types {
		b += typ
	}
	if b != 6 {
		t.Errorf("%d of 20 are b, want 6", b)
	}
}

func TestTypeRatioOfArrivals(t *testing.T) {
	for w := range 3 { // every worker keeps the ratio by itself
		a := newAssigner(sevenThree, codescn.Options{WorkerIndex: w, WorkerCount: 3})
		b := 0
		for range 1000 {
			b += a.arrival()
		}
		if b != 300 {
			t.Errorf("worker %d: %d of 1000, want 300", w, b)
		}
	}
}

func TestMixKeepsTypeAndHooksPerUser(t *testing.T) {
	step := func(name string) Func {
		return func(u *User) error {
			return u.Measure(name+" "+u.Type(), func(context.Context) error { return nil })
		}
	}
	e := newExecutor(&scenario.Scenario{Target: scenario.Target{BaseURL: "http://localhost"}}, []UserType{
		{Name: "visitor", Weight: 1, Run: step("run")},
		{Name: "buyer", Weight: 1, Run: step("run"), OnStart: step("start"), OnStop: step("stop")},
	}, codescn.Options{})
	defer e.close()
	var got []string
	sink := func(r protocol.Result) { got = append(got, r.Step) }
	for range 2 {
		s := protocol.NewSession()
		ctx := protocol.WithSession(context.Background(), s)
		e.Iterate(ctx, nil, time.Time{}, sink)
		e.Iterate(ctx, nil, time.Time{}, sink)
		s.Close()
		got = append(got, "|")
	}
	// The first user's slot is free again, so the second is a visitor too.
	if want := "run visitor,run visitor,|,run visitor,run visitor,|"; strings.Join(got, ",") != want {
		t.Errorf("got %v", got)
	}
	got = nil
	first, second := protocol.NewSession(), protocol.NewSession()
	e.Iterate(protocol.WithSession(context.Background(), first), nil, time.Time{}, sink)
	ctx := protocol.WithSession(context.Background(), second)
	e.Iterate(ctx, nil, time.Time{}, sink)
	e.Iterate(ctx, nil, time.Time{}, sink)
	second.Close()
	if want := "run visitor,start buyer,run buyer,run buyer,stop buyer"; strings.Join(got, ",") != want {
		t.Errorf("got %v, want %s", got, want)
	}
}

func TestMixDefinition(t *testing.T) {
	base := []Option{BaseURL("http://localhost")}
	for name, types := range map[string][]UserType{
		"none":     nil,
		"unnamed":  {{Weight: 1, Run: noop}},
		"twice":    {{Name: "a", Weight: 1, Run: noop}, {Name: "a", Weight: 1, Run: noop}},
		"norun":    {{Name: "a", Weight: 1}},
		"noweight": {{Name: "a", Run: noop}},
		"heavy":    {{Name: "a", Weight: maxWeight, Run: noop}, {Name: "b", Weight: 1, Run: noop}},
	} {
		if register("t-mix-"+name, types, base) == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if err := register("t-mix-ok", sevenThree, base); err != nil {
		t.Error(err)
	}
}

func TestMeasure(t *testing.T) {
	e := newExecutor(&scenario.Scenario{Target: scenario.Target{BaseURL: "http://localhost",
		Timeout: scenario.Duration{Duration: 50 * time.Millisecond}}}, nil, codescn.Options{})
	defer e.close()
	run := func(ctx context.Context, intended time.Time, fn Func) (got []protocol.Result) {
		e.types = one(fn)
		e.Iterate(ctx, nil, intended, func(r protocol.Result) { got = append(got, r) })
		return got
	}
	bg, boom := context.Background(), errors.New("boom")

	got := run(bg, time.Now().Add(-time.Second), func(u *User) error {
		if UserFrom(u.Context()) != u {
			t.Error("UserFrom does not find the user")
		}
		u.Measure("late", func(context.Context) error { return nil })
		return u.Measure("bad", func(context.Context) error { return boom })
	})
	if len(got) != 2 || got[0].Err != nil || got[0].Latency < time.Second ||
		got[1].Step != "bad" || got[1].Err != boom || got[1].Latency > 500*time.Millisecond {
		t.Errorf("got %+v", got)
	}

	got = run(bg, time.Time{}, func(u *User) error {
		return u.Measure("slow", func(ctx context.Context) error { <-ctx.Done(); return ctx.Err() })
	})
	if len(got) != 1 || !errors.Is(got[0].Err, context.DeadlineExceeded) {
		t.Errorf("timeout: %+v", got)
	}

	ctx, cancel := context.WithCancel(bg)
	got = run(ctx, time.Time{}, func(u *User) error {
		return u.Measure("stopped", func(ctx context.Context) error { cancel(); return fmt.Errorf("closed: %w", ctx.Err()) })
	})
	if len(got) != 0 {
		t.Errorf("a stopped run recorded %+v", got)
	}
	if UserFrom(bg) != nil {
		t.Error("a user in a plain context")
	}
}
