package goload

import (
	"container/heap"
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"

	"github.com/hakanngul/GoLoadTestingApp/internal/codescn"
	"github.com/hakanngul/GoLoadTestingApp/internal/protocol"
)

// UserType is one kind of virtual user of a Mix.
type UserType struct {
	Name   string
	Weight int  // share of the users, relative to the other types
	Run    Func // one iteration
	// OnStart and OnStop replace the options of the same name for this type.
	OnStart Func
	OnStop  Func
}

// Mix registers a scenario whose virtual users are of different types, e.g.
// 7 visitors for every 3 buyers. Unlike Weighted, which picks a behaviour per
// iteration, a user keeps its type for life, so only buyers log in. In the
// open model (Rate) every iteration is a new user, and the weights share out
// the iterations.
//
// The ratio is exact, also when the load is split over workers, up to
// rounding: with weights 7 and 3, 10 users are 7 and 3, and 1 user is the
// first. It panics on an invalid definition, like Scenario.
func Mix(name string, types []UserType, opts ...Option) {
	if err := register(name, types, opts); err != nil {
		panic("goload: " + err.Error())
	}
}

// maxWeight bounds the sum of the weights (the sequence is kept in memory).
const maxWeight = 10_000

func checkTypes(types []UserType) error {
	if len(types) == 0 {
		return errors.New("at least one user type is required")
	}
	total, seen := 0, map[string]bool{}
	for _, t := range types {
		switch {
		case strings.TrimSpace(t.Name) == "" || seen[t.Name]:
			return fmt.Errorf("user type %q: a unique name is required", t.Name)
		case t.Run == nil:
			return fmt.Errorf("user type %q: Run is required", t.Name)
		case t.Weight < 1 || t.Weight > maxWeight:
			return fmt.Errorf("user type %q: the weight must be from 1 to %d", t.Name, maxWeight)
		}
		seen[t.Name] = true
		total += t.Weight
	}
	if total > maxWeight {
		return fmt.Errorf("the weights add up to %d, more than %d", total, maxWeight)
	}
	return nil
}

// sequence orders the types so that every prefix is as close to the weights
// as whole users allow (highest averages, ties to the earlier type). It
// repeats after one element per unit of weight.
func sequence(types []UserType) []int {
	total := 0
	for _, t := range types {
		total += t.Weight
	}
	seq, n := make([]int, total), make([]int, len(types))
	for i := range seq {
		best := 0
		for j := range types {
			if types[j].Weight*(n[best]+1) > types[best].Weight*(n[j]+1) {
				best = j
			}
		}
		n[best]++
		seq[i] = best
	}
	return seq
}

// assigner gives every new user its type.
type assigner struct {
	seq          []int
	index, count int // this worker, of how many
	mu           sync.Mutex
	free         intHeap // slots below next that ended users left
	next         int
	arrivals     int
}

func newAssigner(types []UserType, o codescn.Options) *assigner {
	a := &assigner{seq: sequence(types), index: o.WorkerIndex, count: max(1, o.WorkerCount)}
	a.arrivals = a.index // workers with few arrivals should not all begin alike
	return a
}

// user picks the type of a user of the closed model and releases it when the
// session ends. Users fill numbered slots; slot s of this worker is user
// s*count+index of the whole run (see cluster.ShareLoad), so the workers
// together follow the sequence exactly. Reusing the lowest free slot keeps
// the ratio when users stop and others start.
func (a *assigner) user(s *protocol.Session) int {
	a.mu.Lock()
	defer a.mu.Unlock()
	slot := a.next
	if len(a.free) > 0 {
		slot = heap.Pop(&a.free).(int)
	} else {
		a.next++
	}
	s.OnClose(func() {
		a.mu.Lock()
		defer a.mu.Unlock()
		heap.Push(&a.free, slot)
	})
	return a.seq[(slot*a.count+a.index)%len(a.seq)]
}

// arrival picks the type of the next iteration of the open model.
func (a *assigner) arrival() int {
	a.mu.Lock()
	defer a.mu.Unlock()
	i := a.arrivals
	a.arrivals = (i + 1) % len(a.seq)
	return a.seq[i%len(a.seq)]
}

type intHeap []int

func (h intHeap) Len() int           { return len(h) }
func (h intHeap) Less(i, j int) bool { return h[i] < h[j] }
func (h intHeap) Swap(i, j int)      { h[i], h[j] = h[j], h[i] }
func (h *intHeap) Push(x any)        { *h = append(*h, x.(int)) }
func (h *intHeap) Pop() any {
	old := *h
	x := old[len(old)-1]
	*h = old[:len(old)-1]
	return x
}

// Type returns the name of the user's type in a Mix, else the scenario's name.
func (u *User) Type() string { return u.typ.Name }

// UserTypes implements codescn.Typed.
func (e *codeExecutor) UserTypes() []string {
	names := make([]string, len(e.types))
	for i, t := range e.types {
		names[i] = t.Name
	}
	return names
}

const typeKey = "goload.type"

// typeOf returns the type of the user that session belongs to, choosing it on
// the first iteration. fresh means the open model.
func (e *codeExecutor) typeOf(ctx context.Context, session *protocol.Session, fresh bool) *UserType {
	if len(e.types) == 1 {
		return &e.types[0]
	}
	if i, ok := codescn.UserType(ctx); ok {
		return &e.types[i]
	}
	if fresh {
		return &e.types[e.assign.arrival()]
	}
	if i, ok := session.Values[typeKey].(int); ok {
		return &e.types[i]
	}
	i := e.assign.user(session)
	if session.Values == nil {
		session.Values = map[string]any{}
	}
	session.Values[typeKey] = i
	return &e.types[i]
}
