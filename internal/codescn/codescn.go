// Package codescn is the registry of scenarios written in Go (package goload).
//
// A code scenario is still described by YAML (load profile, target,
// thresholds) with `code: <name>` instead of steps, so the server, the UI and
// the workers treat it like any other test. The Go function itself cannot
// travel: the process that runs it must have it registered.
package codescn

import (
	"context"
	"fmt"
	"sort"
	"sync"

	"github.com/hakanngul/GoLoadTestingApp/internal/protocol"
	"github.com/hakanngul/GoLoadTestingApp/internal/protocol/httpx"
	"github.com/hakanngul/GoLoadTestingApp/internal/scenario"
)

// Options configures the executor of one run.
type Options struct {
	HTTP httpx.Options
	// WorkerIndex (0-based) and WorkerCount say which share of a distributed
	// run this process generates; a count of 0 means all of it.
	WorkerIndex, WorkerCount int
}

// Factory builds the executor of one run and a function releasing it.
type Factory func(sc *scenario.Scenario, opts Options) (protocol.Executor, func(), error)

// Scenario is one registered code scenario.
type Scenario struct {
	Name string
	YAML string // default test definition
	New  Factory
	// DataName and Data are the embedded CSV file, if any.
	DataName string
	Data     []byte
}

var (
	mu       sync.RWMutex
	registry = map[string]Scenario{}
)

// Register adds s. A duplicate name is an error.
func Register(s Scenario) error {
	mu.Lock()
	defer mu.Unlock()
	if _, ok := registry[s.Name]; ok {
		return fmt.Errorf("scenario %q is registered twice", s.Name)
	}
	registry[s.Name] = s
	return nil
}

// Lookup returns the scenario registered as name.
func Lookup(name string) (Scenario, bool) {
	mu.RLock()
	defer mu.RUnlock()
	s, ok := registry[name]
	return s, ok
}

// All returns the registered scenarios, ordered by name.
func All() []Scenario {
	mu.RLock()
	defer mu.RUnlock()
	out := make([]Scenario, 0, len(registry))
	for _, s := range registry {
		out = append(out, s)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

type noThinkKey struct{}

// WithoutThink marks ctx so that think times are skipped (test requests).
func WithoutThink(ctx context.Context) context.Context {
	return context.WithValue(ctx, noThinkKey{}, true)
}

// NoThink reports whether ctx was marked by WithoutThink.
func NoThink(ctx context.Context) bool { return ctx.Value(noThinkKey{}) != nil }

// Typed is implemented by executors whose virtual users have types.
type Typed interface{ UserTypes() []string }

type userTypeKey struct{}

// WithUserType makes iterations run as the i-th of Typed.UserTypes (test
// requests, which try each type once).
func WithUserType(ctx context.Context, i int) context.Context {
	return context.WithValue(ctx, userTypeKey{}, i)
}

// UserType returns the index set by WithUserType.
func UserType(ctx context.Context) (int, bool) {
	i, ok := ctx.Value(userTypeKey{}).(int)
	return i, ok
}
