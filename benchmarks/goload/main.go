// Command goload holds the GoLoad side of the benchmark.
package main

import (
	"time"

	"github.com/hakanngul/GoLoadTestingApp/goload"
)

func main() {
	get := func(path string) goload.Func {
		return func(u *goload.User) error { u.Get(path); return nil }
	}
	load := func(users int) goload.Option {
		return goload.Users(goload.Stage(time.Millisecond, users), goload.Stage(10*time.Second, users))
	}
	base := goload.BaseURL("http://127.0.0.1:9100")
	goload.Scenario("fast", get("/fast"), base, load(50))
	goload.Scenario("delay", get("/delay"), base, load(10))
	goload.Main()
}
