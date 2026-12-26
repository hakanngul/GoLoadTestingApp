#!/usr/bin/env bash
# Builds the goloadtest binaries of a release: scripts/release.sh VERSION DIR
# The committed web/dist is embedded, so Node is not needed.
set -euo pipefail
version=$1
mkdir -p "$2"
out=$(cd "$2" && pwd)
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
for platform in linux/amd64 linux/arm64 darwin/amd64 darwin/arm64 windows/amd64; do
  os=${platform%/*} arch=${platform#*/} bin=goloadtest
  if [ "$os" = windows ]; then bin=goloadtest.exe; fi
  CGO_ENABLED=0 GOOS=$os GOARCH=$arch go build -trimpath \
    -ldflags "-s -w -X main.version=$version" -o "$tmp/$bin" ./cmd/goloadtest
  tar -C "$tmp" -czf "$out/goloadtest_${version}_${os}_${arch}.tar.gz" "$bin"
  rm "$tmp/$bin"
done
cd "$out"
sha256sum goloadtest_*.tar.gz > checksums.txt
