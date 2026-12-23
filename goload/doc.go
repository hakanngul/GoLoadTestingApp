// Package goload is a load testing framework: write virtual user behaviour in
// Go, then run it headless, or with a web UI, on one machine or many.
//
//	func main() {
//		goload.Scenario("browse", func(u *goload.User) error {
//			u.Get("/products")
//			u.Think(time.Second)
//			return nil
//		}, goload.BaseURL("http://localhost:9000"))
//		goload.Main()
//	}
//
// The binary then accepts the goloadtest commands:
//
// OnStart logs a user in once, Weighted mixes behaviours and User.WebSocket
// speaks WebSocket.
//
//	go run . run browse    # headless, exit code for CI
//	go run . serve         # web UI and API
//	go run . worker        # load generator for a master (same binary)
package goload
