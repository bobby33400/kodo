#!/bin/bash
# Build kodo, pack it and (re)install it through the local Homebrew tap.
# Usage: packaging/release-local.sh
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=$(node -p "require('./package.json').version")
OUT="$(cd .. && pwd)/release"
mkdir -p "$OUT"
npm pack --pack-destination "$OUT" >/dev/null
TGZ="$OUT/kodo-$VERSION.tgz"
SHA=$(shasum -a 256 "$TGZ" | cut -d' ' -f1)
TAP="$(brew --repository)/Library/Taps/bobby33400/homebrew-kodo"
[ -d "$TAP" ] || brew tap-new --no-git bobby33400/kodo >/dev/null
sed -e "s#__URL__#file://$TGZ#" -e "s#__SHA256__#$SHA#" -e "s#version \".*\"#version \"$VERSION\"#" \
  packaging/homebrew/kodo.rb > "$TAP/Formula/kodo.rb"
if brew list --versions kodo >/dev/null 2>&1; then
  HOMEBREW_NO_AUTO_UPDATE=1 brew reinstall bobby33400/kodo/kodo
else
  HOMEBREW_NO_AUTO_UPDATE=1 brew install bobby33400/kodo/kodo
fi
echo "✓ kodo $VERSION über Homebrew installiert ($TGZ)"
