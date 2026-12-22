# Android app

The web app of your server in a WebView, with a native player (Media3), native downloads (WorkManager) and its own connection to
the server while the page sleeps. How the parts work together: [docs/architecture.md](../docs/architecture.md). Android 8 or newer.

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

The debug app has its own id (`app.betterspotify.debug`) and can be installed next to the release.

## Release

Android only updates an app that is signed with the same key, so create one key and keep a copy of it. If it is lost, everybody
has to uninstall the app first and loses the downloads.

```sh
cd android
keytool -genkeypair -keystore release.jks -alias betterspotify -keyalg RSA -keysize 4096 -validity 10000
cat > keystore.properties <<EOF
storeFile=release.jks
storePassword=...
keyAlias=betterspotify
EOF
./gradlew assembleRelease                # app/build/outputs/apk/release/app-release.apk
```

Both files are in `.gitignore`. Without them the result is `app-release-unsigned.apk`, which cannot be installed. Increase
`versionCode` in `app/build.gradle.kts` for every version you hand out.

## Trying it with a local server

```sh
adb reverse tcp:8000 tcp:8000            # the phone reaches this computer as localhost
```

Start the backend with `PUBLIC_URL=http://localhost:8000` and `FRONTEND_DIST=../frontend/dist` and enter `http://localhost:8000`
in the app. `localhost` counts as a secure address; with `http://<ip>` there is no service worker, so the page does not open
without a connection. The page of the debug app can be inspected with `chrome://inspect`.

## Order of updates

The page comes from the server, so most changes need no new app. When the protocol between the two changes
(`web/Protocol.kt`), a server without the app's version still works: the page then plays like in a browser, and Settings → Offline
says so.
