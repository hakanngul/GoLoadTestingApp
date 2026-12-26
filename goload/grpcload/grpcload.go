// Package grpcload measures gRPC calls of goload scenarios.
//
//	conn, err := grpc.NewClient(addr, creds, grpc.WithUnaryInterceptor(grpcload.Unary()))
//	client := pb.NewShopClient(conn) // share it between the virtual users
//
//	goload.Scenario("shop", func(u *goload.User) error {
//		_, err := client.ListProducts(u.Context(), &pb.ListRequest{})
//		return err
//	}, ...)
package grpcload

import (
	"context"

	"google.golang.org/grpc"

	"github.com/hakanngul/GoLoadTestingApp/goload"
)

// Unary returns a client interceptor that records every unary call made with
// a context of a virtual user (User.Context) as the step
// "gRPC /package.Service/Method", bounded by the scenario's Timeout. Calls
// with another context pass through. Any status other than OK is a failure.
//
// Streams are not recorded; wrap them in User.Measure.
func Unary() grpc.UnaryClientInterceptor {
	return func(ctx context.Context, method string, req, reply any, cc *grpc.ClientConn,
		invoker grpc.UnaryInvoker, opts ...grpc.CallOption) error {
		u := goload.UserFrom(ctx)
		if u == nil {
			return invoker(ctx, method, req, reply, cc, opts...)
		}
		return u.Measure("gRPC "+method, func(limit context.Context) error {
			// ctx may carry metadata and an earlier deadline of the caller.
			if d, ok := limit.Deadline(); ok {
				var cancel context.CancelFunc
				ctx, cancel = context.WithDeadline(ctx, d)
				defer cancel()
			}
			return invoker(ctx, method, req, reply, cc, opts...)
		})
	}
}
