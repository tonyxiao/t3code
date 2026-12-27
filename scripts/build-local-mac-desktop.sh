#!/usr/bin/env bash
set -euo pipefail

if [[ "${1:-}" == "--help" && $# == 1 ]]; then
  echo "Usage: vp run dist:desktop:mac:local"
  echo "Builds a macOS app bundle in release/fork-local/."
  exit 0
fi
if [[ $# != 0 || $(uname -s) != Darwin ]]; then
  echo "Run vp run dist:desktop:mac:local with no arguments on a Mac." >&2
  exit 1
fi

cd "$(dirname "${BASH_SOURCE[0]}")/.."
base_version=$(node -p "require('./apps/server/package.json').version.split('-')[0]")
version="$base_version-txcode.$(date -u +%Y%m%d).$(date +%s)"

# The txcode prerelease selects the V2 app identity and disables the upstream release feed.
export T3CODE_DESKTOP_SIGNED=false T3CODE_DESKTOP_SKIP_BUILD=false
exec node scripts/build-desktop-artifact.ts \
  --platform mac --target dir --build-version "$version" \
  --output-dir "release/fork-local/$version"
