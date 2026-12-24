package api

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
	"github.com/hakanngul/GoLoadTestingApp/internal/notify"
	"github.com/hakanngul/GoLoadTestingApp/internal/store"
)

const (
	appToken   = "xoxb-1111-2222-SECRETappTOKEN"
	appChannel = "C0123ABCDEF"
)

func TestSlackAppChannelCRUD(t *testing.T) {
	e, st, _ := newNotifEnv(t)
	ctx := context.Background()

	rec := e.json(t, "POST", "/api/notifications", map[string]any{
		"name": "load", "kind": "slack_app", "slack_channel": " " + appChannel + " ", "slack_token": appToken,
		"events": []string{"run_finished"},
	})
	wantStatus(t, rec, http.StatusCreated)
	if strings.Contains(rec.Body.String(), "SECRET") {
		t.Fatalf("create leaks the token: %s", rec.Body.String())
	}
	v := decode[model.NotificationView](t, rec)
	if v.Kind != "slack_app" || v.SlackChannel != appChannel || v.URLMasked != "xoxb-…OKEN" {
		t.Fatalf("created = %+v", v)
	}
	stored, _ := st.GetNotificationChannel(ctx, v.ID)
	if stored.URL != notify.SlackAppURL(appChannel, appToken) {
		t.Fatalf("stored = %q", stored.URL)
	}

	// Changing the channel without a token keeps the token.
	wantStatus(t, e.json(t, "PUT", "/api/notifications/"+v.ID, map[string]any{
		"name": "load", "kind": "slack_app", "slack_channel": "C9999ZZZZZZ", "events": []string{"run_finished"},
	}), http.StatusOK)
	stored, _ = st.GetNotificationChannel(ctx, v.ID)
	if stored.URL != notify.SlackAppURL("C9999ZZZZZZ", appToken) {
		t.Fatalf("after channel change = %q", stored.URL)
	}
	// Switching to a webhook kind needs a URL; switching a webhook to an app needs a token.
	wantAPIError(t, e.json(t, "PUT", "/api/notifications/"+v.ID, map[string]any{
		"name": "load", "kind": "slack", "events": []string{"run_finished"},
	}), http.StatusBadRequest, "invalid notification channel")
	hook := decode[model.NotificationView](t, e.json(t, "POST", "/api/notifications", map[string]any{
		"name": "hook", "kind": "slack", "url": slackSecret, "events": []string{"run_finished"}}))
	rec = e.json(t, "PUT", "/api/notifications/"+hook.ID, map[string]any{
		"name": "hook", "kind": "slack_app", "slack_channel": appChannel, "events": []string{"run_finished"}})
	if ae := wantAPIError(t, rec, http.StatusBadRequest, "invalid"); !strings.Contains(strings.Join(ae.Details, "|"), "slack_token: required") {
		t.Fatalf("details = %v", ae.Details)
	}

	// Validation.
	for _, c := range []struct {
		body map[string]any
		want string
	}{
		{map[string]any{"slack_channel": "#general", "slack_token": appToken}, "slack_channel:"},
		{map[string]any{"slack_channel": appChannel}, "slack_token: required"},
		{map[string]any{"slack_channel": appChannel, "slack_token": "https://hooks.slack.com/SECRETx"}, "slack_token: must be"},
	} {
		c.body["name"], c.body["kind"], c.body["events"] = "x", "slack_app", []string{"run_finished"}
		rec := e.json(t, "POST", "/api/notifications", c.body)
		ae := wantAPIError(t, rec, http.StatusBadRequest, "invalid notification channel")
		if !strings.Contains(strings.Join(ae.Details, "|"), c.want) || strings.Contains(rec.Body.String(), "SECRET") {
			t.Errorf("details = %v, want %q", ae.Details, c.want)
		}
	}
}

func TestSendRunAndTargets(t *testing.T) {
	snd := &fakeSender{}
	e := newUserEnv(t, func(c *Config) { c.Notifier = snd })
	ctx := context.Background()
	admin := e.login(t, DefaultSuperadminEmail, DefaultSuperadminPassword)
	member := e.register(t, "Mem Ber", "mem@example.com")

	on, _ := e.st.CreateNotificationChannel(ctx, model.NotificationChannel{Name: "load", Kind: model.NotifySlackApp,
		URL: notify.SlackAppURL(appChannel, appToken), Events: []string{model.EventRunFinished}, Enabled: true})
	off, _ := e.st.CreateNotificationChannel(ctx, model.NotificationChannel{Name: "old", Kind: model.NotifySlack,
		URL: slackSecret, Events: []string{model.EventRunFinished}})
	tt, _ := e.st.CreateTest(ctx, model.Test{Name: "checkout", YAML: rampYAML})
	done, _ := e.st.CreateRun(ctx, model.Run{TestID: tt.ID, TestName: "checkout", Status: model.RunPassed})
	running, _ := e.st.CreateRun(ctx, model.Run{TestID: tt.ID, Status: model.RunRunning})

	// Members see the enabled channels without secrets.
	rec := e.as(t, member.Token, "GET", "/api/notify-targets", nil)
	wantStatus(t, rec, http.StatusOK)
	if strings.Contains(rec.Body.String(), "SECRET") || strings.Contains(rec.Body.String(), "C0123") {
		t.Fatalf("targets leak: %s", rec.Body.String())
	}
	targets := decode[[]notifyTarget](t, rec)
	if len(targets) != 1 || targets[0].ID != on.ID || targets[0].Kind != "slack_app" {
		t.Fatalf("targets = %+v", targets)
	}
	// ... but still not the channel list itself.
	wantStatus(t, e.as(t, member.Token, "GET", "/api/notifications", nil), http.StatusForbidden)

	send := func(tok, runID, ch string) *httptest.ResponseRecorder {
		return e.as(t, tok, "POST", "/api/runs/"+runID+"/notify", map[string]any{"channel_id": ch})
	}
	wantStatus(t, send(member.Token, done.ID, on.ID), http.StatusNoContent)
	if len(snd.got) != 1 || snd.got[0].URL != notify.SlackAppURL(appChannel, appToken) {
		t.Fatalf("sender got %+v", snd.got)
	}
	wantAPIError(t, send(member.Token, running.ID, on.ID), http.StatusConflict, "not finished")
	wantAPIError(t, send(member.Token, done.ID, off.ID), http.StatusConflict, "disabled")
	wantStatus(t, send(member.Token, done.ID, "nope"), http.StatusNotFound)
	wantStatus(t, send(member.Token, "nope", on.ID), http.StatusNotFound)
	wantAPIError(t, send(member.Token, done.ID, ""), http.StatusBadRequest, "channel_id")

	snd.fail = errors.New("slack: not_in_channel (invite the app to the channel: /invite @app-name)")
	wantAPIError(t, send(member.Token, done.ID, on.ID), http.StatusBadGateway, "not_in_channel")

	// A read token may list targets but not send.
	ro := decode[model.CreateTokenResponse](t, e.as(t, admin.Token, "POST", "/api/tokens", model.CreateTokenRequest{Name: "ro", Scope: model.ScopeRead}))
	wantStatus(t, e.as(t, ro.Secret, "GET", "/api/notify-targets", nil), http.StatusOK)
	wantStatus(t, send(ro.Secret, done.ID, on.ID), http.StatusForbidden)

	audit := decode[[]model.AuditEntry](t, e.as(t, admin.Token, "GET", "/api/audit", nil))
	sent := 0
	for _, a := range audit {
		if a.Action == model.AuditRunSent {
			sent++
			if a.Actor != "mem@example.com" || a.Target != "load" || strings.Contains(a.Detail, "SECRET") {
				t.Fatalf("audit = %+v", a)
			}
		}
	}
	if sent != 1 {
		t.Fatalf("run.sent entries = %d, want 1 (failed sends are not recorded)", sent)
	}
}

func TestRunReportHTMLFunc(t *testing.T) {
	st := store.NewMemory()
	ctx := context.Background()
	tt, _ := st.CreateTest(ctx, model.Test{Name: "Stage - Carts", YAML: rampYAML})
	run, _ := st.CreateRun(ctx, model.Run{TestID: tt.ID, TestName: tt.Name, Status: model.RunFailed, Error: "<boom>"})
	name, html, err := RunReportHTML(st)(ctx, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasSuffix(name, ".html") || !strings.Contains(name, "Stage") {
		t.Fatalf("name = %q", name)
	}
	if !strings.Contains(string(html), "&lt;boom&gt;") || !strings.Contains(string(html), "<html") {
		t.Fatalf("html = %.300s", html)
	}
	if _, _, err := RunReportHTML(st)(ctx, "nope"); err == nil {
		t.Fatal("unknown run rendered")
	}
}
