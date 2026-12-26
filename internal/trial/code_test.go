package trial

import (
	"context"
	"testing"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/internal/codescn"
	"github.com/hakanngul/GoLoadTestingApp/internal/model"
	"github.com/hakanngul/GoLoadTestingApp/internal/protocol"
	"github.com/hakanngul/GoLoadTestingApp/internal/scenario"
)

type typed struct{}

func (typed) UserTypes() []string { return []string{"a", "b"} }

func (typed) Iterate(ctx context.Context, _ map[string]string, _ time.Time, sink func(protocol.Result)) {
	i, _ := codescn.UserType(ctx)
	sink(protocol.Result{Step: []string{"x", "y"}[i]})
}

func TestCodeTrialTriesEveryUserType(t *testing.T) {
	err := codescn.Register(codescn.Scenario{Name: "trial-types",
		New: func(*scenario.Scenario, codescn.Options) (protocol.Executor, func(), error) {
			return typed{}, func() {}, nil
		}})
	if err != nil {
		t.Fatal(err)
	}
	res := runCode(context.Background(), &scenario.Scenario{Code: "trial-types"}, Options{Timeout: time.Second},
		model.TryResult{}, time.Now(), nil)
	if !res.OK || len(res.Steps) != 2 || res.Steps[0].Name != "a: x" || res.Steps[1].Name != "b: y" {
		t.Errorf("%+v", res)
	}
}
