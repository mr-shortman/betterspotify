#!/bin/bash
# Builds the signed Android app and hands it out: from a server, whose installed apps offer it as an update then, or on GitHub,
# from where setup.sh brings it to the servers of others.
# Usage: scripts/release-android.sh <data folder of the server>|github
#   scripts/release-android.sh pi:/srv/homejam/data      over ssh
#   scripts/release-android.sh ./data                    on this computer
#   scripts/release-android.sh github                    needs `gh auth login` or GH_TOKEN
# Before: increase versionCode and versionName in android/app/build.gradle.kts. The key stays here, see android/README.md.
set -euo pipefail
target=${1:?Usage: scripts/release-android.sh [host:]<data folder of the server>|github}
root=$(cd "$(dirname "$0")/.." && pwd)
repo=mr-shortman/homejam
# One release that always has the newest version, so setup.sh and the README have fixed addresses.
tag=android
if [[ $target == github ]]; then gh auth status >/dev/null || exit 1
elif [[ $target == *:* ]]; then host=${target%%:*} data=${target#*:}; else host="" data=$(cd "$target" && pwd); fi
on_server() { if [[ -n $host ]]; then ssh -T "$host" "$1"; else bash -c "$1"; fi; }

export ANDROID_HOME=${ANDROID_HOME:-$HOME/Android/Sdk}
if [[ -z ${JAVA_HOME:-} && -d $HOME/Android/jdk-21 ]]; then export JAVA_HOME=$HOME/Android/jdk-21; fi
# apksigner only looks in PATH.
if [[ -n ${JAVA_HOME:-} ]]; then export PATH=$JAVA_HOME/bin:$PATH; fi
[[ -f $root/android/keystore.properties ]] || { echo "Without android/keystore.properties the app is not signed, see android/README.md" >&2; exit 1; }

if [[ $target == github ]]; then
  now=$(gh release download "$tag" --repo "$repo" --pattern android.json --output - 2>/dev/null || true)
else
  folder=$(printf %q "$data/apps")
  now=$(on_server "cat $folder/android.json 2>/dev/null || true")
fi
published=$(sed -n 's/.*"version_code": *\([0-9]*\).*/\1/p' <<<"$now")
code=$(sed -n 's/^ *versionCode = \([0-9]*\).*/\1/p' "$root/android/app/build.gradle.kts")
name=$(sed -n 's/^ *versionName = "\(.*\)".*/\1/p' "$root/android/app/build.gradle.kts")
if (( code <= ${published:-0} )); then
  echo "versionCode $published is already published there. Increase it (now $code) in android/app/build.gradle.kts." >&2
  exit 1
fi

(cd "$root/android" && ./gradlew --quiet --console=plain assembleRelease)
apk=$root/android/app/build/outputs/apk/release/app-release.apk
"$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)/apksigner" verify "$apk"

file=homejam-$code.apk
description=$(printf '{"version_code": %d, "version_name": "%s", "file": "%s"}' "$code" "$name" "$file")
# The description comes last and in one step: nobody gets half a file. The one before stays for whoever is loading it right now.
if [[ $target == github ]]; then
  out=$(mktemp -d)
  trap 'rm -rf "$out"' EXIT
  # The second name is for the link in the README.
  cp "$apk" "$out/$file"
  cp "$apk" "$out/Homejam.apk"
  echo "$description" >"$out/android.json"
  title="Homejam $name for Android"
  notes="Open Homejam.apk on the phone and allow the installation. From a server with this app it updates itself."
  # Not the latest one: the desktop app looks for its updates there.
  gh release view "$tag" --repo "$repo" >/dev/null 2>&1 ||
    gh release create "$tag" --repo "$repo" --target "$(git -C "$root" rev-parse origin/develop)" --latest=false --title "$title" --notes "$notes"
  gh release upload "$tag" "$out/$file" "$out/Homejam.apk" --repo "$repo" --clobber
  gh release upload "$tag" "$out/android.json" --repo "$repo" --clobber
  gh release edit "$tag" --repo "$repo" --title "$title" --notes "$notes" >/dev/null
  gh release view "$tag" --repo "$repo" --json assets --jq '.assets[].name' | grep -E '^homejam-[0-9]+\.apk$' | sort -t- -k2 -n | head -n -2 |
    while read -r old; do gh release delete-asset "$tag" "$old" --repo "$repo" --yes; done
else
  on_server "mkdir -p $folder && cat > $folder/$file.part && mv $folder/$file.part $folder/$file" < "$apk"
  on_server "cat > $folder/android.json.part && mv $folder/android.json.part $folder/android.json" <<<"$description"
  on_server "cd $folder && ls homejam-*.apk | sort -t- -k2 -n | head -n -2 | xargs -r rm --"
fi
echo "Published $name ($code), $(stat -c %s "$apk") bytes"
