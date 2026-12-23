// Command checkout is a load test written with package goload.
//
//	go run ./examples/go/demotarget          # in another terminal
//	go run ./examples/go/checkout run checkout
package main

import (
	"errors"
	"net/http"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/goload"
)

func checkout(u *goload.User) error {
	res := u.Get("/products")
	if !res.OK() {
		return nil // already recorded
	}
	var list struct {
		Items []struct{ ID int }
	}
	if err := res.JSON(&list); err != nil {
		return err
	}
	if len(list.Items) == 0 {
		return errors.New("no products")
	}
	u.ThinkBetween(200*time.Millisecond, time.Second)
	u.Post("/orders", map[string]int{"product_id": list.Items[0].ID}, goload.Expect(http.StatusCreated))
	return nil
}

func main() {
	goload.Scenario("checkout", checkout,
		goload.BaseURL("http://localhost:9000"),
		goload.Users(goload.Stage(5*time.Second, 10), goload.Stage(15*time.Second, 10)),
		goload.Threshold("latency.p95", "lt", 200),
		goload.Threshold("error_rate", "lt", 0.01),
	)
	goload.Main()
}
