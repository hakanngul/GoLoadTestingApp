// Command grpc measures gRPC calls, and a custom step with User.Measure.
//
//	go run ./examples/go/demotarget      # in another terminal
//	go run ./examples/go/grpc run grpc
package main

import (
	"context"
	"log"
	"net"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
	healthpb "google.golang.org/grpc/health/grpc_health_v1"

	"github.com/hakanngul/GoLoadTestingApp/goload"
	"github.com/hakanngul/GoLoadTestingApp/goload/grpcload"
)

const addr = "localhost:9001"

func main() {
	conn, err := grpc.NewClient(addr,
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithUnaryInterceptor(grpcload.Unary()))
	if err != nil {
		log.Fatal(err)
	}
	client := healthpb.NewHealthClient(conn) // shared by all virtual users

	goload.Scenario("grpc", func(u *goload.User) error {
		if _, err := client.Check(u.Context(), &healthpb.HealthCheckRequest{}); err != nil {
			return err
		}
		u.Think(100 * time.Millisecond)
		return u.Measure("tcp connect", func(ctx context.Context) error {
			c, err := new(net.Dialer).DialContext(ctx, "tcp", addr)
			if err != nil {
				return err
			}
			return c.Close()
		})
	},
		goload.BaseURL("http://"+addr),
		goload.Users(goload.Stage(5*time.Second, 20), goload.Stage(10*time.Second, 20)),
		goload.Threshold("error_rate", "lt", 0.01),
	)
	goload.Main()
}
