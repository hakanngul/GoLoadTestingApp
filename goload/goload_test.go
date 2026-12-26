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

	"github.com/coder/websocket"

	"github.com/hakanngul/GoLoadTestingApp/internal/codescn"
	"github.com/hakanngul/GoLoadTestingApp/internal/protocol"
	"github.com/hakanngul/GoLoadTestingApp/internal/protocol/executor"
	"github.com/hakanngul/GoLoadTestingApp/internal/protocol/httpx"
	"github.com/hakanngul/GoLoadTestingApp/internal/scenario"
)

func one(fn Func) []UserType { return []UserType{{Name: "u", Weight: 1, Run: fn}} }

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
	if err := register("t-nobase", one(func(*User) error { return nil }), nil); err == nil {
		t.Error("a scenario without BaseURL was accepted")
	}
}

// iterations runs n iterations of one virtual user, as the closed model does.
func iterations(t *testing.T, n int, base string, fn Func, onStart Func) []string {
	t.Helper()
	e := newExecutor(&scenario.Scenario{Target: scenario.Target{BaseURL: base}},
		[]UserType{{Weight: 1, Run: fn, OnStart: onStart}}, codescn.Options{})
	defer e.close()
	ctx := protocol.WithSession(context.Background(), protocol.NewSession())
	var got []string
	for range n {
		e.Iterate(ctx, nil, time.Time{}, func(r protocol.Result) {
			s := r.Step
			if r.Err != nil {
				s += " !" + r.Err.Error()
			}
			got = append(got, s)
		})
	}
	return got
}

func TestOnStartRunsOncePerUser(t *testing.T) {
	var auth []string
	s := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		auth = append(auth, r.URL.Path+"="+r.Header.Get("Authorization"))
	}))
	defer s.Close()
	calls := 0
	got := iterations(t, 3, s.URL,
		func(u *User) error { u.Get("/a"); return nil },
		func(u *User) error {
			if calls++; calls == 1 {
				return errors.New("not yet")
			}
			u.Get("/login")
			u.SetHeader("Authorization", "Bearer x")
			return nil
		})
	want := "scenario !not yet,GET /login,GET /a,GET /a"
	if strings.Join(got, ",") != want {
		t.Errorf("steps = %v, want %s", got, want)
	}
	if strings.Join(auth, ",") != "/login=,/a=Bearer x,/a=Bearer x" {
		t.Errorf("auth = %v", auth)
	}
}

func TestWeighted(t *testing.T) {
	var a, b, never int
	fn := Weighted(
		Task(3, func(*User) error { a++; return nil }),
		Task(1, func(*User) error { b++; return nil }),
		Task(0, func(*User) error { never++; return nil }),
	)
	for range 4000 {
		if err := fn(nil); err != nil {
			t.Fatal(err)
		}
	}
	if never != 0 || a < 2700 || a > 3300 || a+b != 4000 {
		t.Errorf("a=%d b=%d never=%d", a, b, never)
	}
}

func TestWebSocket(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer c.CloseNow()
		for {
			typ, msg, err := c.Read(r.Context())
			if err != nil {
				return
			}
			c.Write(r.Context(), typ, []byte("noise"))
			c.Write(r.Context(), typ, append([]byte("echo "), msg...))
		}
	}))
	defer s.Close()
	got := iterations(t, 1, s.URL, func(u *User) error {
		ws, err := u.WebSocket("/chat")
		if err != nil {
			return nil
		}
		ws.Send("hi")
		if msg, err := ws.Expect("echo"); err != nil || msg != "echo hi" {
			return fmt.Errorf("got %q, %v", msg, err)
		}
		return ws.Close()
	}, nil)
	if want := "WS /chat,WS /chat:receive"; strings.Join(got, ",") != want {
		t.Errorf("steps = %v, want %s", got, want)
	}
}

func TestOnStopRunsWhenTheUserEndsEvenIfStopped(t *testing.T) {
	s := target(t)
	e := newExecutor(&scenario.Scenario{Target: scenario.Target{BaseURL: s.URL}}, []UserType{{
		Weight: 1,
		Run:    func(u *User) error { u.Get("/a"); return nil },
		OnStop: func(u *User) error { u.Get("/logout"); return nil },
	}}, codescn.Options{})
	defer e.close()
	var got []string
	sink := func(r protocol.Result) { got = append(got, r.Step) }

	session := protocol.NewSession()
	ctx, cancel := context.WithCancel(protocol.WithSession(context.Background(), session))
	e.Iterate(ctx, nil, time.Time{}, sink)
	e.Iterate(ctx, nil, time.Time{}, sink)
	cancel() // the run is stopped
	session.Close()
	session.Close()
	if want := "GET /a,GET /a,GET /logout"; strings.Join(got, ",") != want {
		t.Errorf("closed model: %v, want %s", got, want)
	}

	got = nil // open model: no session attached, one user per iteration
	e.Iterate(context.Background(), nil, time.Time{}, sink)
	if want := "GET /a,GET /logout"; strings.Join(got, ",") != want {
		t.Errorf("open model: %v, want %s", got, want)
	}
}

func TestCSVDefinition(t *testing.T) {
	noop := func(*User) error { return nil }
	base := BaseURL("http://localhost")
	for name, o := range map[string]Option{
		"empty": CSV("u.csv", nil, Sequential),
		"path":  CSV("../u.csv", []byte("a\n1\n"), Sequential),
		"mode":  CSV("u.csv", []byte("a\n1\n"), "sometimes"),
	} {
		if err := register("t-csv-"+name, one(noop), []Option{base, o}); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if err := register("t-csv-ok", one(noop), []Option{base, CSV("u.csv", []byte("a\n1\n"), Unique)}); err != nil {
		t.Error(err)
	}
}
