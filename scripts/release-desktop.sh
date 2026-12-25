#!/bin/bash
# Builds the desktop app for Linux and Windows and publishes it as a release on GitHub. The AppImage updates itself from there,
# and the release is also a repository of pacman. The installer for Windows is not signed and has no updates.
# Usage: scripts/release-desktop.sh [--dry-run]     --dry-run builds and signs, but publishes nothing
# Before: increase the version in desktop/package.json, commit, push. Needs `gh auth login` once and the secret key of
# desktop/homejam.asc.
# Both kinds of the app look into the *latest* release: whoever publishes something else in this repository must not mark it as that.
set -euo pipefail
cd "$(dirname "$0")/.."
dry_run=false
if [[ ${1:-} == --dry-run ]]; then dry_run=true; elif [[ $# -gt 0 ]]; then sed -n '4p' "$0" >&2; exit 1; fi
fail() { echo "$1" >&2; exit 1; }

repo=mr-shortman/homejam
version=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' desktop/package.json)
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "No usable version in desktop/package.json: '$version'"
tag=desktop-$version

for tool in gpg repo-add docker wine; do command -v "$tool" >/dev/null || fail "$tool is missing (package pacman, gnupg, docker or wine)"; done
key=$(gpg --show-keys --with-colons desktop/homejam.asc | awk -F: '$1 == "fpr" { print $10; exit }')
gpg --list-secret-keys "$key" >/dev/null 2>&1 || fail "The secret key $key of desktop/homejam.asc is not on this computer"

if ! $dry_run; then
  gh auth status >/dev/null 2>&1 || fail "Log in first: gh auth login"
  [[ -z $(git status --porcelain) ]] || fail "There are changes that are not committed"
  git fetch --quiet origin
  [[ -n $(git branch --remotes --contains HEAD) ]] || fail "This commit is not on GitHub yet: git push"
  latest=$(gh release view --repo "$repo" --json tagName --jq .tagName 2>/dev/null || true)
  if [[ -n $latest && $(printf '%s\n' "${latest#desktop-}" "$version" | sort -V | tail -1) == "${latest#desktop-}" ]]; then
    fail "$latest is already published. Increase the version (now $version) in desktop/package.json."
  fi
fi

cd desktop
rm -rf release
pnpm install --frozen-lockfile --prefer-offline --silent
pnpm run package
pnpm run package:win

out=release/publish
package=homejam-$version-1-x86_64.pkg.tar.xz
mkdir "$out"
cp release/Homejam-x86_64.AppImage release/Homejam-Setup.exe release/latest-linux.yml "release/$package" homejam.asc "$out"
cd "$out"
gpg --batch --yes --local-user "$key" --detach-sign "$package"
repo-add --quiet --sign --key "$key" homejam.db.tar.gz "$package"
# pacman asks for the short names, which repo-add makes as links.
for name in homejam.db homejam.files; do
  rm "$name" "$name.sig"
  mv "$name.tar.gz" "$name"
  mv "$name.tar.gz.sig" "$name.sig"
done
for signature in *.sig; do gpg --batch --quiet --verify "$signature" "${signature%.sig}" 2>/dev/null || fail "$signature is wrong"; done

if $dry_run; then
  echo "Not published: desktop/$out"
  exit 0
fi
# Only visible once all files are there.
gh release create "$tag" ./* --repo "$repo" --target "$(git rev-parse HEAD)" --latest --title "Homejam $version for Linux and Windows" \
  --notes "Linux: \`./setup.sh apps computer\`, or the AppImage, which updates itself. Windows: Homejam-Setup.exe, not signed, so choose \"More info\" → \"Run anyway\"."
echo "Published $version"
