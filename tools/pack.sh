#!/bin/sh
# Zip only what the extension runs (manifest, icons, src) and its LICENSE from the committed tree: never test
# fixtures, your private exports, or uncommitted files. Usage: tools/pack.sh  -> shiori-<version>.zip
set -eu
cd "$(dirname "$0")/.."
v=$(git show HEAD:manifest.json | sed -n 's/.*"version": *"\([^"]*\)".*/\1/p')
git archive --format=zip -o "shiori-$v.zip" HEAD manifest.json LICENSE icons src
echo "shiori-$v.zip"
