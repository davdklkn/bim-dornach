#!/usr/bin/env bash
# Build _site for GitHub Pages: ./scripts/assemble.sh <version>
# Pages lets browsers cache every file for 10 minutes. The version in each
# script and style URL makes sure a new page never runs with old files.
set -euo pipefail
version="$1"
[[ "$version" =~ ^[A-Za-z0-9.-]+$ ]] || { echo "bad version: $version" >&2; exit 1; }
cd "$(dirname "$0")/.."

rm -rf _site
mkdir _site
cp index.html favicon.svg .nojekyll README.md _worker.js _site/
cp -a css js data _site/

sed -i -E \
  -e "s#(href|src)=\"((css|js)/[a-z]+\.(css|js))\"#\1=\"\2?v=$version\"#" \
  -e "s#(id=\"version\"[^>]*>)dev<#\1$version<#" _site/index.html
sed -i -E "s#(from|import) \"(\./[a-z]+\.js)\"#\1 \"\2?v=$version\"#" _site/js/*.js
sed -i "s#data/routes.json\"#data/routes.json?v=$version\"#" _site/js/map.js
printf '{"version":"%s"}\n' "$version" > _site/version.json

# Fail the deploy rather than ship a half-stamped site.
[[ $(grep -c "?v=$version" _site/index.html) -eq 2 ]]
grep -q "id=\"version\"[^>]*>$version<" _site/index.html
! grep -nE "(from|import) \"\./[^?\"]*\"" _site/js/*.js
