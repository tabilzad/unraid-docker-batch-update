#!/bin/bash
# Publishes the plugin version in the .plg as a GitHub release: a tag at the
# commit where it went live, the version's <CHANGES> entry as the notes, and
# its package attached. Unraid installs from the .plg and archive/, never from
# here; the release is the record of what shipped. Does nothing when the
# release exists already.
#
# CI runs it after a push to main passes validation. By hand, for a commit on
# main where a version went live (needs gh, logged in):
#   .github/publish-release.sh <commit>
#   DRY_RUN=1 .github/publish-release.sh <commit>   # print, publish nothing
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

commit=$(git rev-parse --verify "${1:-HEAD}^{commit}")
plg=$(git cat-file blob "$commit:plugin/docker.batch.update.plg")
version=$(sed -nE 's/.*<!ENTITY version +"([^"]+)".*/\1/p' <<<"$plg")
md5=$(sed -nE 's/.*<!ENTITY md5 +"([^"]+)".*/\1/p' <<<"$plg")
[ -n "$version" ] || { echo "error: no version in the .plg at $commit" >&2; exit 1; }

if [ -z "${DRY_RUN:-}" ] && gh release view "$version" >/dev/null 2>&1; then
  echo "Release $version exists"
  exit 0
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
pkg="docker.batch.update-$version-noarch-1.txz"
git cat-file blob "$commit:archive/$pkg" > "$work/$pkg"
actual=$(md5sum "$work/$pkg" | cut -d' ' -f1)
[ "$actual" = "$md5" ] || { echo "error: $pkg has MD5 $actual, the .plg says $md5" >&2; exit 1; }

# The lines under ###<version> in <CHANGES>, up to the next entry.
awk -v head="###$version" '$0 == head {on = 1; next} /^###/ || /<\/CHANGES>/ {on = 0} on' <<<"$plg" > "$work/notes.md"
[ -s "$work/notes.md" ] || { echo "error: no <CHANGES> entry for $version" >&2; exit 1; }
printf '\nInstall and update from the Unraid **Plugins** page (see the README). The package is attached for reference only: Unraid downloads it itself, using the `.plg`.\n' >> "$work/notes.md"

if [ -n "${DRY_RUN:-}" ]; then
  echo "Would publish $version at $commit with $pkg (MD5 $actual). Notes:"
  cat "$work/notes.md"
  exit 0
fi
gh release create "$version" "$work/$pkg" --target "$commit" --title "$version" --notes-file "$work/notes.md"
