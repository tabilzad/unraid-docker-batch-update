#!/bin/bash
# Build the Slackware package into archive/ and stamp version + MD5 into the .plg.
# Usage: ./build.sh [version]   (default: today's date, YYYY.MM.DD)
set -euo pipefail
cd "$(dirname "$0")"

NAME=docker.batch.update
VERSION=${1:-$(date +%Y.%m.%d)}
PKG="$NAME-$VERSION-noarch-1.txz"
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT

cp -a src/. "$STAGE/"
find "$STAGE" -type d -exec chmod 755 {} +
find "$STAGE" -type f -exec chmod 644 {} +

# The webGUI reads .page headers line by line: a CR at the end of a line hides
# the tab (release 2026.11.02 shipped like that from a Windows checkout).
# .gitattributes pins the checkout to LF; this is the belt to those braces.
# Text files are picked by extension: stripping CRs corrupts a binary, and
# busybox grep ignores -I, so it cannot tell them apart. A file of a type in
# neither list stops the build until it is added to one.
TEXT=( -name '*.page' -o -name '*.php' -o -name '*.js' -o -name '*.css' -o -name '*.md'
       -o -name '*.json' -o -name '*.html' -o -name '*.svg' -o -name '*.txt' -o -name '*.sh' -o -name '*.xml' )
BINARY=( -name '*.png' -o -name '*.jpg' -o -name '*.gif' -o -name '*.ico' -o -name '*.woff' -o -name '*.woff2' )
UNKNOWN=$(find "$STAGE" -type f ! \( "${TEXT[@]}" \) ! \( "${BINARY[@]}" \))
if [ -n "$UNKNOWN" ]; then
  echo "error: text or binary? Add the extension to TEXT or BINARY in build.sh:" >&2
  echo "${UNKNOWN//$STAGE\//  src/}" >&2
  exit 1
fi
find "$STAGE" -type f \( "${TEXT[@]}" \) -exec sed -i 's/\r$//' {} +
if [ -n "$(find "$STAGE" -type f \( "${TEXT[@]}" \) -exec grep -l $'\r' {} + || true)" ]; then
  echo "error: CR line endings survived normalisation" >&2
  exit 1
fi

mkdir -p archive
rm -f "archive/$PKG"
if command -v makepkg >/dev/null; then
  (cd "$STAGE" && makepkg -l y -c y "$OLDPWD/archive/$PKG" >/dev/null)
else
  # Fallback for building off-box: a plain tar.xz is what installpkg expects.
  tar --owner=0 --group=0 -C "$STAGE" -cJf "archive/$PKG" .
fi

MD5=$(md5sum "archive/$PKG" | cut -d' ' -f1)
sed -i -E \
  -e "s|(<!ENTITY version +\")[^\"]*|\1$VERSION|" \
  -e "s|(<!ENTITY md5 +\")[^\"]*|\1$MD5|" \
  "plugin/$NAME.plg"

echo "Built archive/$PKG"
echo "MD5 $MD5"
