// Command usertypes mixes two kinds of virtual users: visitors, and buyers
// who log in.
//
//	go run ./examples/go/demotarget            # in another terminal
//	go run ./examples/go/usertypes run store
package main

import (
	"time"

	"github.com/hakanngul/GoLoadTestingApp/goload"
)

func login(u *goload.User) error {
	u.Post("/login", map[string]string{"user": "ann"})
	return nil
}

func visit(u *goload.User) error {
	u.Get("/products")
	u.Think(500 * time.Millisecond)
	return nil
}

func buy(u *goload.User) error {
	u.Post("/orders", map[string]int{"product_id": 1}, goload.Expect(201))
	u.Think(500 * time.Millisecond)
	return nil
}

func main() {
	goload.Mix("store", []goload.UserType{
		{Name: "visitor", Weight: 7, Run: visit},
		{Name: "buyer", Weight: 3, Run: buy, OnStart: login},
	},
		goload.BaseURL("http://localhost:9000"),
		goload.Users(goload.Stage(5*time.Second, 20), goload.Stage(10*time.Second, 20)),
		goload.Threshold("error_rate", "lt", 0.01),
	)
	goload.Main()
}
