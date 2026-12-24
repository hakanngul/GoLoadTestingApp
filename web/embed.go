// Package web embeds the built UI (web/dist) into the Go binary.
//
// web/dist is committed so that other modules can import package goload.
// After changing the UI, rebuild it (`make ui`) and commit the result; CI
// checks that it is current.
package web

import "embed"

// Dist holds the Vite build output under the "dist/" prefix.
//
//go:embed all:dist
var Dist embed.FS
