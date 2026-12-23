#!/bin/bash
# Builds the signed Android app and puts it on the server. The installed apps offer it as an update then.
# Usage: scripts/release-android.sh <data folder of the server>
#   scripts/release-android.sh pi:/srv/homejam/data      over ssh
#   scripts/release-android.sh ./data                    on this computer
# Before: increase versionCode and versionName in android/app/build.gradle.kts. The key stays here, see android/README.md.
set -euo pipefail
target=${1:?Usage: scripts/release-android.sh [host:]<data folder of the server>}
root=$(cd "$(dirname "$0")/.." && pwd)
if [[ $target == *:* ]]; then host=${target%%:*} data=${target#*:}; else host="" data=$(cd "$target" && pwd); fi
on_server() { if [[ -n $host ]]; then ssh -T "$host" "$1"; else bash -c "$1"; fi; }

export ANDROID_HOME=${ANDROID_HOME:-$HOME/Android/Sdk}
if [[ -z ${JAVA_HOME:-} && -d $HOME/Android/jdk-21 ]]; then export JAVA_HOME=$HOME/Android/jdk-21; fi
# apksigner only looks in PATH.
if [[ -n ${JAVA_HOME:-} ]]; then export PATH=$JAVA_HOME/bin:$PATH; fi
[[ -f $root/android/keystore.properties ]] || { echo "Without android/keystore.properties the app is not signed, see android/README.md" >&2; exit 1; }

folder=$(printf %q "$data/apps")
published=$(on_server "cat $folder/android.json 2>/dev/null || true" | sed -n 's/.*"version_code": *\([0-9]*\).*/\1/p')
code=$(sed -n 's/^ *versionCode = \([0-9]*\).*/\1/p' "$root/android/app/build.gradle.kts")
name=$(sed -n 's/^ *versionName = "\(.*\)".*/\1/p' "$root/android/app/build.gradle.kts")
if (( code <= ${published:-0} )); then
  echo "The server already has versionCode $published. Increase it (now $code) in android/app/build.gradle.kts." >&2
  exit 1
fi

(cd "$root/android" && ./gradlew --quiet --console=plain assembleRelease)
apk=$root/android/app/build/outputs/apk/release/app-release.apk
"$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)/apksigner" verify "$apk"

# The description comes last and in one step: nobody gets half a file.
file=homejam-$code.apk
on_server "mkdir -p $folder && cat > $folder/$file.part && mv $folder/$file.part $folder/$file" < "$apk"
printf '{"version_code": %d, "version_name": "%s", "file": "%s"}\n' "$code" "$name" "$file" |
  on_server "cat > $folder/android.json.part && mv $folder/android.json.part $folder/android.json"
# The one before stays for whoever is loading it right now.
on_server "cd $folder && ls homejam-*.apk | sort -t- -k2 -n | head -n -2 | xargs -r rm --"
echo "Published $name ($code), $(stat -c %s "$apk") bytes"
