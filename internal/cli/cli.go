// Package cli is the command line of goloadtest and of binaries built with
// package goload: run, validate, try, serve, worker, remote, mcp, prune.
//
// Exit codes: 0 pass, 1 threshold failed, 2 usage/config error, 3 run error.
package cli

import (
	"fmt"
	"io"

	"github.com/hakanngul/GoLoadTestingApp/internal/protocol"
)

// version is set by Main.
var version = "dev"

const (
	exitOK        = 0
	exitThreshold = 1
	exitUsage     = 2
	exitRun       = 3
)

// Main runs one command and returns the process exit code. v is the version
// to report.
func Main(v string, args []string, stdout, stderr io.Writer) int {
	version = v
	protocol.SetVersion(version) // default User-Agent: GoLoad/<version>
	return dispatch(args, stdout, stderr)
}

func dispatch(args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		usage(stderr)
		return exitUsage
	}
	switch args[0] {
	case "run":
		return cmdRun(args[1:], stdout, stderr)
	case "serve":
		return cmdServe(args[1:], stdout, stderr)
	case "worker":
		return cmdWorker(args[1:], stdout, stderr)
	case "prune":
		return cmdPrune(args[1:], stdout, stderr)
	case "remote":
		return cmdRemote(args[1:], stdout, stderr)
	case "mcp":
		// stdout carries the MCP protocol: nothing else may write to it.
		return cmdMCP(args[1:], stderr)
	case "validate":
		return cmdValidate(args[1:], stdout, stderr)
	case "try":
		return cmdTry(args[1:], stdout, stderr)
	case "version", "-version", "--version":
		fmt.Fprintln(stdout, version)
		return exitOK
	case "help", "-h", "--help":
		usage(stdout)
		return exitOK
	default:
		fmt.Fprintf(stderr, "unknown command %q\n\n", args[0])
		usage(stderr)
		return exitUsage
	}
}

func usage(w io.Writer) {
	fmt.Fprint(w, `Usage:
  goloadtest run [flags] scenario.yaml   run a load test
  goloadtest validate scenario.yaml      check a scenario file
  goloadtest try [-v] scenario.yaml      send ONE iteration and explain failures
  goloadtest serve [flags]               start the master (API + UI)
  goloadtest worker -master host:9090    run a load-generating worker
  goloadtest prune -older-than 30d       delete old finished runs (-dry-run to list)
  goloadtest remote run --server URL ... run a test/suite on a server, gate CI on the result
  goloadtest mcp --server URL ...        MCP server on stdio for AI agents (Claude Code, Cursor, Kiro)
  goloadtest version                     print version

Run 'goloadtest run -h' for run flags, 'goloadtest remote run -h' for remote flags,
'goloadtest mcp -h' for MCP flags (env GOLOAD_SERVER, GOLOAD_TOKEN).
`)
}
