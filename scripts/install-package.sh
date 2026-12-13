#!/usr/bin/env bash
set -euo pipefail
root="$PWD"
version=$(node -p "require('./package.json').version")
dir="$root/output/releases/v$version"
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
cd "$dir"
shasum -a 256 -c SHA256SUMS
tar -xzf "paseo-hook-actions-$version.tgz" -C "$temp"
cd "$temp/package"
"$root/node_modules/.bin/tsx" "$root/tests/install-smoke.ts"
