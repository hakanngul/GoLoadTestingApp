package goload_test

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	"github.com/hakanngul/GoLoadTestingApp/goload"
)

func Example() {
	goload.Scenario("browse", func(u *goload.User) error {
		u.Get("/products")
		u.ThinkBetween(200*time.Millisecond, time.Second)
		return nil
	},
		goload.BaseURL("http://localhost:9000"),
		goload.Users(goload.Stage(10*time.Second, 50), goload.Stage(time.Minute, 50)),
		goload.Threshold("latency.p95", "lt", 300),
	)
	goload.Main()
}

func ExampleMix() {
	login := func(u *goload.User) error {
		u.Post("/login", map[string]string{"user": "ann"})
		return nil
	}
	visit := func(u *goload.User) error { u.Get("/products"); return nil }
	buy := func(u *goload.User) error {
		u.Post("/orders", map[string]int{"product_id": 1}, goload.Expect(201))
		return nil
	}
	goload.Mix("store", []goload.UserType{
		{Name: "visitor", Weight: 7, Run: visit},
		{Name: "buyer", Weight: 3, Run: buy, OnStart: login},
	}, goload.BaseURL("http://localhost:9000"))
	goload.Main()
}

func ExampleUser_Measure() {
	var db *sql.DB // opened in main, shared by all users
	goload.Scenario("orders-query", func(u *goload.User) error {
		return u.Measure("count orders", func(ctx context.Context) error {
			var n int
			return db.QueryRowContext(ctx, "SELECT count(*) FROM orders").Scan(&n)
		})
	}, goload.BaseURL("http://localhost"))
	goload.Main()
}

func ExampleCheck() {
	goload.Scenario("products", func(u *goload.User) error {
		u.Get("/products", goload.Check(func(r *goload.Response) error {
			var body struct{ Items []any }
			if err := r.JSON(&body); err != nil {
				return err
			}
			if len(body.Items) == 0 {
				return fmt.Errorf("no products")
			}
			return nil
		}))
		return nil
	}, goload.BaseURL("http://localhost:9000"))
	goload.Main()
}

func ExampleOnStart() {
	goload.Scenario("profile", func(u *goload.User) error {
		u.Get("/me")
		return nil
	},
		goload.BaseURL("http://localhost:9000"),
		goload.OnStart(func(u *goload.User) error {
			var body struct{ Token string }
			if err := u.Post("/login", map[string]string{"user": "ann"}).JSON(&body); err != nil {
				return err
			}
			u.SetHeader("Authorization", "Bearer "+body.Token)
			return nil
		}),
	)
	goload.Main()
}
