// Command demotarget is a tiny local API to try the examples against.
package main

import (
	"fmt"
	"log"
	"math/rand/v2"
	"net/http"
	"time"
)

func main() {
	http.HandleFunc("GET /products", func(w http.ResponseWriter, _ *http.Request) {
		time.Sleep(rand.N(20 * time.Millisecond))
		fmt.Fprint(w, `{"items":[{"id":1},{"id":2},{"id":3}]}`)
	})
	http.HandleFunc("POST /orders", func(w http.ResponseWriter, _ *http.Request) {
		time.Sleep(rand.N(60 * time.Millisecond))
		w.WriteHeader(http.StatusCreated)
		fmt.Fprint(w, `{"status":"created"}`)
	})
	log.Println("demo target on http://localhost:9000")
	log.Fatal(http.ListenAndServe("127.0.0.1:9000", nil))
}
