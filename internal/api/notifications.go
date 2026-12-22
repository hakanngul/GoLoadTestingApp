package api

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
	"github.com/hakanngul/GoLoadTestingApp/internal/notify"
	"github.com/hakanngul/GoLoadTestingApp/internal/store"
)

// NotificationSender delivers a test message, or a finished run on
// request, to a channel (implemented by *notify.Notifier).
type NotificationSender interface {
	SendTest(ctx context.Context, c model.NotificationChannel) error
	SendRun(ctx context.Context, c model.NotificationChannel, r model.Run) error
}

var _ NotificationSender = (*notify.Notifier)(nil)

// Limits on notification channels.
const (
	maxChannelNameLen = 100
	maxChannelURLLen  = 2048
)

var (
	errNoNotifications = &httpError{status: http.StatusServiceUnavailable, msg: "notifications are not available on this server"}
	errNoSender        = &httpError{status: http.StatusServiceUnavailable, msg: "sending notifications is not available on this server"}
)

// notifStore returns the notification side of the store, or answers 503.
func (s *server) notifStore(w http.ResponseWriter, r *http.Request) (store.NotificationStore, bool) {
	ns, ok := s.store.(store.NotificationStore)
	if !ok {
		s.writeErr(w, r, errNoNotifications)
		return nil, false
	}
	return ns, true
}

// validateNotification checks req and returns the problems as
// "field: message" strings. requireURL is false on update (empty keeps the
// stored URL).
func validateNotification(req model.NotificationRequest, requireURL bool) []string {
	var d []string
	name := strings.TrimSpace(req.Name)
	switch {
	case name == "":
		d = append(d, "name: required")
	case utf8.RuneCountInString(name) > maxChannelNameLen:
		d = append(d, fmt.Sprintf("name: must be at most %d characters", maxChannelNameLen))
	}
	switch req.Kind {
	case model.NotifySlack, model.NotifyWebhook:
		switch {
		case req.URL == "" && !requireURL:
		case req.URL == "":
			d = append(d, "url: required")
		default:
			if msg := validateWebhookURL(req.URL); msg != "" {
				d = append(d, "url: "+msg)
			}
		}
	case model.NotifySlackApp:
		if msg := notify.ValidateSlackChannel(strings.TrimSpace(req.SlackChannel)); msg != "" {
			d = append(d, "slack_channel: "+msg)
		}
		switch {
		case req.SlackToken == "" && !requireURL:
		case req.SlackToken == "":
			d = append(d, "slack_token: required")
		default:
			if msg := notify.ValidateSlackToken(strings.TrimSpace(req.SlackToken)); msg != "" {
				d = append(d, "slack_token: "+msg)
			}
		}
	default:
		d = append(d, fmt.Sprintf("kind: must be %q, %q or %q", model.NotifySlack, model.NotifySlackApp, model.NotifyWebhook))
	}
	if len(req.Events) == 0 {
		d = append(d, "events: at least one event is required")
	}
	for _, e := range req.Events {
		if e != model.EventRunFinished && e != model.EventSuiteFinished {
			d = append(d, fmt.Sprintf("events: unknown event %q", e))
			break
		}
	}
	return d
}

// validateWebhookURL returns why raw is not an acceptable webhook URL, or
// "". https is required; http is allowed for localhost only. The URL is
// never echoed back.
func validateWebhookURL(raw string) string {
	if len(raw) > maxChannelURLLen {
		return fmt.Sprintf("must be at most %d characters", maxChannelURLLen)
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || u.Hostname() == "" {
		return "must be an absolute URL"
	}
	switch u.Scheme {
	case "https":
	case "http":
		if !isLoopbackHost(u.Hostname()) {
			return "must use https (http is only allowed for localhost)"
		}
	default:
		return "must start with https://"
	}
	return ""
}

func isLoopbackHost(h string) bool {
	if strings.EqualFold(h, "localhost") {
		return true
	}
	ip := net.ParseIP(h)
	return ip != nil && ip.IsLoopback()
}

// normalizeEvents drops duplicates, keeping order.
func normalizeEvents(in []string) []string {
	out := make([]string, 0, len(in))
	for _, e := range in {
		if !slices.Contains(out, e) {
			out = append(out, e)
		}
	}
	return out
}

func (s *server) invalidChannel(w http.ResponseWriter, details []string) {
	writeError(w, http.StatusBadRequest, "invalid notification channel", details...)
}

func (s *server) handleListNotifications(w http.ResponseWriter, r *http.Request) {
	ns, ok := s.notifStore(w, r)
	if !ok {
		return
	}
	list, err := ns.ListNotificationChannels(r.Context())
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	out := make([]model.NotificationView, 0, len(list))
	for _, c := range list {
		out = append(out, notify.View(c))
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *server) handleCreateNotification(w http.ResponseWriter, r *http.Request) {
	ns, ok := s.notifStore(w, r)
	if !ok {
		return
	}
	var req model.NotificationRequest
	if err := decodeJSON(w, r, &req); err != nil {
		s.writeErr(w, r, err)
		return
	}
	if d := validateNotification(req, true); len(d) > 0 {
		s.invalidChannel(w, d)
		return
	}
	dest := req.URL
	if req.Kind == model.NotifySlackApp {
		dest = notify.SlackAppURL(strings.TrimSpace(req.SlackChannel), strings.TrimSpace(req.SlackToken))
	}
	c := model.NotificationChannel{
		Name: strings.TrimSpace(req.Name), Kind: req.Kind, URL: dest,
		Events: normalizeEvents(req.Events), OnlyFailures: req.OnlyFailures, Enabled: req.Enabled == nil || *req.Enabled,
	}
	created, err := ns.CreateNotificationChannel(r.Context(), c)
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	s.audit(r, model.AuditNotificationCreated, created.Name, fmt.Sprintf("%s channel, events %s", created.Kind, strings.Join(created.Events, ", ")))
	writeJSON(w, http.StatusCreated, notify.View(created))
}

func (s *server) handleUpdateNotification(w http.ResponseWriter, r *http.Request) {
	ns, ok := s.notifStore(w, r)
	if !ok {
		return
	}
	var req model.NotificationRequest
	if err := decodeJSON(w, r, &req); err != nil {
		s.writeErr(w, r, err)
		return
	}
	cur, err := ns.GetNotificationChannel(r.Context(), r.PathValue("id"))
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	d := validateNotification(req, false)
	// An empty secret keeps the stored one only if it fits the new kind.
	_, oldToken, wasApp := notify.ParseSlackApp(cur.URL)
	switch {
	case req.Kind == model.NotifySlackApp && req.SlackToken == "" && !wasApp:
		d = append(d, "slack_token: required")
	case req.Kind != model.NotifySlackApp && req.URL == "" && wasApp:
		d = append(d, "url: required")
	}
	if len(d) > 0 {
		s.invalidChannel(w, d)
		return
	}
	cur.Name, cur.Kind = strings.TrimSpace(req.Name), req.Kind
	cur.Events, cur.OnlyFailures = normalizeEvents(req.Events), req.OnlyFailures
	secretReplaced := false
	switch {
	case req.Kind == model.NotifySlackApp:
		tok := strings.TrimSpace(req.SlackToken)
		if tok == "" {
			tok = oldToken
		}
		secretReplaced = req.SlackToken != ""
		cur.URL = notify.SlackAppURL(strings.TrimSpace(req.SlackChannel), tok)
	case req.URL != "":
		cur.URL = req.URL
		secretReplaced = true
	}
	if req.Enabled != nil {
		cur.Enabled = *req.Enabled
	}
	updated, err := ns.UpdateNotificationChannel(r.Context(), cur)
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	detail := fmt.Sprintf("%s channel, events %s, enabled %t", updated.Kind, strings.Join(updated.Events, ", "), updated.Enabled)
	if secretReplaced {
		detail += ", secret replaced"
	}
	s.audit(r, model.AuditNotificationUpdated, updated.Name, detail)
	writeJSON(w, http.StatusOK, notify.View(updated))
}

func (s *server) handleDeleteNotification(w http.ResponseWriter, r *http.Request) {
	ns, ok := s.notifStore(w, r)
	if !ok {
		return
	}
	id := r.PathValue("id")
	target := id
	if c, err := ns.GetNotificationChannel(r.Context(), id); err == nil {
		target = c.Name
	}
	if err := ns.DeleteNotificationChannel(r.Context(), id); err != nil {
		s.writeErr(w, r, err)
		return
	}
	s.audit(r, model.AuditNotificationDeleted, target, "channel deleted")
	w.WriteHeader(http.StatusNoContent)
}

// notifyTarget is one entry of GET /api/notify-targets: what a person who
// may start runs needs to pick a channel, without its secret.
type notifyTarget struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Kind string `json:"kind"`
}

// handleNotifyTargets answers GET /api/notify-targets: the enabled
// channels a finished run can be sent to (POST /api/runs/{id}/notify).
func (s *server) handleNotifyTargets(w http.ResponseWriter, r *http.Request) {
	ns, ok := s.notifStore(w, r)
	if !ok {
		return
	}
	list, err := ns.ListNotificationChannels(r.Context())
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	out := []notifyTarget{}
	for _, c := range list {
		if c.Enabled {
			out = append(out, notifyTarget{ID: c.ID, Name: c.Name, Kind: c.Kind})
		}
	}
	writeJSON(w, http.StatusOK, out)
}

// sendRunRequest is the body of POST /api/runs/{id}/notify.
type sendRunRequest struct {
	ChannelID string `json:"channel_id"`
}

// handleSendRun answers POST /api/runs/{id}/notify: send a finished run
// (with its HTML report on Slack app channels) to one enabled channel now.
// Delivery problems are answered with 502 and the delivery error, which
// never contains the channel secret.
func (s *server) handleSendRun(w http.ResponseWriter, r *http.Request) {
	ns, ok := s.notifStore(w, r)
	if !ok {
		return
	}
	if s.notifier == nil {
		s.writeErr(w, r, errNoSender)
		return
	}
	var req sendRunRequest
	if err := decodeJSON(w, r, &req); err != nil {
		s.writeErr(w, r, err)
		return
	}
	if req.ChannelID == "" {
		s.writeErr(w, r, badRequest("channel_id: required"))
		return
	}
	run, err := s.store.GetRun(r.Context(), r.PathValue("id"))
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	if !run.Status.Finished() {
		s.writeErr(w, r, &httpError{status: http.StatusConflict, msg: "the run has not finished yet"})
		return
	}
	c, err := ns.GetNotificationChannel(r.Context(), req.ChannelID)
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	if !c.Enabled {
		s.writeErr(w, r, &httpError{status: http.StatusConflict, msg: "this channel is disabled"})
		return
	}
	if err := s.notifier.SendRun(r.Context(), c, run); err != nil {
		s.writeErr(w, r, &httpError{status: http.StatusBadGateway, msg: "sending failed: " + err.Error()})
		return
	}
	s.audit(r, model.AuditRunSent, c.Name, fmt.Sprintf("run %s (%s) sent to %s channel", run.ID, run.TestName, c.Kind))
	w.WriteHeader(http.StatusNoContent)
}

// notificationTestResult is the body of POST /api/notifications/{id}/test.
type notificationTestResult struct {
	OK    bool   `json:"ok"`
	Error string `json:"error,omitempty"`
}

func (s *server) handleTestNotification(w http.ResponseWriter, r *http.Request) {
	ns, ok := s.notifStore(w, r)
	if !ok {
		return
	}
	if s.notifier == nil {
		s.writeErr(w, r, errNoSender)
		return
	}
	c, err := ns.GetNotificationChannel(r.Context(), r.PathValue("id"))
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	if err := s.notifier.SendTest(r.Context(), c); err != nil {
		// The delivery error never contains the URL (see package notify).
		writeJSON(w, http.StatusOK, notificationTestResult{Error: err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, notificationTestResult{OK: true})
}
