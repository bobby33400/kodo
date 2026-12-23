#!/bin/bash
# Everything on Linux, in Docker: all tests, then the finished package the way a
# colleague installs it, with a real admin policy in /etc/kodo.
# Usage: test/linux.sh [versions of Node]     without: 20 22 24
# Needs Docker. The first run downloads the official Node images (about 80 MB each).
cd "$(dirname "$0")/.."
[ $# -gt 0 ] || set -- 20 22 24
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
npm pack --silent --pack-destination "$work" >/dev/null || exit 1

for version in "$@"; do
  # the project is mounted read-only and copied inside, so nothing here changes
  (docker run --rm -v "$PWD:/repo:ro" -v "$work:/package:ro" "node:$version-slim" bash /repo/test/linux-inside.sh > "$work/$version.txt" 2>&1
    echo $? > "$work/$version.code") &
done
wait

failed=0
for version in "$@"; do
  if [ "$(cat "$work/$version.code")" = 0 ]; then
    echo "✓ $(grep -m1 ^Node "$work/$version.txt"): $(tail -1 "$work/$version.txt")"
  else
    failed=1
    echo "✗ Node $version"
    sed 's/^/    /' "$work/$version.txt"
  fi
done
exit $failed
