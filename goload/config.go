package goload

import (
	"bytes"
	"encoding/csv"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"gopkg.in/yaml.v3"

	"github.com/hakanngul/GoLoadTestingApp/internal/cli"
	"github.com/hakanngul/GoLoadTestingApp/internal/codescn"
	"github.com/hakanngul/GoLoadTestingApp/internal/protocol"
	"github.com/hakanngul/GoLoadTestingApp/internal/scenario"
)

// Func is one iteration of a virtual user. Failed requests are recorded as
// they happen. A returned error (or a panic) is recorded as a failed
// "scenario" step, unless a request of the iteration already failed.
type Func func(u *User) error

type config struct {
	baseURL    string
	timeout    time.Duration
	headers    map[string]string
	model      scenario.LoadModel
	stages     []LoadStage
	maxVUs     int
	onStart    Func
	onStop     Func
	dataName   string
	data       []byte
	dataMode   DataMode
	thresholds []map[string]any
}

// Option configures a scenario. These are defaults: the load profile, target
// and thresholds can be edited later in the web UI.
type Option func(*config)

// LoadStage ramps linearly to Target over Duration.
type LoadStage struct {
	Duration time.Duration
	Target   int
}

// Stage returns a LoadStage.
func Stage(d time.Duration, target int) LoadStage { return LoadStage{d, target} }

// BaseURL is the address relative request paths are resolved against. Required.
func BaseURL(u string) Option { return func(c *config) { c.baseURL = u } }

// Timeout bounds each request (default 30s).
func Timeout(d time.Duration) Option { return func(c *config) { c.timeout = d } }

// Header adds a header to every request.
func Header(name, value string) Option { return func(c *config) { c.headers[name] = value } }

// Users runs a closed model: stage targets are concurrent virtual users.
func Users(stages ...LoadStage) Option {
	return func(c *config) { c.model, c.stages = scenario.ModelClosed, stages }
}

// Rate runs an open model: stage targets are iterations started per second.
func Rate(stages ...LoadStage) Option {
	return func(c *config) { c.model, c.stages = scenario.ModelOpen, stages }
}

// MaxUsers caps the iterations in flight in the open model.
func MaxUsers(n int) Option { return func(c *config) { c.maxVUs = n } }

// OnStart runs fn once per virtual user before its first iteration, e.g. to
// log in; keep what it obtains with SetHeader or Store (cookies are kept
// automatically). If it fails, the iteration is skipped and fn is retried on
// the next one. In the open model (Rate) every iteration is a new user.
func OnStart(fn Func) Option { return func(c *config) { c.onStart = fn } }

// OnStop runs fn once when a virtual user finishes, e.g. to log out, if the
// user started successfully. It also runs when the run is stopped, and is
// given at most 10s. In the open model it runs after every iteration.
func OnStop(fn Func) Option { return func(c *config) { c.onStop = fn } }

// DataMode says how CSV rows are handed to iterations.
type DataMode = scenario.DataMode

// Row orders for CSV. Unique ends the run when every row has been used.
const (
	Sequential = scenario.DataSequential
	Random     = scenario.DataRandom
	Unique     = scenario.DataUnique
)

// CSV feeds one row to each iteration; read its columns with User.Var. The
// first line names the columns. Pass the content, usually with go:embed, so
// that workers and the server have it wherever the binary runs:
//
//	//go:embed users.csv
//	var users []byte
//	... goload.CSV("users.csv", users, goload.Sequential)
func CSV(name string, content []byte, mode DataMode) Option {
	return func(c *config) { c.dataName, c.data, c.dataMode = name, content, mode }
}

// Threshold fails the run unless metric (e.g. "latency.p95" in ms, or
// "error_rate" from 0 to 1) compares to value with op (lt, lte, gt, gte).
func Threshold(metric, op string, value float64) Option {
	return func(c *config) {
		c.thresholds = append(c.thresholds, map[string]any{"metric": metric, "op": op, "value": value})
	}
}

// Scenario registers fn under name. It panics on an invalid definition, which
// is a programming error. Call it before Main.
//
// Without Users or Rate the load is a 10s ramp to 10 users held for 50s.
func Scenario(name string, fn Func, opts ...Option) {
	if err := register(name, []UserType{{Name: name, Weight: 1, Run: fn}}, opts); err != nil {
		panic("goload: " + err.Error())
	}
}

func register(name string, types []UserType, opts []Option) error {
	if strings.TrimSpace(name) == "" {
		return errors.New("a scenario needs a name")
	}
	if err := checkTypes(types); err != nil {
		return fmt.Errorf("scenario %q: %w", name, err)
	}
	c := config{
		headers: map[string]string{},
		model:   scenario.ModelClosed,
		stages:  []LoadStage{Stage(10*time.Second, 10), Stage(50*time.Second, 10)},
	}
	for _, o := range opts {
		o(&c)
	}
	types = append([]UserType(nil), types...)
	for i := range types {
		if types[i].OnStart == nil {
			types[i].OnStart = c.onStart
		}
		if types[i].OnStop == nil {
			types[i].OnStop = c.onStop
		}
	}
	y, err := c.yaml(name)
	if err != nil {
		return fmt.Errorf("scenario %q: %w", name, err)
	}
	if c.dataName != "" {
		if err := checkCSV(c.dataName, c.data); err != nil {
			return fmt.Errorf("scenario %q: %w", name, err)
		}
	}
	return codescn.Register(codescn.Scenario{
		Name:     name,
		YAML:     y,
		DataName: c.dataName,
		Data:     c.data,
		New: func(sc *scenario.Scenario, o codescn.Options) (protocol.Executor, func(), error) {
			e := newExecutor(sc, types, o)
			return e, e.close, nil
		},
	})
}

func (c *config) yaml(name string) (string, error) {
	target := map[string]any{"base_url": c.baseURL}
	if c.timeout > 0 {
		target["timeout"] = c.timeout.String()
	}
	if len(c.headers) > 0 {
		target["headers"] = c.headers
	}
	stages := make([]map[string]any, len(c.stages))
	for i, s := range c.stages {
		stages[i] = map[string]any{"duration": s.Duration.String(), "target": s.Target}
	}
	load := map[string]any{"model": string(c.model), "stages": stages}
	if c.maxVUs > 0 {
		load["max_vus"] = c.maxVUs
	}
	doc := map[string]any{"name": name, "code": name, "target": target, "load": load}
	if len(c.thresholds) > 0 {
		doc["thresholds"] = c.thresholds
	}
	if c.dataName != "" {
		doc["data"] = map[string]any{"file": c.dataName, "mode": string(c.dataMode)}
	}
	b, err := yaml.Marshal(doc)
	if err != nil {
		return "", err
	}
	if _, err := scenario.Parse(b); err != nil {
		return "", err
	}
	return string(b), nil
}

func checkCSV(name string, content []byte) error {
	if name != filepath.Base(name) {
		return fmt.Errorf("CSV name %q must be a plain file name", name)
	}
	r := csv.NewReader(bytes.NewReader(content))
	rows, err := r.ReadAll()
	if err != nil {
		return fmt.Errorf("CSV %s: %w", name, err)
	}
	if len(rows) < 2 {
		return fmt.Errorf("CSV %s: needs a header line and at least one row", name)
	}
	return nil
}

// Version is reported by the "version" command. Set it before Main.
var Version = "dev"

// Main runs the command line of the binary (run, serve, worker, ...) with the
// registered scenarios, and exits.
func Main() {
	os.Exit(cli.Main(Version, os.Args[1:], os.Stdout, os.Stderr))
}
