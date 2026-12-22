#!/usr/bin/env bash
# Tests of ios/Core on Linux, in the official Swift image. With SERVER=http://… also the tests against a running server.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
mkdir -p "$root/ios/Core/.build"
exec docker run --rm --network host --user "$(id -u):$(id -g)" -e HOME=/tmp -e SERVER="${SERVER:-}" ${ONE_USER:+-e ONE_USER="$ONE_USER"} \
  -v "$root:/repo" -w /repo/ios/Core swift:6.2 swift test --scratch-path .build/linux "$@"
