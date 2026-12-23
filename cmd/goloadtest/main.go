// Command goloadtest runs YAML-defined load tests. To write scenarios in Go,
// build your own binary with package goload instead.
//
// See package internal/cli for the commands and exit codes.
package main

import (
	"os"

	"github.com/hakanngul/GoLoadTestingApp/internal/cli"
)

// version is overridden at build time via -ldflags "-X main.version=...".
var version = "dev"

func main() {
	os.Exit(cli.Main(version, os.Args[1:], os.Stdout, os.Stderr))
}
