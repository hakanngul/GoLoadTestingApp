package api

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/appconfig"
	"github.com/hakanngul/GoLoadTestingApp/internal/model"
	"github.com/hakanngul/GoLoadTestingApp/internal/store"
)

// Application settings (superadmin only). Everything under /api/settings
// and /api/notifications needs admin scope; GET /api/appearance is the one
// read-scoped view, so every signed-in caller can apply the instance
// palette. See isAdminRoute. GET /api/audit needs write scope: members see
// the work entries only (see memberAuditHidden).

var (
	errNoSettings = &httpError{status: http.StatusServiceUnavailable, msg: "settings are not available on this server"}
	errNoRuntime  = &httpError{status: http.StatusServiceUnavailable, msg: "this server cannot change retention, public URL or allowlist while running"}
	errNoPruner   = &httpError{status: http.StatusServiceUnavailable, msg: "this store does not support retention"}
	errNoAudit    = &httpError{status: http.StatusServiceUnavailable, msg: "the audit log is not available on this server"}
)

// isAdminRoute reports whether path is reserved for admin scope
// regardless of method: settings, notification channels (whose webhook
// URLs are secrets) and data cleanup / export (/api/admin).
func isAdminRoute(path string) bool {
	for _, base := range []string{"/api/settings", "/api/notifications", "/api/admin"} {
		if path == base || strings.HasPrefix(path, base+"/") {
			return true
		}
	}
	return false
}

func (s *server) settingsStore() (store.SettingsStore, error) {
	ss, ok := s.store.(store.SettingsStore)
	if !ok {
		return nil, errNoSettings
	}
	return ss, nil
}

// currentRetention is the retention in force: the live one when the
// server has one, else the one it started with.
func (s *server) currentRetention() time.Duration {
	if s.runtime != nil {
		return s.runtime.Retention()
	}
	return s.retention
}

// effectiveSettings folds the stored rows over the defaults and reports
// the live values of the General settings.
func (s *server) effectiveSettings(rows []model.Setting) model.Settings {
	out := model.Settings{
		Palette:   model.DefaultPalette,
		Palettes:  slices.Clone(model.Palettes),
		Retention: appconfig.FormatRetention(s.currentRetention()),
		Allowlist: []string{},
		Sources:   map[string]string{},
	}
	if s.runtime != nil {
		out.RuntimeAvailable = true
		out.PublicURL = s.runtime.PublicURL()
		out.Allowlist = appconfig.Entries(s.runtime.Allowlist())
	}
	source := func(name string) { out.Sources[name] = model.SourceStartup }
	for _, n := range []string{"palette", "retention", "public_url", "allowlist"} {
		source(n)
	}
	var latest *model.Setting
	for i := range rows {
		r := &rows[i]
		switch r.Key {
		case model.SettingPalette:
			if model.IsPalette(r.Value) {
				out.Palette = r.Value
				out.Sources["palette"] = model.SourceUI
			}
		case model.SettingRetention:
			out.Sources["retention"] = model.SourceUI
		case model.SettingPublicURL:
			out.Sources["public_url"] = model.SourceUI
		case model.SettingAllowlist:
			out.Sources["allowlist"] = model.SourceUI
		default:
			continue
		}
		if latest == nil || r.UpdatedAt.After(latest.UpdatedAt) {
			latest = r
		}
	}
	if latest != nil {
		at := latest.UpdatedAt
		out.UpdatedAt, out.UpdatedBy = &at, latest.UpdatedBy
	}
	return out
}

// actorName is who a change is recorded for.
func actorName(r *http.Request) string {
	id, ok := model.IdentityFrom(r.Context())
	if !ok || id.Name == "" {
		return "unknown"
	}
	return id.Name
}

// audit records a change in the audit log (best effort: a failure is
// logged and never fails the request). detail must not contain secrets.
func (s *server) audit(r *http.Request, action, target, detail string) {
	s.auditAs(r, actorName(r), action, target, detail)
}

// auditAs is audit with an explicit actor, for routes without an identity
// (sign-in). actor, target and detail must not contain secrets.
func (s *server) auditAs(r *http.Request, actor, action, target, detail string) {
	s.log.Info("audit", "action", action, "target", target, "by", actor, "detail", detail)
	as, ok := s.store.(store.AuditStore)
	if !ok {
		return
	}
	// The change is done; record it even if the client has gone away.
	ctx := context.WithoutCancel(r.Context())
	if err := as.AppendAudit(ctx, model.AuditEntry{Actor: actor, Action: action, Target: target, Detail: detail}); err != nil {
		s.log.Warn("audit: append", "action", action, "error", err)
	}
}

func (s *server) handleGetSettings(w http.ResponseWriter, r *http.Request) {
	ss, err := s.settingsStore()
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	rows, err := ss.ListSettings(r.Context())
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, s.effectiveSettings(rows))
}

// settingChange is one validated change: what to store, what to apply and
// what to record.
type settingChange struct {
	key, name string
	value     string // stored
	apply     func()
	from, to  string // audit detail
}

func (s *server) handleUpdateSettings(w http.ResponseWriter, r *http.Request) {
	ss, err := s.settingsStore()
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	var req model.UpdateSettingsRequest
	if err := decodeJSON(w, r, &req); err != nil {
		s.writeErr(w, r, err)
		return
	}
	rows, err := ss.ListSettings(r.Context())
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	cur := s.effectiveSettings(rows)

	var (
		changes  []settingChange
		problems []string
	)
	if req.Palette != nil {
		if !model.IsPalette(*req.Palette) {
			problems = append(problems, "palette: must be one of "+strings.Join(model.Palettes, ", "))
		} else {
			changes = append(changes, settingChange{key: model.SettingPalette, name: "palette", value: *req.Palette, from: cur.Palette, to: *req.Palette})
		}
	}
	general := req.Retention != nil || req.PublicURL != nil || req.Allowlist != nil
	if general && s.runtime == nil {
		s.writeErr(w, r, errNoRuntime)
		return
	}
	if req.Retention != nil {
		d, err := appconfig.ParseRetention(*req.Retention)
		switch {
		case err != nil:
			problems = append(problems, "retention: "+err.Error())
		case d > 0 && !s.canPrune():
			s.writeErr(w, r, errNoPruner)
			return
		default:
			v := appconfig.FormatRetention(d)
			changes = append(changes, settingChange{key: model.SettingRetention, name: "retention", value: v,
				apply: func() { s.runtime.SetRetention(d) }, from: orForever(cur.Retention), to: orForever(v)})
		}
	}
	if req.PublicURL != nil {
		u, err := appconfig.ParsePublicURL(*req.PublicURL)
		if err != nil {
			problems = append(problems, "public_url: "+err.Error())
		} else {
			changes = append(changes, settingChange{key: model.SettingPublicURL, name: "public URL", value: u,
				apply: func() { s.runtime.SetPublicURL(u) }, from: orNone(cur.PublicURL), to: orNone(u)})
		}
	}
	if req.Allowlist != nil {
		list, err := appconfig.ParseAllowlist(*req.Allowlist)
		switch {
		case err != nil:
			problems = append(problems, "allowlist: "+err.Error())
		case list.AllowsAll() && !req.ConfirmAllowAll:
			problems = append(problems, `allowlist: "*" lets runs send load to any host; set confirm_allow_all to true to accept that`)
		default:
			changes = append(changes, settingChange{key: model.SettingAllowlist, name: "target allowlist", value: list.String(),
				apply: func() { s.runtime.SetAllowlist(list) },
				from:  strings.Join(cur.Allowlist, ", "), to: strings.Join(appconfig.Entries(list), ", ")})
		}
	}
	if len(problems) == 0 && len(changes) == 0 {
		problems = append(problems, "no setting given")
	}
	if len(problems) > 0 {
		writeError(w, http.StatusBadRequest, "invalid settings", problems...)
		return
	}

	kv := make(map[string]string, len(changes))
	for _, c := range changes {
		kv[c.key] = c.value
	}
	by := actorName(r)
	if err := ss.SetSettings(r.Context(), by, kv); err != nil {
		s.writeErr(w, r, err)
		return
	}
	for _, c := range changes {
		if c.apply != nil {
			c.apply()
		}
		if c.from != c.to {
			s.audit(r, model.AuditSettingChanged, c.name, c.from+" -> "+c.to)
		}
	}
	rows, err = ss.ListSettings(r.Context())
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, s.effectiveSettings(rows))
}

func orForever(v string) string {
	if v == "" {
		return "keep forever"
	}
	return v
}

func orNone(v string) string {
	if v == "" {
		return "none"
	}
	return v
}

func (s *server) canPrune() bool {
	_, ok := s.store.(store.Pruner)
	return ok
}

// handleRetentionPreview answers GET /api/settings/retention-preview?value=
// with the finished runs a retention would delete right now (nothing is
// deleted).
func (s *server) handleRetentionPreview(w http.ResponseWriter, r *http.Request) {
	p, ok := s.store.(store.Pruner)
	if !ok {
		s.writeErr(w, r, errNoPruner)
		return
	}
	raw := r.URL.Query().Get("value")
	d, err := appconfig.ParseRetention(raw)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid retention", "value: "+err.Error())
		return
	}
	out := model.RetentionPreview{Retention: appconfig.FormatRetention(d), Oldest: []model.RetentionPreviewRun{}}
	if d > 0 {
		runs, err := p.PruneRuns(r.Context(), time.Now().Add(-d), true)
		if err != nil {
			s.writeErr(w, r, err)
			return
		}
		out.Count = len(runs)
		for _, run := range runs[:min(len(runs), 10)] {
			out.Oldest = append(out.Oldest, model.RetentionPreviewRun{ID: run.ID, TestName: run.TestName, Status: run.Status, StartedAt: run.StartedAt})
		}
	}
	writeJSON(w, http.StatusOK, out)
}

// handleAudit answers GET /api/audit?limit=&offset= (newest first).
func (s *server) handleAudit(w http.ResponseWriter, r *http.Request) {
	as, ok := s.store.(store.AuditStore)
	if !ok {
		s.writeErr(w, r, errNoAudit)
		return
	}
	atoi := func(name string) (int, error) {
		v := r.URL.Query().Get(name)
		if v == "" {
			return 0, nil
		}
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 {
			return 0, fmt.Errorf("%s: must be a non-negative number", name)
		}
		return n, nil
	}
	limit, err1 := atoi("limit")
	offset, err2 := atoi("offset")
	if err := firstErr(err1, err2); err != nil {
		writeError(w, http.StatusBadRequest, "invalid query", err.Error())
		return
	}
	if caller, _ := model.IdentityFrom(r.Context()); caller.Scope == model.ScopeAdmin {
		list, err := as.ListAudit(r.Context(), limit, offset)
		if err != nil {
			s.writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, list)
		return
	}
	list, err := memberAudit(r.Context(), as, limit, offset)
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, list)
}

// memberAuditHidden reports whether a non-admin caller must not see an
// audit entry: sign-ins (typed emails, client addresses), user accounts and
// API tokens are about people, not about the shared work.
func memberAuditHidden(action string) bool {
	for _, p := range []string{"auth.", "user.", "token."} {
		if strings.HasPrefix(action, p) {
			return true
		}
	}
	return false
}

// memberAuditScan caps how many entries one member request reads while
// skipping hidden ones.
const memberAuditScan = 20000

// memberAudit pages through the log without the hidden entries: offset and
// limit count visible entries (limit as in store.ListAudit: 1..500, else 100).
func memberAudit(ctx context.Context, as store.AuditStore, limit, offset int) ([]model.AuditEntry, error) {
	if limit < 1 || limit > store.MaxAuditList {
		limit = 100
	}
	out := []model.AuditEntry{}
	skip := offset
	for read := 0; read < memberAuditScan; {
		page, err := as.ListAudit(ctx, store.MaxAuditList, read)
		if err != nil {
			return nil, err
		}
		for _, e := range page {
			if memberAuditHidden(e.Action) {
				continue
			}
			if skip > 0 {
				skip--
				continue
			}
			out = append(out, e)
			if len(out) == limit {
				return out, nil
			}
		}
		if len(page) < store.MaxAuditList {
			break
		}
		read += len(page)
	}
	return out, nil
}

func firstErr(errs ...error) error {
	for _, e := range errs {
		if e != nil {
			return e
		}
	}
	return nil
}

// handleAppearance answers GET /api/appearance. A store without settings
// answers with the default palette instead of failing, so the UI always
// has something to apply.
func (s *server) handleAppearance(w http.ResponseWriter, r *http.Request) {
	out := model.Appearance{Palette: model.DefaultPalette}
	if ss, ok := s.store.(store.SettingsStore); ok {
		rows, err := ss.ListSettings(r.Context())
		if err != nil {
			s.writeErr(w, r, err)
			return
		}
		out.Palette = s.effectiveSettings(rows).Palette
	}
	writeJSON(w, http.StatusOK, out)
}
