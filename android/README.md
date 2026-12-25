# Android app

A native app: Compose for the interface, Media3 for the music, WorkManager for the downloads. How the parts work together:
[docs/architecture.md](../docs/architecture.md), section 9. Android 8 or newer.

| Package | Content |
|---|---|
| `net/` | API, its types, event stream, whether the server is there |
| `player/` | Queue rules, session with the server, Media3 player and its service |
| `party/` | Party, clock of the server, this device as a speaker |
| `offline/` | What should be on the device, the files, answers without a connection |
| `ui/` | Pages, player, gestures, colors, icons (Lucide, as in the web app) |

## Tools

- JDK 21, `JAVA_HOME` points to it
- Android SDK with `platforms;android-37.0` and `build-tools;37.0.0`, `ANDROID_HOME` points to it (Android Studio installs both)

`scripts/check.sh` looks in `~/Android/Sdk` and `~/Android/jdk-21` when the variables are not set.

## Build and check

```sh
cd android
./gradlew testDebugUnitTest lintDebug    # tests and lint, no device needed
./gradlew assembleDebug                  # app/build/outputs/apk/debug/app-debug.apk
```

The debug app has its own id (`app.homejam.debug`) and can be installed next to the release.

## Release

Android only updates an app that is signed with the same key, so create one key and keep a copy of it. If it is lost, everybody
has to uninstall the app first and loses the downloads.

```sh
cd android
keytool -genkeypair -keystore release.jks -alias homejam -keyalg RSA -keysize 4096 -validity 10000
cat > keystore.properties <<EOF
storeFile=release.jks
storePassword=...
keyAlias=homejam
EOF
./gradlew assembleRelease                # app/build/outputs/apk/release/app-release.apk
```

Both files are in `.gitignore`. Without them the result is `app-release-unsigned.apk`, which cannot be installed.

## Handing out a version

The server hands out the app: installed apps show the new version and update themselves, and the web app offers it for download on
Android phones (Settings). To publish one, increase `versionCode` and `versionName` in `app/build.gradle.kts` and run

```sh
scripts/release-android.sh pi:/srv/homejam/data    # the data folder of the server, over ssh or on this computer
```

With `github` instead of the folder it becomes a release that `setup.sh` brings to the servers of other people, see
[docs/development.md](../docs/development.md#releases-of-the-apps).

It builds and signs the app here and copies it to `apps/` in the data folder; the server needs no restart. When the new app needs a newer
server, update the server first. The first update asks for the permission to install apps, and Android may ask before it installs.
The debug app never finds an update.

## Trying it with a local server

The demo server has invented music and needs no network (user `demo`, password `demodemo`):

```sh
cd backend && uv run python ../ios/ci/demo_server.py /tmp/demo    # http://localhost:8000
adb reverse tcp:8000 tcp:8000                                     # the phone reaches this computer as localhost
```

Enter `http://localhost:8000` in the app. With `SERVER=http://localhost:8000` in the environment the unit tests also run two apps
without a window against it (`ServerTest`).

## Versions of the libraries

Compose and Coil are one step behind on purpose: newer ones need Android platform 37.1 to compile.

## Updating from version 1

Version 1 was a window around the web app and was called betterspotify. This one has a new id, so for the phone it is another app: install it,
log in, download the music again and delete the old one. The web app no longer supports the old version: it goes on in it like in a browser,
so music stops in the background, and Settings says so. Therefore hand out the new app together with the update of the server.
