// Command shop shows a login per virtual user, weighted tasks and WebSocket.
//
//	go run ./examples/go/demotarget      # in another terminal
//	go run ./examples/go/shop run shop
package main

import (
	"time"

	"github.com/hakanngul/GoLoadTestingApp/goload"
)

func login(u *goload.User) error {
	res := u.Post("/login", map[string]string{"user": "demo"})
	if !res.OK() {
		return nil
	}
	var body struct{ Token string }
	if err := res.JSON(&body); err != nil {
		return err
	}
	u.SetHeader("Authorization", "Bearer "+body.Token)
	return nil
}

func browse(u *goload.User) error {
	u.Get("/products")
	u.ThinkBetween(200*time.Millisecond, time.Second)
	return nil
}

func buy(u *goload.User) error {
	u.Post("/orders", map[string]int{"product_id": 1}, goload.Expect(201))
	u.ThinkBetween(200*time.Millisecond, time.Second)
	return nil
}

func chat(u *goload.User) error {
	ws, err := u.WebSocket("/chat")
	if err != nil {
		return nil // already recorded
	}
	defer ws.Close()
	if ws.Send("hello") != nil {
		return nil
	}
	ws.Expect("echo")
	u.ThinkBetween(200*time.Millisecond, time.Second)
	return nil
}

func main() {
	goload.Scenario("shop", goload.Weighted(
		goload.Task(6, browse),
		goload.Task(3, buy),
		goload.Task(1, chat),
	),
		goload.BaseURL("http://localhost:9000"),
		goload.OnStart(login),
		goload.Users(goload.Stage(5*time.Second, 20), goload.Stage(15*time.Second, 20)),
		goload.Threshold("latency.p95", "lt", 200),
		goload.Threshold("error_rate", "lt", 0.01),
	)
	goload.Main()
}
