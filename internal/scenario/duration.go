package scenario

import (
	"fmt"
	"math/rand/v2"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
)

// UnmarshalYAML decodes a Go duration string such as "30s", "1m30s" or
// "250ms". Bare numbers ("30", 30) are rejected because the unit would be
// ambiguous.
func (d *Duration) UnmarshalYAML(node *yaml.Node) error {
	if node.Kind != yaml.ScalarNode {
		return fmt.Errorf("line %d: duration must be a string like \"30s\"", node.Line)
	}
	if node.Tag == "!!int" || node.Tag == "!!float" {
		return fmt.Errorf("line %d: duration %q has no unit; use a value like \"%ss\" or \"%sms\"",
			node.Line, node.Value, node.Value, node.Value)
	}
	v, err := time.ParseDuration(node.Value)
	if err != nil {
		return fmt.Errorf("line %d: invalid duration %q: expected a Go duration such as \"30s\", \"1m30s\" or \"250ms\"",
			node.Line, node.Value)
	}
	d.Duration = v
	return nil
}

// MarshalYAML encodes the duration in its string form (e.g. "1m30s").
func (d Duration) MarshalYAML() (any, error) {
	return d.Duration.String(), nil
}

// Think is the pause after a step: a fixed time ("3s") or a range ("1s-5s")
// from which a random time, uniform between both bounds, is drawn every time
// the step runs (like Locust's between(1, 5)). A range keeps virtual users
// from running in step, which a fixed pause cannot.
type Think struct {
	// Duration is the fixed pause, or the lower bound of a range.
	Duration time.Duration
	// Max is the upper bound of a range. 0 or not above Duration: fixed.
	Max time.Duration
}

// Ranged reports whether the pause is drawn from a range.
func (t Think) Ranged() bool { return t.Max > t.Duration }

// Longest is the longest pause a step can take.
func (t Think) Longest() time.Duration { return max(t.Duration, t.Max) }

// Sample returns the pause for one execution of the step.
func (t Think) Sample() time.Duration {
	if !t.Ranged() {
		return t.Duration
	}
	return t.Duration + rand.N(t.Max-t.Duration+1)
}

// IsZero lets yaml omit an unset think time.
func (t Think) IsZero() bool { return t.Duration == 0 && t.Max == 0 }

// String is "3s" or "1s-5s".
func (t Think) String() string {
	if t.Ranged() {
		return t.Duration.String() + "-" + t.Max.String()
	}
	return t.Duration.String()
}

// UnmarshalYAML decodes "3s" or "1s-5s" (same rules as Duration: a unit is
// required).
func (t *Think) UnmarshalYAML(node *yaml.Node) error {
	if node.Kind != yaml.ScalarNode {
		return fmt.Errorf("line %d: think_time must be a string like \"3s\" or \"1s-5s\"", node.Line)
	}
	if node.Tag == "!!int" || node.Tag == "!!float" {
		return fmt.Errorf("line %d: think_time %q has no unit; use a value like \"%ss\" or \"1s-%ss\"",
			node.Line, node.Value, node.Value, node.Value)
	}
	if v, err := time.ParseDuration(node.Value); err == nil { // fixed (a negative one is rejected by Validate)
		*t = Think{Duration: v}
		return nil
	}
	// A range: the first '-' after the first character separates the bounds
	// (a Go duration has no '-' except a leading sign).
	if i := strings.Index(node.Value[min(1, len(node.Value)):], "-"); i >= 0 {
		i++
		lo, err1 := time.ParseDuration(strings.TrimSpace(node.Value[:i]))
		hi, err2 := time.ParseDuration(strings.TrimSpace(node.Value[i+1:]))
		if err1 == nil && err2 == nil {
			*t = Think{Duration: lo, Max: hi}
			return nil
		}
	}
	return fmt.Errorf("line %d: invalid think_time %q: expected a duration such as \"3s\" or a range such as \"1s-5s\"",
		node.Line, node.Value)
}

// MarshalYAML encodes the think time as "3s" or "1s-5s".
func (t Think) MarshalYAML() (any, error) { return t.String(), nil }
