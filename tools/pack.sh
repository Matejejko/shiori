#!/bin/sh
# Zip only what the extension runs (manifest, icons, src) from the committed tree: never test
# fixtures, your private exports, or uncommitted files. Usage: tools/pack.sh  -> shiori-<version>.zip
set -eu
cd "$(dirname "$0")/.."
v=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' manifest.json)
git archive --format=zip -o "shiori-$v.zip" HEAD manifest.json icons src
echo "shiori-$v.zip"
