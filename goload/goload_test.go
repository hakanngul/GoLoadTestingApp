package goload

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/protocol"
	"github.com/hakanngul/GoLoadTestingApp/internal/protocol/executor"
	"github.com/hakanngul/GoLoadTestingApp/internal/protocol/httpx"
	"github.com/hakanngul/GoLoadTestingApp/internal/scenario"
)

func target(t *testing.T) *httptest.Server {
	t.Helper()
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/login":
			http.SetCookie(w, &http.Cookie{Name: "sid", Value: "abc"})
		case "/me":
			if _, err := r.Cookie("sid"); err != nil {
				w.WriteHeader(http.StatusUnauthorized)
			}
		case "/echo":
			b, _ := io.ReadAll(r.Body)
			fmt.Fprintf(w, "%s|%s|%s", r.Header.Get("Content-Type"), r.Header.Get("X-App"), b)
		case "/fail":
			w.WriteHeader(http.StatusInternalServerError)
		}
	}))
	t.Cleanup(s.Close)
	return s
}

// iterate runs one iteration of a registered scenario through the same
// executor factory runs and workers use.
func iterate(t *testing.T, name string, fn Func, opts httpx.Options, o ...Option) []protocol.Result {
	t.Helper()
	Scenario(name, fn, o...)
	c := config{headers: map[string]string{}, model: scenario.ModelClosed, stages: []LoadStage{Stage(time.Second, 1)}}
	for _, f := range o {
		f(&c)
	}
	y, err := c.yaml(name)
	if err != nil {
		t.Fatal(err)
	}
	sc, err := scenario.Parse([]byte(y))
	if err != nil {
		t.Fatal(err)
	}
	ex, done, err := executor.New(sc, executor.Options{HTTP: opts})
	if err != nil {
		t.Fatal(err)
	}
	defer done()
	var mu sync.Mutex
	var got []protocol.Result
	ex.Iterate(context.Background(), map[string]string{"user": "ann"}, time.Now(), func(r protocol.Result) {
		mu.Lock()
		defer mu.Unlock()
		got = append(got, r)
	})
	return got
}

func TestRequestsAreRecordedWithCookiesHeadersAndBody(t *testing.T) {
	s := target(t)
	var echo string
	got := iterate(t, "t-basic", func(u *User) error {
		u.Get("/login")
		u.Get("/me?x=1")
		echo = string(u.Post("/echo", map[string]string{"u": u.Var("user")}, Name("echo")).Body)
		return nil
	}, httpx.Options{}, BaseURL(s.URL), Header("X-App", "demo"))

	if echo != `application/json|demo|{"u":"ann"}` {
		t.Errorf("echo = %q", echo)
	}
	var names []string
	for _, r := range got {
		if r.Err != nil {
			t.Errorf("%s: %v", r.Step, r.Err)
		}
		names = append(names, r.Step)
	}
	if want := "GET /login,GET /me,echo"; strings.Join(names, ",") != want {
		t.Errorf("steps = %v, want %s", names, want)
	}
}

func TestFailures(t *testing.T) {
	s := target(t)
	cases := map[string]struct {
		fn   Func
		want string
	}{
		"status": {func(u *User) error { u.Get("/fail"); return nil }, "unexpected status 500"},
		"expected": {func(u *User) error {
			u.Get("/fail", Expect(500), Check(func(*Response) error { return errors.New("bad body") }))
			return nil
		}, "check: bad body"},
		"returned": {func(*User) error { return errors.New("boom") }, "boom"},
		"panic":    {func(*User) error { panic("oops") }, "panic: oops"},
	}
	for name, c := range cases {
		got := iterate(t, "t-fail-"+name, c.fn, httpx.Options{}, BaseURL(s.URL))
		if len(got) != 1 || got[0].Err == nil || got[0].Err.Error() != c.want {
			t.Errorf("%s: got %+v, want one result with %q", name, got, c.want)
		}
	}
}

func TestOtherHostsNeedTheAllowlist(t *testing.T) {
	s, other := target(t), target(t)
	fn := func(u *User) error { u.Get(other.URL + "/me2"); return nil }
	deny := httpx.Options{CheckRedirect: func(string) error { return errors.New("nope") }}
	got := iterate(t, "t-deny", fn, deny, BaseURL(s.URL))
	if len(got) != 1 || got[0].Err == nil || !strings.Contains(got[0].Err.Error(), "not allowed") {
		t.Errorf("allowlist: got %+v", got)
	}
	got = iterate(t, "t-restrict", fn, httpx.Options{RestrictRedirects: true}, BaseURL(s.URL))
	if len(got) != 1 || got[0].Err == nil {
		t.Errorf("restricted worker: got %+v", got)
	}
}

func TestStepNamesAreBounded(t *testing.T) {
	s := target(t)
	got := iterate(t, "t-names", func(u *User) error {
		for i := range maxSteps + 5 {
			u.Get(fmt.Sprintf("/item/%d", i))
		}
		return nil
	}, httpx.Options{}, BaseURL(s.URL))
	if last := got[len(got)-1].Step; last != otherStep {
		t.Errorf("last step = %q", last)
	}
}

func TestInvalidDefinition(t *testing.T) {
	if err := register("t-nobase", func(*User) error { return nil }, nil); err == nil {
		t.Error("a scenario without BaseURL was accepted")
	}
}
