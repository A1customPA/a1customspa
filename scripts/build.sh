#!/bin/sh
# Copies ONLY the public site into dist/ so private files (.env, package.json,
# node_modules, netlify/, scripts/) can never be published.
set -e
cd "$(dirname "$0")/.."
rm -rf dist && mkdir -p dist
cp *.html robots.txt sitemap.xml dist/
cp -R css js assets blog locations dist/
echo "built dist/ ($(find dist -type f | wc -l | tr -d ' ') files)"
