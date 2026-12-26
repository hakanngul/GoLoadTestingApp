package grpcload_test

import (
	"context"
	"net"
	"strings"
	"testing"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/health"
	healthpb "google.golang.org/grpc/health/grpc_health_v1"

	"github.com/hakanngul/GoLoadTestingApp/goload"
	"github.com/hakanngul/GoLoadTestingApp/goload/grpcload"
	"github.com/hakanngul/GoLoadTestingApp/internal/codescn"
	"github.com/hakanngul/GoLoadTestingApp/internal/protocol"
	"github.com/hakanngul/GoLoadTestingApp/internal/scenario"
)

func TestUnaryCallsAreRecorded(t *testing.T) {
	lis, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := grpc.NewServer()
	healthpb.RegisterHealthServer(srv, health.NewServer())
	go srv.Serve(lis)
	defer srv.Stop()
	conn, err := grpc.NewClient(lis.Addr().String(), grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithUnaryInterceptor(grpcload.Unary()))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	client := healthpb.NewHealthClient(conn)

	goload.Scenario("t-grpc", func(u *goload.User) error {
		if _, err := client.Check(u.Context(), &healthpb.HealthCheckRequest{}); err != nil {
			return err
		}
		if _, err := client.Check(context.Background(), &healthpb.HealthCheckRequest{}); err != nil {
			t.Errorf("call outside a user: %v", err)
		}
		_, err := client.Check(u.Context(), &healthpb.HealthCheckRequest{Service: "missing"})
		return err
	}, goload.BaseURL("http://localhost"))
	reg, _ := codescn.Lookup("t-grpc")
	sc, err := scenario.Parse([]byte(reg.YAML))
	if err != nil {
		t.Fatal(err)
	}
	ex, done, err := reg.New(sc, codescn.Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer done()
	var got []protocol.Result
	ex.Iterate(context.Background(), nil, time.Now(), func(r protocol.Result) { got = append(got, r) })
	if len(got) != 2 || got[0].Step != "gRPC /grpc.health.v1.Health/Check" || got[0].Err != nil ||
		got[1].Err == nil || !strings.Contains(got[1].Err.Error(), "NotFound") {
		t.Errorf("got %+v", got)
	}
}
