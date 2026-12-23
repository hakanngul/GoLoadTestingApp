package notify

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
)

// Slack app channels (model.NotifySlackApp) post with a bot token through
// the Slack Web API instead of an incoming webhook, so a finished run can
// carry its HTML report as a file. The upload uses Slack's external upload
// flow (files.getUploadURLExternal, a POST of the bytes to the returned
// URL, files.completeUploadExternal), which replaced files.upload. The bot
// needs the files:write and chat:write scopes and must be a member of the
// channel. Messages without a file (suite runs, test messages, a report
// that could not be rendered) use chat.postMessage.

// DefaultSlackAPI is the Slack Web API base URL.
const DefaultSlackAPI = "https://slack.com/api"

// reportTimeout bounds rendering one HTML report.
const reportTimeout = 30 * time.Second

const slackAppPrefix = "slack-app:"

var (
	slackChannelRe = regexp.MustCompile(`^[CGD][A-Z0-9]{6,}$`)
	slackTokenRe   = regexp.MustCompile(`^xox[bp]-[A-Za-z0-9-]{10,250}$`)
)

// ReportFunc renders the HTML report of a run. name is the file name to
// use ("goload-checkout-1a2b3c4d.html").
type ReportFunc func(ctx context.Context, runID string) (name string, html []byte, err error)

// SlackAppURL encodes a Slack app channel's destination into the secret
// URL field of a model.NotificationChannel.
func SlackAppURL(channel, token string) string {
	return slackAppPrefix + channel + ":" + token
}

// ParseSlackApp decodes SlackAppURL. ok is false for anything else.
func ParseSlackApp(raw string) (channel, token string, ok bool) {
	rest, found := strings.CutPrefix(raw, slackAppPrefix)
	if !found {
		return "", "", false
	}
	channel, token, ok = strings.Cut(rest, ":")
	return channel, token, ok && channel != "" && token != ""
}

// ValidateSlackChannel returns why id is not a Slack channel id, or "".
func ValidateSlackChannel(id string) string {
	if !slackChannelRe.MatchString(id) {
		return "must be a Slack channel id such as C0123ABCDEF (channel details → About, at the bottom)"
	}
	return ""
}

// ValidateSlackToken returns why tok is not a Slack bot token, or "". The
// token is never echoed back.
func ValidateSlackToken(tok string) string {
	if !slackTokenRe.MatchString(tok) {
		return "must be a Slack bot token starting with xoxb-"
	}
	return ""
}

// maskToken keeps the token type and the last four characters.
func maskToken(tok string) string {
	if len(tok) < 12 {
		return "…"
	}
	return tok[:5] + "…" + tok[len(tok)-4:]
}

// slackError is a Slack Web API answer with "ok": false.
type slackError struct{ code string }

func (e *slackError) Error() string { return "slack: " + e.code + slackHint(e.code) }

// slackHint explains the errors people run into while setting up the app.
func slackHint(code string) string {
	switch code {
	case "not_in_channel", "channel_not_found":
		return " (invite the app to the channel: /invite @app-name)"
	case "invalid_auth", "not_authed", "token_revoked", "account_inactive":
		return " (check the bot token)"
	case "missing_scope":
		return " (the app needs the files:write and chat:write scopes)"
	}
	return ""
}

func (n *Notifier) slackAPI() string {
	if n.slackBase != "" {
		return n.slackBase
	}
	return DefaultSlackAPI
}

// slackCall calls one Slack Web API method and decodes the answer into out
// (which may be nil). An "ok": false answer is a *slackError; HTTP 429 and
// 5xx are *statusError so that deliver-style retries apply.
func (n *Notifier) slackCall(ctx context.Context, token, method, contentType string, body []byte, out any) error {
	ctx, cancel := context.WithTimeout(ctx, n.timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, n.slackAPI()+"/"+method, bytes.NewReader(body))
	if err != nil {
		return stripURL(err)
	}
	req.Header.Set("Content-Type", contentType)
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("User-Agent", "GoLoad-notifier")
	resp, err := n.client.Do(req)
	if err != nil {
		return stripURL(err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode >= 500 {
		return &statusError{code: resp.StatusCode}
	}
	var res struct {
		OK    bool   `json:"ok"`
		Error string `json:"error"`
	}
	if err := json.Unmarshal(raw, &res); err != nil {
		return fmt.Errorf("slack %s: unexpected answer (HTTP %d)", method, resp.StatusCode)
	}
	if !res.OK {
		if res.Error == "" {
			res.Error = "unknown_error"
		}
		return &slackError{code: res.Error}
	}
	if out != nil {
		return json.Unmarshal(raw, out)
	}
	return nil
}

// retrySlack runs fn with the notifier's retry policy; a ratelimited Slack
// answer is retried too.
func (n *Notifier) retrySlack(ctx context.Context, fn func() error) error {
	var err error
	pause := n.backoff
	for attempt := 0; attempt <= maxRetries; attempt++ {
		if attempt > 0 {
			t := time.NewTimer(pause)
			select {
			case <-ctx.Done():
				t.Stop()
				return err
			case <-t.C:
			}
			pause *= 2
		}
		err = fn()
		var se *slackError
		if err == nil || (errors.As(err, &se) && se.code != "ratelimited") || !retryable(err) {
			return err
		}
	}
	return err
}

// slackPost sends a text message with chat.postMessage.
func (n *Notifier) slackPost(ctx context.Context, channel, token, text string) error {
	body, err := json.Marshal(map[string]any{"channel": channel, "text": text, "unfurl_links": false})
	if err != nil {
		return err
	}
	return n.retrySlack(ctx, func() error {
		return n.slackCall(ctx, token, "chat.postMessage", "application/json; charset=utf-8", body, nil)
	})
}

// slackUpload posts file to the channel with text as its message.
func (n *Notifier) slackUpload(ctx context.Context, channel, token, text, name string, file []byte) error {
	var up struct {
		UploadURL string `json:"upload_url"`
		FileID    string `json:"file_id"`
	}
	form := url.Values{"filename": {name}, "length": {strconv.Itoa(len(file))}}
	if err := n.retrySlack(ctx, func() error {
		return n.slackCall(ctx, token, "files.getUploadURLExternal", "application/x-www-form-urlencoded", []byte(form.Encode()), &up)
	}); err != nil {
		return err
	}
	if up.UploadURL == "" || up.FileID == "" {
		return errors.New("slack: files.getUploadURLExternal returned no upload URL")
	}
	// The upload URL is pre-signed: the bot token is not sent there.
	if err := n.retrySlack(ctx, func() error {
		return n.postBytes(ctx, up.UploadURL, "text/html; charset=utf-8", file)
	}); err != nil {
		return fmt.Errorf("slack: upload the report: %w", err)
	}
	done, err := json.Marshal(map[string]any{
		"files":           []map[string]string{{"id": up.FileID, "title": name}},
		"channel_id":      channel,
		"initial_comment": text,
	})
	if err != nil {
		return err
	}
	return n.retrySlack(ctx, func() error {
		return n.slackCall(ctx, token, "files.completeUploadExternal", "application/json; charset=utf-8", done, nil)
	})
}

// postBytes POSTs body to rawURL and checks for a 2xx answer.
func (n *Notifier) postBytes(ctx context.Context, rawURL, contentType string, body []byte) error {
	ctx, cancel := context.WithTimeout(ctx, n.timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, rawURL, bytes.NewReader(body))
	if err != nil {
		return stripURL(err)
	}
	req.Header.Set("Content-Type", contentType)
	resp, err := n.client.Do(req)
	if err != nil {
		return stripURL(err)
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<16))
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		return &statusError{code: resp.StatusCode}
	}
	return nil
}

// sendSlackApp delivers a message to a Slack app channel. For a run it
// attaches the HTML report when a ReportFunc is set; if rendering fails the
// message is sent without the file and says so.
func (n *Notifier) sendSlackApp(ctx context.Context, c model.NotificationChannel, text string, run *model.Run) error {
	channel, token, ok := ParseSlackApp(c.URL)
	if !ok {
		return errors.New("slack app channel is not configured (channel id and bot token)")
	}
	if run != nil && n.report != nil {
		rctx, cancel := context.WithTimeout(ctx, reportTimeout)
		name, html, err := n.report(rctx, run.ID)
		cancel()
		if err == nil {
			return n.slackUpload(ctx, channel, token, text, name, html)
		}
		n.log.Warn("notify: render the HTML report", "run", run.ID, "error", err)
		text += "\n_(the HTML report could not be attached)_"
	}
	return n.slackPost(ctx, channel, token, text)
}
