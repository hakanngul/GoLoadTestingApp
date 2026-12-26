// Command demotarget is a tiny local API to try the examples against.
package main

import (
	"fmt"
	"log"
	"math/rand/v2"
	"net"
	"net/http"
	"time"

	"github.com/coder/websocket"
	"google.golang.org/grpc"
	"google.golang.org/grpc/health"
	healthpb "google.golang.org/grpc/health/grpc_health_v1"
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
	http.HandleFunc("POST /login", func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprint(w, `{"token":"demo-token"}`)
	})
	http.HandleFunc("POST /logout", func(http.ResponseWriter, *http.Request) {})
	http.HandleFunc("/chat", func(w http.ResponseWriter, r *http.Request) {
		c, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer c.CloseNow()
		for {
			typ, msg, err := c.Read(r.Context())
			if err != nil || c.Write(r.Context(), typ, append([]byte("echo "), msg...)) != nil {
				return
			}
		}
	})
	// gRPC, for examples/go/grpc: the standard health service.
	lis, err := net.Listen("tcp", "127.0.0.1:9001")
	if err != nil {
		log.Fatal(err)
	}
	g := grpc.NewServer()
	healthpb.RegisterHealthServer(g, health.NewServer())
	go func() { log.Fatal(g.Serve(lis)) }()

	log.Println("demo target on http://localhost:9000, gRPC on localhost:9001")
	log.Fatal(http.ListenAndServe("127.0.0.1:9000", nil))
}
