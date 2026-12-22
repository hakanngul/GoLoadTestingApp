package notify

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
	"github.com/hakanngul/GoLoadTestingApp/internal/store"
)

const (
	testBotToken = "xoxb-1111-2222-SECRETtokenVALUE"
	testChannel  = "C0123ABCDEF"
)

// fakeSlack imitates the Slack Web API methods the notifier uses.
type fakeSlack struct {
	srv *httptest.Server

	mu       sync.Mutex
	calls    []string          // method names in order
	auth     map[string]string // method -> Authorization header
	posts    []map[string]any  // chat.postMessage bodies
	complete []map[string]any  // files.completeUploadExternal bodies
	upForm   url.Values        // files.getUploadURLExternal form
	uploaded []byte
	upCType  string
	// fail answers the method with {"ok":false,"error":...} for the first
	// n calls.
	fail  map[string]string
	failN map[string]int
}

func newFakeSlack(t *testing.T) *fakeSlack {
	t.Helper()
	f := &fakeSlack{auth: map[string]string{}, fail: map[string]string{}, failN: map[string]int{}}
	f.srv = httptest.NewServer(http.HandlerFunc(f.serve))
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fakeSlack) serve(w http.ResponseWriter, r *http.Request) {
	method := strings.TrimPrefix(r.URL.Path, "/")
	body, _ := io.ReadAll(r.Body)
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, method)
	f.auth[method] = r.Header.Get("Authorization")
	if code := f.fail[method]; code != "" && f.failN[method] > 0 {
		f.failN[method]--
		_, _ = io.WriteString(w, `{"ok":false,"error":"`+code+`"}`)
		return
	}
	switch method {
	case "chat.postMessage":
		var m map[string]any
		_ = json.Unmarshal(body, &m)
		f.posts = append(f.posts, m)
	case "files.getUploadURLExternal":
		f.upForm, _ = url.ParseQuery(string(body))
		_, _ = io.WriteString(w, `{"ok":true,"upload_url":"`+f.srv.URL+`/upload/F1","file_id":"F1"}`)
		return
	case "upload/F1":
		f.uploaded = body
		f.upCType = r.Header.Get("Content-Type")
		_, _ = io.WriteString(w, "OK - 123")
		return
	case "files.completeUploadExternal":
		var m map[string]any
		_ = json.Unmarshal(body, &m)
		f.complete = append(f.complete, m)
	default:
		http.NotFound(w, r)
		return
	}
	_, _ = io.WriteString(w, `{"ok":true}`)
}

func slackAppChannel() model.NotificationChannel {
	return model.NotificationChannel{
		Name: "load-tests", Kind: model.NotifySlackApp, URL: SlackAppURL(testChannel, testBotToken),
		Events: []string{model.EventRunFinished, model.EventSuiteFinished}, Enabled: true,
	}
}

func newSlackNotifier(t *testing.T, f *fakeSlack, st store.NotificationStore, report ReportFunc, logBuf *bytes.Buffer) *Notifier {
	t.Helper()
	o := Options{Store: st, PublicURL: "https://goload.example.com", Backoff: time.Millisecond,
		Timeout: 2 * time.Second, SlackAPI: f.srv.URL, Report: report}
	if logBuf != nil {
		o.Logger = slog.New(slog.NewTextHandler(logBuf, nil))
	}
	n := New(o)
	t.Cleanup(func() { n.Close(context.Background()) })
	return n
}

func fixedReport(_ context.Context, id string) (string, []byte, error) {
	return "goload-checkout-" + id + ".html", []byte("<html>report " + id + "</html>"), nil
}

func TestSlackAppRunFinishedUploadsReport(t *testing.T) {
	f := newFakeSlack(t)
	st := store.NewMemory()
	addChannel(t, st, slackAppChannel())
	var logBuf bytes.Buffer
	n := newSlackNotifier(t, f, st, fixedReport, &logBuf)

	n.RunFinished(finishedRun(model.RunFailed))
	n.Close(context.Background())

	f.mu.Lock()
	defer f.mu.Unlock()
	if got := strings.Join(f.calls, ","); got != "files.getUploadURLExternal,upload/F1,files.completeUploadExternal" {
		t.Fatalf("calls = %s", got)
	}
	if f.auth["files.getUploadURLExternal"] != "Bearer "+testBotToken || f.auth["files.completeUploadExternal"] != "Bearer "+testBotToken {
		t.Fatalf("auth = %v", f.auth)
	}
	if f.auth["upload/F1"] != "" {
		t.Fatal("the bot token was sent to the upload URL")
	}
	if f.upForm.Get("filename") != "goload-checkout-run-1.html" || f.upForm.Get("length") != "25" {
		t.Fatalf("upload form = %v", f.upForm)
	}
	if string(f.uploaded) != "<html>report run-1</html>" || !strings.HasPrefix(f.upCType, "text/html") {
		t.Fatalf("uploaded %q as %q", f.uploaded, f.upCType)
	}
	c := f.complete[0]
	if c["channel_id"] != testChannel {
		t.Fatalf("complete = %v", c)
	}
	text, _ := c["initial_comment"].(string)
	if !strings.Contains(text, "run FAILED — checkout") || !strings.Contains(text, "report: https://goload.example.com/run-report/run-1") {
		t.Fatalf("initial_comment = %q", text)
	}
	if strings.Contains(logBuf.String(), "SECRET") {
		t.Fatalf("token logged: %s", logBuf.String())
	}
}

func TestSlackAppSuiteAndTestUsePostMessage(t *testing.T) {
	f := newFakeSlack(t)
	st := store.NewMemory()
	addChannel(t, st, slackAppChannel())
	n := newSlackNotifier(t, f, st, fixedReport, nil)

	n.SuiteFinished(model.SuiteRun{ID: "s1", SuiteName: "post-deploy", Status: model.RunPassed})
	n.Close(context.Background())
	if err := n.SendTest(context.Background(), slackAppChannel()); err != nil {
		t.Fatal(err)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.posts) != 2 || len(f.complete) != 0 {
		t.Fatalf("posts = %v, complete = %v", f.posts, f.complete)
	}
	if f.posts[0]["channel"] != testChannel || !strings.Contains(f.posts[0]["text"].(string), "suite PASSED — post-deploy") {
		t.Fatalf("suite post = %v", f.posts[0])
	}
	if !strings.Contains(f.posts[1]["text"].(string), "test notification") {
		t.Fatalf("test post = %v", f.posts[1])
	}
}

func TestSlackAppReportFailureStillPosts(t *testing.T) {
	f := newFakeSlack(t)
	n := newSlackNotifier(t, f, store.NewMemory(), func(context.Context, string) (string, []byte, error) {
		return "", nil, errors.New("boom")
	}, nil)
	if err := n.SendRun(context.Background(), slackAppChannel(), finishedRun(model.RunPassed)); err != nil {
		t.Fatal(err)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.posts) != 1 || !strings.Contains(f.posts[0]["text"].(string), "could not be attached") {
		t.Fatalf("posts = %v", f.posts)
	}
}

func TestSlackAppErrors(t *testing.T) {
	f := newFakeSlack(t)
	n := newSlackNotifier(t, f, store.NewMemory(), fixedReport, nil)

	// A setup error is not retried and explains itself.
	f.fail["files.getUploadURLExternal"], f.failN["files.getUploadURLExternal"] = "not_in_channel", 5
	err := n.SendRun(context.Background(), slackAppChannel(), finishedRun(model.RunPassed))
	if err == nil || !strings.Contains(err.Error(), "not_in_channel") || !strings.Contains(err.Error(), "/invite") {
		t.Fatalf("err = %v", err)
	}
	if strings.Contains(err.Error(), "SECRET") {
		t.Fatal("token in error")
	}
	f.mu.Lock()
	if len(f.calls) != 1 {
		t.Fatalf("not_in_channel was retried: %v", f.calls)
	}
	f.calls = nil
	// Rate limiting is retried.
	f.fail["files.getUploadURLExternal"], f.failN["files.getUploadURLExternal"] = "ratelimited", 1
	f.mu.Unlock()
	if err := n.SendRun(context.Background(), slackAppChannel(), finishedRun(model.RunPassed)); err != nil {
		t.Fatalf("after ratelimited: %v", err)
	}

	// Unfinished runs and broken channels are refused.
	if err := n.SendRun(context.Background(), slackAppChannel(), model.Run{ID: "r", Status: model.RunRunning}); err == nil {
		t.Fatal("running run was sent")
	}
	if err := n.SendTest(context.Background(), model.NotificationChannel{Kind: model.NotifySlackApp, URL: "https://x"}); err == nil {
		t.Fatal("unconfigured channel was accepted")
	}
}

func TestSendRunIgnoresFilters(t *testing.T) {
	var r recv
	srv := newServer(t, &r, ok)
	n := newNotifier(t, store.NewMemory(), nil)
	c := model.NotificationChannel{Kind: model.NotifySlack, URL: srv.URL, OnlyFailures: true, Events: []string{model.EventSuiteFinished}}
	if err := n.SendRun(context.Background(), c, finishedRun(model.RunPassed)); err != nil {
		t.Fatal(err)
	}
	if b := r.all(); len(b) != 1 || !strings.Contains(b[0], "run PASSED") {
		t.Fatalf("bodies = %v", b)
	}
}

func TestSlackAppHelpers(t *testing.T) {
	raw := SlackAppURL(testChannel, testBotToken)
	if ch, tok, ok := ParseSlackApp(raw); !ok || ch != testChannel || tok != testBotToken {
		t.Fatalf("ParseSlackApp = %q %q %v", ch, tok, ok)
	}
	for _, bad := range []string{"", "https://hooks.slack.com/x", "slack-app:", "slack-app:C1:", "slack-app::xoxb"} {
		if _, _, ok := ParseSlackApp(bad); ok {
			t.Fatalf("ParseSlackApp(%q) ok", bad)
		}
	}
	if m := MaskURL(raw); m != "xoxb-…ALUE" {
		t.Fatalf("MaskURL = %q", m)
	}
	v := View(model.NotificationChannel{Kind: model.NotifySlackApp, URL: raw})
	if v.SlackChannel != testChannel || strings.Contains(v.URLMasked, "SECRET") {
		t.Fatalf("View = %+v", v)
	}
	if ValidateSlackChannel(testChannel) != "" || ValidateSlackChannel("#general") == "" || ValidateSlackChannel("c0123abcdef") == "" {
		t.Fatal("ValidateSlackChannel")
	}
	if ValidateSlackToken(testBotToken) != "" || ValidateSlackToken("xoxa-123") == "" || ValidateSlackToken("https://hooks.slack.com") == "" {
		t.Fatal("ValidateSlackToken")
	}
}
