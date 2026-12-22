package api

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/authprofile"
	"github.com/hakanngul/GoLoadTestingApp/internal/data"
	"github.com/hakanngul/GoLoadTestingApp/internal/environ"
	"github.com/hakanngul/GoLoadTestingApp/internal/model"
	"github.com/hakanngul/GoLoadTestingApp/internal/scenario"
	"github.com/hakanngul/GoLoadTestingApp/internal/scheduler"
	"github.com/hakanngul/GoLoadTestingApp/internal/secret"
	"github.com/hakanngul/GoLoadTestingApp/internal/store"
	"github.com/hakanngul/GoLoadTestingApp/internal/suite"
)

// Import of an export ZIP (POST /api/admin/import, superadmin; the contract
// is docs/import-plan.md). Everything is matched by name. A preview plans
// every item and writes nothing; apply writes item by item (not in one
// transaction): an item that fails is reported and the others still go in.

// Limits of an import.
const (
	maxImportBody    = 64 << 20 // upload, multipart overhead included
	maxImportEntries = 50_000   // entries in the ZIP
	maxImportTotal   = 1 << 30  // bytes after decompression, all entries together
)

// Import modes and conflict policies (form fields mode and on_conflict).
const (
	importPreview   = "preview"
	importApply     = "apply"
	importSkipDup   = "skip"
	importOverwrite = "overwrite"
)

// What an import does with one item (ImportXxxItem.Action).
const (
	actCreate    = "create"
	actOverwrite = "overwrite"
	actSkip      = "skip"
	actError     = "error"
	actSet       = "set" // environments
)

// ImportReport is the answer of POST /api/admin/import.
type ImportReport struct {
	// Applied is false for a preview (nothing was written).
	Applied       bool                  `json:"applied"`
	SourceVersion string                `json:"source_version"`
	ExportedAt    string                `json:"exported_at"` // RFC 3339; "" when the manifest has none
	Summary       ImportSummary         `json:"summary"`     // tests, auth profiles, suites and schedules
	Tests         []ImportTestItem      `json:"tests"`
	AuthProfiles  []ImportProfileItem   `json:"auth_profiles"`
	Suites        []ImportSuiteItem     `json:"suites"`
	Schedules     []ImportScheduleItem  `json:"schedules"`
	Environments  ImportEnvironmentItem `json:"environments"`
	Warnings      []string              `json:"warnings"`
}

// ImportSummary counts the items by action.
type ImportSummary struct {
	Create    int `json:"create"`
	Overwrite int `json:"overwrite"`
	Skip      int `json:"skip"`
	Error     int `json:"error"`
}

// ImportTestItem is one test of the export.
type ImportTestItem struct {
	Name     string   `json:"name"`
	Action   string   `json:"action"` // create | overwrite | skip | error
	Files    int      `json:"files"`
	Warnings []string `json:"warnings"`
	Error    string   `json:"error"`
}

// ImportProfileItem is one auth profile of the export.
type ImportProfileItem struct {
	Name    string `json:"name"`
	Action  string `json:"action"`  // create | overwrite | skip | error
	Secrets string `json:"secrets"` // included | missing
	Error   string `json:"error"`
}

// ImportSuiteItem is one test suite of the export.
type ImportSuiteItem struct {
	Name         string   `json:"name"`
	Action       string   `json:"action"` // create | overwrite | skip | error
	MissingTests []string `json:"missing_tests"`
	Error        string   `json:"error"`
}

// ImportScheduleItem is one schedule of the export.
type ImportScheduleItem struct {
	Name   string `json:"name"`
	Test   string `json:"test"`
	Action string `json:"action"` // create | skip | error
	Error  string `json:"error"`
}

// ImportEnvironmentItem is the environment table of the export.
type ImportEnvironmentItem struct {
	Action string `json:"action"` // set | skip | error
	Reason string `json:"reason"`
	Error  string `json:"error"`
}

// zipIndex reads the entries of an uploaded ZIP by exact name, with limits
// against ZIP bombs.
type zipIndex struct {
	files map[string]*zip.File
	total int64
}

func newZipIndex(zr *zip.Reader) (*zipIndex, error) {
	if len(zr.File) > maxImportEntries {
		return nil, badRequest("the ZIP has too many entries (limit %d)", maxImportEntries)
	}
	z := &zipIndex{files: make(map[string]*zip.File, len(zr.File))}
	for _, f := range zr.File {
		if !f.FileInfo().IsDir() {
			z.files[f.Name] = f
		}
	}
	return z, nil
}

// read returns the content of the entry name; found is false when the ZIP
// has no such entry.
func (z *zipIndex) read(name string) (content []byte, found bool, err error) {
	f, ok := z.files[name]
	if !ok {
		return nil, false, nil
	}
	if f.UncompressedSize64 > maxFileBody {
		return nil, true, fmt.Errorf("%s is too large (limit %d bytes)", name, maxFileBody)
	}
	rc, err := f.Open()
	if err != nil {
		return nil, true, err
	}
	defer rc.Close()
	b, err := io.ReadAll(io.LimitReader(rc, maxFileBody+1))
	if err != nil {
		return nil, true, err
	}
	if len(b) > maxFileBody {
		return nil, true, fmt.Errorf("%s is too large (limit %d bytes)", name, maxFileBody)
	}
	if z.total += int64(len(b)); z.total > maxImportTotal {
		return nil, true, fmt.Errorf("the ZIP is too large after decompression (limit %d bytes)", int64(maxImportTotal))
	}
	return b, true, nil
}

// dirFiles lists the entries directly under dir, sorted.
func (z *zipIndex) dirFiles(dir string) []string {
	var out []string
	prefix := dir + "/"
	for name := range z.files {
		if rest, ok := strings.CutPrefix(name, prefix); ok && rest != "" && !strings.Contains(rest, "/") {
			out = append(out, rest)
		}
	}
	slices.Sort(out)
	return out
}

// importManifest is the part of manifest.json an import reads.
type importManifest struct {
	ExportedAt time.Time    `json:"exported_at"`
	Version    string       `json:"version"`
	Tests      []exportTest `json:"tests"`
}

// importer holds the state of one import request.
type importer struct {
	s         *server
	ctx       context.Context
	apply     bool
	overwrite bool
	zip       *zipIndex
	man       importManifest
	by        string
	rep       *ImportReport

	// secrets are the decrypted secrets by profile name; nil when the ZIP
	// has none or no passphrase was given.
	secrets map[string]profileSecrets
	// profiles are the auth profiles that exist, or will exist after the
	// import, by name.
	profiles map[string]model.AuthProfile
	// tests maps test names on this server (existing or imported) to IDs.
	// A test a preview would create has the ID "preview:<name>".
	tests map[string]string
	// zipTests maps test IDs of the export to their names.
	zipTests map[string]string
}

// handleImport reads an export ZIP and plans or applies it.
func (s *server) handleImport(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxImportBody)
	if err := r.ParseMultipartForm(8 << 20); err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			s.writeErr(w, r, err)
			return
		}
		s.writeErr(w, r, badRequest("expected a multipart/form-data upload with a file field"))
		return
	}
	defer r.MultipartForm.RemoveAll()

	mode := strings.TrimSpace(r.FormValue("mode"))
	switch mode {
	case "":
		mode = importPreview
	case importPreview, importApply:
	default:
		s.writeErr(w, r, badRequest("mode must be preview or apply"))
		return
	}
	conflict := strings.TrimSpace(r.FormValue("on_conflict"))
	switch conflict {
	case "":
		conflict = importSkipDup
	case importSkipDup, importOverwrite:
	default:
		s.writeErr(w, r, badRequest("on_conflict must be skip or overwrite"))
		return
	}
	passphrase := r.FormValue("passphrase")

	file, hdr, err := r.FormFile("file")
	if err != nil {
		s.writeErr(w, r, badRequest("the file field (the export ZIP) is required"))
		return
	}
	defer file.Close()
	zr, err := zip.NewReader(file, hdr.Size)
	if err != nil {
		s.writeErr(w, r, badRequest("the file is not a valid ZIP archive"))
		return
	}
	zi, err := newZipIndex(zr)
	if err != nil {
		s.writeErr(w, r, err)
		return
	}

	im := &importer{
		s: s, ctx: r.Context(), apply: mode == importApply, overwrite: conflict == importOverwrite,
		zip: zi, by: actorName(r),
		rep: &ImportReport{
			Tests: []ImportTestItem{}, AuthProfiles: []ImportProfileItem{}, Suites: []ImportSuiteItem{},
			Schedules: []ImportScheduleItem{}, Warnings: []string{},
		},
		profiles: map[string]model.AuthProfile{}, tests: map[string]string{}, zipTests: map[string]string{},
	}
	if err := im.readManifest(); err != nil {
		s.writeErr(w, r, err)
		return
	}
	if err := im.readSecrets(passphrase); err != nil {
		s.writeErr(w, r, err)
		return
	}

	if im.apply {
		// The same lock as the cleanup: two data changes at once make no sense.
		s.cleanupMu.Lock()
		defer s.cleanupMu.Unlock()
		// Once started, an import finishes even if the client goes away.
		im.ctx = context.WithoutCancel(r.Context())
	}
	if err := im.run(); err != nil {
		s.writeErr(w, r, err)
		return
	}
	im.rep.Applied = im.apply
	im.summarize()
	if im.apply {
		created := 0
		for _, t := range im.rep.Tests {
			if t.Action == actCreate || t.Action == actOverwrite {
				created++
			}
		}
		profiles := 0
		for _, p := range im.rep.AuthProfiles {
			if p.Action == actCreate || p.Action == actOverwrite {
				profiles++
			}
		}
		s.audit(r, model.AuditDataImport, "import", fmt.Sprintf("%d tests, %d profiles imported", created, profiles))
	}
	writeJSON(w, http.StatusOK, im.rep)
}

func (im *importer) readManifest() error {
	b, found, err := im.zip.read("manifest.json")
	switch {
	case !found:
		return badRequest("not a GoLoad export: manifest.json is missing")
	case err != nil:
		return badRequest("manifest.json cannot be read")
	}
	if err := json.Unmarshal(b, &im.man); err != nil {
		return badRequest("manifest.json is not valid JSON")
	}
	im.rep.SourceVersion = im.man.Version
	if !im.man.ExportedAt.IsZero() {
		im.rep.ExportedAt = im.man.ExportedAt.UTC().Format(time.RFC3339)
	}
	for _, t := range im.man.Tests {
		im.zipTests[t.ID] = strings.TrimSpace(t.Name)
	}
	return nil
}

// readSecrets decrypts secrets.json with the passphrase. A wrong passphrase
// is a 400; no passphrase leaves the profiles without passwords.
func (im *importer) readSecrets(passphrase string) error {
	b, found, err := im.zip.read("secrets.json")
	switch {
	case !found:
		if passphrase != "" {
			im.warn("a passphrase was given, but the export has no secrets.json")
		}
		return nil
	case err != nil:
		return badRequest("secrets.json cannot be read")
	case passphrase == "":
		im.warn("the export has encrypted secrets, but no passphrase was given: auth profiles are imported without passwords")
		return nil
	}
	var blob secret.PassphraseBlob
	if err := json.Unmarshal(b, &blob); err != nil {
		return badRequest("secrets.json is not valid")
	}
	plain, err := secret.OpenWithPassphrase(passphrase, blob)
	switch {
	case errors.Is(err, secret.ErrWrongPassphrase):
		return badRequest("wrong passphrase")
	case err != nil:
		return badRequest("secrets.json is not valid")
	}
	var m map[string]profileSecrets
	if err := json.Unmarshal(plain, &m); err != nil {
		return badRequest("secrets.json is not valid")
	}
	im.secrets = m
	if im.secrets == nil {
		im.secrets = map[string]profileSecrets{}
	}
	return nil
}

func (im *importer) warn(msg string) { im.rep.Warnings = append(im.rep.Warnings, msg) }

// run imports in dependency order: auth profiles, environments, tests,
// suites, schedules.
func (im *importer) run() error {
	if err := im.importProfiles(); err != nil {
		return err
	}
	if err := im.importEnvironments(); err != nil {
		return err
	}
	if err := im.importTests(); err != nil {
		return err
	}
	if err := im.importSuites(); err != nil {
		return err
	}
	return im.importSchedules()
}

func (im *importer) summarize() {
	count := func(action string) {
		switch action {
		case actCreate:
			im.rep.Summary.Create++
		case actOverwrite:
			im.rep.Summary.Overwrite++
		case actSkip:
			im.rep.Summary.Skip++
		case actError:
			im.rep.Summary.Error++
		}
	}
	for _, x := range im.rep.Tests {
		count(x.Action)
	}
	for _, x := range im.rep.AuthProfiles {
		count(x.Action)
	}
	for _, x := range im.rep.Suites {
		count(x.Action)
	}
	for _, x := range im.rep.Schedules {
		count(x.Action)
	}
}

// failed logs an unexpected store error and returns the text for the report.
func (im *importer) failed(what string, err error) string {
	im.s.log.Error("import failed", "what", what, "error", err)
	return "internal server error"
}

// errText is the report text of a validation error.
func errText(err error) string {
	var he *httpError
	if errors.As(err, &he) {
		if len(he.details) > 0 {
			return he.msg + ": " + strings.Join(he.details, "; ")
		}
		return he.msg
	}
	return err.Error()
}

// readList decodes the JSON list entry name into out. A missing entry is
// fine (older exports); an unreadable one is a warning and leaves out empty.
func (im *importer) readList(name string, out any) bool {
	b, found, err := im.zip.read(name)
	if !found {
		return false
	}
	if err != nil || json.Unmarshal(b, out) != nil {
		im.warn(name + " cannot be read and is skipped")
		return false
	}
	return true
}

// ---- auth profiles ----------------------------------------------------------

func (im *importer) importProfiles() error {
	ps, ok := im.s.store.(store.AuthProfileStore)
	existing := map[string]model.AuthProfile{}
	if ok {
		list, err := ps.ListAuthProfiles(im.ctx)
		if err != nil {
			return err
		}
		for _, p := range list {
			existing[p.Name] = p
			im.profiles[p.Name] = p
		}
	}
	var list []model.AuthProfile
	if !im.readList("auth_profiles.json", &list) {
		return nil
	}
	seen := map[string]bool{}
	for _, p := range list {
		normalizeProfile(&p)
		item := ImportProfileItem{Name: p.Name, Secrets: "missing"}
		sec, has := im.secrets[p.Name]
		if has {
			item.Secrets = "included"
		}
		// The ZIP's passwords are never trusted: they come from secrets.json
		// or stay empty.
		p.ID, p.CreatedAt, p.UpdatedAt = "", time.Time{}, time.Time{}
		importCredentials(p.Accounts, p.SecretVars, sec.Accounts, sec.SecretVars)
		for name, v := range p.Environments {
			es := sec.Environments[name]
			importCredentials(v.Accounts, v.SecretVars, es.Accounts, es.SecretVars)
		}

		cur, exists := existing[p.Name]
		switch {
		case !ok || im.s.authProfiles == nil:
			item.Action, item.Error = actError, errNoAuthProfiles.msg
		case seen[p.Name]:
			item.Action, item.Error = actError, "this name appears more than once in the export"
		default:
			if err := authprofile.Validate(p); err != nil {
				item.Action, item.Error = actError, "invalid auth profile: "+strings.Join(validationDetails(err), "; ")
			}
		}
		seen[p.Name] = true
		if item.Action == "" {
			switch {
			case !exists:
				item.Action = actCreate
			case im.overwrite:
				item.Action = actOverwrite
				keepStoredSecrets(&p, cur)
			default:
				item.Action = actSkip
			}
		}
		switch item.Action {
		case actCreate:
			if im.apply {
				created, err := ps.CreateAuthProfile(im.ctx, p)
				if err != nil {
					item.Action = actError
					item.Error = profileWriteErr(im, err, p.Name)
					break
				}
				p = created
			}
			im.profiles[p.Name] = p
		case actOverwrite:
			if im.apply {
				p.ID, p.CreatedAt = cur.ID, cur.CreatedAt
				updated, err := ps.UpdateAuthProfile(im.ctx, p)
				if err != nil {
					item.Action = actError
					item.Error = profileWriteErr(im, err, p.Name)
					break
				}
				im.s.authProfiles.Drop(updated.ID) // the next run logs in with the new definition
				p = updated
			}
			im.profiles[p.Name] = p
		}
		im.rep.AuthProfiles = append(im.rep.AuthProfiles, item)
	}
	return nil
}

func profileWriteErr(im *importer, err error, name string) string {
	if errors.Is(err, store.ErrConflict) {
		return fmt.Sprintf("an auth profile named %q already exists", name)
	}
	return im.failed("auth profile", err)
}

// importCredentials sets the passwords and secret values of accounts and
// vars (one environment) from the secrets of the same environment. The
// ZIP's own values are never trusted: what secrets.json lacks stays empty.
func importCredentials(accounts []model.AuthAccount, vars map[string]string, secAccounts []model.AuthAccount, secVars map[string]string) {
	for i, a := range accounts {
		accounts[i].Password = ""
		for _, sa := range secAccounts {
			if sa.Username == a.Username && sa.Password != model.MaskedSecret {
				accounts[i].Password = sa.Password
			}
		}
	}
	for k := range vars {
		vars[k] = ""
		if v := secVars[k]; v != model.MaskedSecret {
			vars[k] = v
		}
	}
}

// keepStoredSecrets fills the secrets p came without (empty) from the stored
// profile cur: accounts are matched by username, variables by name; a
// variant keeps the values of the same environment only.
func keepStoredSecrets(p *model.AuthProfile, cur model.AuthProfile) {
	keepStoredCredentials(p.Accounts, p.SecretVars, cur.Accounts, cur.SecretVars)
	for name, v := range p.Environments {
		c := cur.Environments[name]
		keepStoredCredentials(v.Accounts, v.SecretVars, c.Accounts, c.SecretVars)
	}
}

func keepStoredCredentials(accounts []model.AuthAccount, vars map[string]string, curAccounts []model.AuthAccount, curVars map[string]string) {
	for i, a := range accounts {
		if a.Password != "" {
			continue
		}
		for _, ca := range curAccounts {
			if ca.Username == a.Username {
				accounts[i].Password = ca.Password
			}
		}
	}
	for k, v := range vars {
		if v == "" {
			vars[k] = curVars[k]
		}
	}
}

// ---- environments -----------------------------------------------------------

func (im *importer) importEnvironments() error {
	item := &im.rep.Environments
	b, found, err := im.zip.read("environments.json")
	switch {
	case !found:
		*item = ImportEnvironmentItem{Action: actSkip, Reason: "not in the export"}
		return nil
	case err != nil:
		*item = ImportEnvironmentItem{Action: actError, Error: "environments.json cannot be read"}
		return nil
	}
	parse := func() (model.EnvironmentConfig, bool) {
		var cfg model.EnvironmentConfig
		if json.Unmarshal(b, &cfg) != nil {
			return cfg, false
		}
		return cfg, true
	}
	cfg, ok := parse()
	if !ok {
		*item = ImportEnvironmentItem{Action: actError, Error: "environments.json is not valid JSON"}
		return nil
	}
	ss, serr := im.s.settingsStore()
	if serr != nil {
		*item = ImportEnvironmentItem{Action: actError, Error: errNoSettings.msg}
		return nil
	}
	cur, err := environ.Load(im.ctx, ss)
	if err != nil {
		*item = ImportEnvironmentItem{Action: actError, Error: im.failed("environments", err)}
		return nil
	}
	if cur.Stored && !im.overwrite {
		*item = ImportEnvironmentItem{Action: actSkip, Reason: "already configured"}
		return nil
	}
	if !im.apply {
		if d := environ.Validate(&cfg); len(d) > 0 {
			*item = ImportEnvironmentItem{Action: actError, Error: "invalid environments: " + strings.Join(d, "; ")}
			return nil
		}
		*item = ImportEnvironmentItem{Action: actSet}
		return nil
	}
	details, err := environ.Save(im.ctx, ss, im.by, cfg)
	switch {
	case err != nil:
		*item = ImportEnvironmentItem{Action: actError, Error: im.failed("environments", err)}
	case len(details) > 0:
		*item = ImportEnvironmentItem{Action: actError, Error: "invalid environments: " + strings.Join(details, "; ")}
	default:
		*item = ImportEnvironmentItem{Action: actSet}
	}
	return nil
}

// ---- tests ------------------------------------------------------------------

type importFile struct {
	name    string
	content []byte
}

func (im *importer) importTests() error {
	existing := map[string]model.Test{}
	list, err := im.s.store.ListTests(im.ctx)
	if err != nil {
		return err
	}
	for _, t := range list {
		existing[t.Name] = t
		im.tests[t.Name] = t.ID
	}
	seen := map[string]bool{}
	for _, mt := range im.man.Tests {
		name := strings.TrimSpace(mt.Name)
		item := ImportTestItem{Name: name, Warnings: []string{}}
		req := testRequest{Name: name}
		var files []importFile

		var perr error
		var sc *scenario.Scenario
		switch {
		case !strings.HasPrefix(mt.File, "tests/") || !strings.HasSuffix(mt.File, ".yaml"):
			perr = badRequest("invalid scenario file name in the manifest")
		case seen[name]:
			perr = badRequest("this name appears more than once in the export")
		default:
			var yaml []byte
			var found bool
			yaml, found, perr = im.zip.read(mt.File)
			if perr == nil && !found {
				perr = badRequest("the scenario file %s is missing from the ZIP", mt.File)
			}
			req.YAML = string(yaml)
		}
		seen[name] = true
		if perr == nil {
			if perr = validateTest(&req); perr == nil {
				item.Name = req.Name
				sc, _ = scenario.Parse([]byte(req.YAML))
				files, perr = im.testFiles(strings.TrimSuffix(mt.File, ".yaml"), &item)
			}
		}
		if perr != nil {
			item.Action, item.Error = actError, errText(perr)
			im.rep.Tests = append(im.rep.Tests, item)
			continue
		}
		item.Files = len(files)
		item.Warnings = append(item.Warnings, im.testWarnings(sc, files)...)

		cur, exists := existing[req.Name]
		switch {
		case !exists:
			item.Action = actCreate
		case im.overwrite:
			item.Action = actOverwrite
		default:
			item.Action = actSkip
		}
		switch item.Action {
		case actCreate:
			id := "preview:" + req.Name
			if im.apply {
				created, err := im.s.store.CreateTest(im.ctx, model.Test{Name: req.Name, YAML: req.YAML})
				if err != nil {
					item.Action, item.Error = actError, im.testWriteErr(err)
					break
				}
				id = created.ID
				if msg := im.putFiles(id, files); msg != "" {
					item.Action, item.Error = actError, msg
				}
			}
			im.tests[req.Name] = id
		case actOverwrite:
			if im.apply {
				if _, err := im.s.store.UpdateTest(im.ctx, model.Test{ID: cur.ID, Name: req.Name, YAML: req.YAML}); err != nil {
					item.Action, item.Error = actError, im.testWriteErr(err)
					break
				}
				if msg := im.putFiles(cur.ID, files); msg != "" {
					item.Action, item.Error = actError, msg
				}
			}
		}
		im.rep.Tests = append(im.rep.Tests, item)
	}
	return nil
}

func (im *importer) testWriteErr(err error) string {
	if errors.Is(err, store.ErrConflict) {
		return "test name already exists"
	}
	return im.failed("test", err)
}

// putFiles stores the data files of a saved test; it returns the report
// error text, "" when all went in.
func (im *importer) putFiles(testID string, files []importFile) string {
	for _, f := range files {
		if err := im.s.store.PutFile(im.ctx, testID, f.name, f.content); err != nil {
			im.failed("test file", err)
			return fmt.Sprintf("the test is saved, but its data file %q could not be stored", f.name)
		}
	}
	return ""
}

// testFiles reads the data files of the test whose scenario is dir+".yaml".
// Files with names a test cannot have are left out with a warning.
func (im *importer) testFiles(dir string, item *ImportTestItem) ([]importFile, error) {
	var out []importFile
	for _, name := range im.zip.dirFiles(dir) {
		if checkFileName(name) != nil {
			item.Warnings = append(item.Warnings, fmt.Sprintf("data file %q has an invalid name and is not imported", name))
			continue
		}
		b, _, err := im.zip.read(path.Join(dir, name))
		if err != nil {
			return nil, badRequest("the data file %s cannot be read: it is too large or damaged", name)
		}
		out = append(out, importFile{name: name, content: b})
	}
	return out, nil
}

// testWarnings are the hints of POST /api/validate that apply to an import:
// an unknown auth profile (those of the export count as known) and variables
// nothing defines.
func (im *importer) testWarnings(sc *scenario.Scenario, files []importFile) []string {
	out := []string{}
	if sc == nil {
		return out
	}
	if a := sc.Auth; a != nil && a.Type == scenario.AuthProfileType {
		if p, ok := im.profiles[a.Profile]; ok {
			sc.ProfileVars = authprofile.Vars(p)
		} else {
			out = append(out, fmt.Sprintf("auth.profile: no auth profile named %q (Settings › Auth profiles); runs will be rejected", a.Profile))
		}
	}
	var columns []string
	known := sc.Data == nil
	if sc.Data != nil {
		base := filepath.Base(sc.Data.File)
		i := slices.IndexFunc(files, func(f importFile) bool { return f.name == base })
		if i < 0 {
			out = append(out, fmt.Sprintf("the data file %q is not in the export", base))
		} else if h, err := data.Header(bytes.NewReader(files[i].content)); err == nil {
			columns, known = h, true
		}
	}
	for _, is := range sc.CheckVars(columns, known) {
		out = append(out, is.String())
	}
	return out
}

// ---- suites -----------------------------------------------------------------

func (im *importer) importSuites() error {
	var list []model.Suite
	if !im.readList("suites.json", &list) {
		return nil
	}
	existing := map[string]string{} // name -> ID
	ss, ok := im.s.store.(store.SuiteStore)
	if ok && im.s.suites != nil {
		cur, err := ss.ListSuites(im.ctx)
		if err != nil {
			return err
		}
		for _, su := range cur {
			existing[su.Name] = su.ID
		}
	}
	seen := map[string]bool{}
	for _, su := range list {
		name := strings.TrimSpace(su.Name)
		item := ImportSuiteItem{Name: name, MissingTests: []string{}}
		req := model.SuiteRequest{Name: name, Description: su.Description, Mode: su.Mode,
			StopOnFailure: su.StopOnFailure, GapMs: su.GapMs}
		for _, it := range su.Items {
			tn := im.zipTests[it.TestID]
			if tn == "" {
				tn = strings.TrimSpace(it.TestName)
			}
			id, ok := im.tests[tn]
			if !ok {
				missing := tn
				if missing == "" {
					missing = it.TestID
				}
				item.MissingTests = append(item.MissingTests, missing)
				continue
			}
			req.Items = append(req.Items, model.SuiteItem{TestID: id, Workers: it.Workers, Load: it.Load})
		}
		id, exists := existing[name]
		switch {
		case !ok || im.s.suites == nil:
			item.Action, item.Error = actError, errNoSuites.msg
		case seen[name]:
			item.Action, item.Error = actError, "this name appears more than once in the export"
		case len(req.Items) == 0:
			item.Action, item.Error = actError, "none of the tests of this suite exist on this server"
		case !exists:
			item.Action = actCreate
		case im.overwrite:
			item.Action = actOverwrite
		default:
			item.Action = actSkip
		}
		seen[name] = true
		if im.apply {
			var err error
			switch item.Action {
			case actCreate:
				_, err = im.s.suites.Create(im.ctx, req)
			case actOverwrite:
				_, err = im.s.suites.Update(im.ctx, id, req)
			}
			if err != nil {
				item.Action, item.Error = actError, im.suiteWriteErr(err)
			}
		}
		im.rep.Suites = append(im.rep.Suites, item)
	}
	return nil
}

func (im *importer) suiteWriteErr(err error) string {
	var ve *suite.ValidationError
	switch {
	case errors.As(err, &ve):
		return "invalid suite: " + strings.Join(ve.Details, "; ")
	case errors.Is(err, store.ErrConflict):
		return "suite name already exists"
	case errors.Is(err, suite.ErrActive):
		return "suite is running"
	}
	return im.failed("suite", err)
}

// ---- schedules --------------------------------------------------------------

func (im *importer) importSchedules() error {
	var list []model.Schedule
	if !im.readList("schedules.json", &list) {
		return nil
	}
	existing := map[string]bool{}
	if im.s.scheduler != nil {
		cur, err := im.s.scheduler.List(im.ctx, "")
		if err != nil {
			return err
		}
		for _, sc := range cur {
			existing[sc.Name] = true
		}
	}
	for _, sc := range list {
		spec := sc.ScheduleSpec
		scheduler.Normalize(&spec)
		tn := im.zipTests[spec.TestID]
		if tn == "" {
			tn = strings.TrimSpace(sc.TestName)
		}
		item := ImportScheduleItem{Name: spec.Name, Test: tn}
		id, found := im.tests[tn]
		switch {
		case im.s.scheduler == nil:
			item.Action, item.Error = actError, errNoScheduler.msg
		case spec.TestID == "" && spec.SuiteID != "":
			item.Action, item.Error = actError, "schedules of test suites are not imported"
		case !found:
			item.Action, item.Error = actError, fmt.Sprintf("the test %q does not exist on this server", tn)
		case existing[spec.Name]:
			item.Action = actSkip // schedules are never overwritten
		default:
			item.Action = actCreate
		}
		if item.Action == actCreate {
			existing[spec.Name] = true
			if im.apply {
				spec.TestID, spec.SuiteID = id, ""
				off := false
				// Disabled: the owner decides when an imported schedule starts firing.
				if _, err := im.s.scheduler.Create(im.ctx, model.ScheduleRequest{ScheduleSpec: spec, Enabled: &off}); err != nil {
					item.Action, item.Error = actError, im.scheduleWriteErr(err)
				}
			}
		}
		im.rep.Schedules = append(im.rep.Schedules, item)
	}
	return nil
}

func (im *importer) scheduleWriteErr(err error) string {
	var ve *scheduler.ValidationError
	if errors.As(err, &ve) {
		return "invalid schedule: " + strings.Join(ve.Details, "; ")
	}
	return im.failed("schedule", err)
}
