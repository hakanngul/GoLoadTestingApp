package goload

import "math/rand/v2"

// WeightedTask is one behaviour of a Weighted scenario.
type WeightedTask struct {
	Weight int
	Run    Func
}

// Task returns a WeightedTask.
func Task(weight int, fn Func) WeightedTask { return WeightedTask{weight, fn} }

// Weighted returns a Func that runs one of the tasks per iteration, picked at
// random in proportion to its weight. It panics if a weight is negative, a
// function is nil or no weight is positive.
func Weighted(tasks ...WeightedTask) Func {
	total := 0
	for _, t := range tasks {
		if t.Weight < 0 || t.Run == nil {
			panic("goload: Weighted: a task needs a function and a weight of 0 or more")
		}
		total += t.Weight
	}
	if total == 0 {
		panic("goload: Weighted: no task has a positive weight")
	}
	tasks = append([]WeightedTask(nil), tasks...)
	return func(u *User) error {
		n := rand.IntN(total)
		for _, t := range tasks {
			if n -= t.Weight; n < 0 {
				return t.Run(u)
			}
		}
		panic("unreachable")
	}
}
