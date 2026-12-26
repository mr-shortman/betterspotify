# iOS app

A native SwiftUI app for iPhone and iPad (iOS 26 or newer) that talks to the user's own server. It is built without a Mac and
installed without a paid Apple developer account.

## 1. Decisions (2026-12-22)

| Question | Decision |
|---|---|
| Interface | Completely native (SwiftUI, tab bar, sheets and gestures of the system). Colors, type and rules from [design.md](design.md), icons from SF Symbols |
| Users | At first only the author. Everyone else keeps the PWA |
| iOS version | 26 or newer |
| Build | GitHub Actions on a Mac runner, free for a public repository |
| Signing | Free Apple Account, installed by cable with iloader: 7 days, then again |
| Not in the app | Review of Spotify imports, metadata editing, admin pages, invites, pairing of speakers: web app |

## 2. Structure

| Path | Content |
|---|---|
| `ios/Core/` | Swift package without UI: API, event stream, queue rules, player session, colors, offline plan. Runs on Linux too |
| `ios/App/Model/` | Login, account, downloads, caches |
| `ios/App/Audio/` | `AudioEngine` (AVQueuePlayer), lock screen |
| `ios/App/Views/` | Pages |
| `ios/UITests/` | Uses the app against the demo server, takes the screenshots |
| `ios/ci/` | Demo server, check of the translations, helpers of the workflow |
| `ios/project.yml` | Project for XcodeGen; the `.xcodeproj` is not in the repository |

`PlayerSync` is a port of `frontend/src/player/session.ts`, `ServerStream` of `events/stream.ts`, `QueueRules` of
`player/store.ts` ([architecture.md](architecture.md), section 4). Change them together. `QueueRules` runs `shared/queue-cases.json`.

## 3. Behavior that differs from the web app

- **Background:** iOS lets the app run only while it plays. 8 s after a pause in the background it closes the stream and calls
  `leave` with `sleeping`, so paused music has no active device any more, but the iPhone stays in the list of devices for 10 minutes.
  Closing the app in the app switcher removes it at once, unless iOS had already stopped it. Play on the lock screen connects again.
- **Without gaps:** the next track waits in the `AVQueuePlayer` from the middle of the current one. For a crossfade it waits in a second player
  instead, and shortly before the end the two change places.
- **Volume:** belongs to the buttons of the phone (`volume` is `null`); loud tracks are turned down in the app.
- **Downloads** go on while the app is closed (background `URLSession`). They are stored outside of the iCloud backup. They wait for
  Wi-Fi unless the user allows mobile data.
- **Lossless playback** uses native AVPlayer FLAC streams for supported sources. A failed stream retries at the same position in AAC.
  Downloads and party playback use AAC. FLAC bypasses the AAC file cache.
- **Heard AAC songs** stay in `Library/Caches/songs` ([architecture.md](architecture.md), section "Offline").
- **Pages** show the last answer at once. Without a connection they show the downloads (`OfflineLibrary`, a port of
  `frontend/src/offline/answers.ts`, without the search for typos).
- **Folder for the downloads:** `SongFolders` in the core moves and finds the songs, `FolderChoice` keeps the bookmark and the access.
- **Offline mode:** closes `NetworkGate`, which every request asks, and cancels the background downloads.
- **Likes and changes of playlists without a connection** wait in `ChangeOutbox`; `Account.shown` puts them into every answer.
- **Search:** by name in the library and on YouTube Music or regular YouTube, or by the sound. The device remembers the choice between the two.
- **The token** is stored in the keychain and sent only to the own server, never to the picture servers of YouTube.

- **Sort orders** are remembered per device (`Sorting.swift` is a port of `frontend/src/tracks/sortTracks.ts`). Tracks can be moved only in the
  custom order.
- **Private imports:** the switch "Private" is one for all pages and lasts until the app is closed; it begins as set in the web app. Turning a
  private song into a shared one, and back, is done in the web app.
- **Party:** the app shows a party and can be one of its speakers (`PartySync` is a port of `frontend/src/party/sync.ts`).
  `PartySound` starts an `AVPlayer` at an exact host time and corrects it like the web app: a little faster or slower below 150 ms,
  a new start above. The next track gets its exact start time 2 s in advance, also for a crossfade. Unplugging headphones switches the speaker off. Guests without an account use the browser. Servers without
  parties are supported.

## 4. Checks

```sh
ios/test-core.sh                                   # tests of the core, needs Docker
python3 ios/ci/check_strings.py                    # every text has a German translation
cd backend && uv run python ../ios/ci/demo_server.py /tmp/demo   # server with invented music
SERVER=http://localhost:8000 ios/test-core.sh      # also two apps against this server
```

Two workflows on GitHub. Errors stand at the commit.

| Workflow | Runs | Does |
|---|---|---|
| "iOS app", `ios.yml` | with every push to `develop` and `feature/ios-app` that touches `ios/` | builds the `.ipa`, tests the core on Linux |
| "iOS UI tests", `ios-ui.yml` | only by hand | uses the app in simulators on two or three Macs (ARM ones are not always available), takes screenshots |

By hand means the button "Run workflow" in GitHub → Actions, or `git push origin <branch>:feature/ios-app`. Only the push also puts the
screenshots into `ios/screenshots/`, as a commit on `feature/ios-app`; otherwise they are artifacts of the run.

## 5. Installation

By cable from the computer, without another app on the iPhone. Once:

1. Install iloader and `usbmuxd` on the computer. CachyOS: `sudo pacman -S iloader`. Others: the [releases](https://github.com/nab138/iloader/releases)
   have DEB, RPM and AppImage.
2. Connect the unlocked iPhone and tap "Trust This Computer".

For every version, and every 7 days at the latest, because the signature of a free account ends then:

1. GitHub → Actions → "iOS app" → newest run with an artifact → `homejam.ipa` (needs a GitHub login).
2. iloader: sign in with an Apple Account and import the IPA. Always use the same account and do not delete the app before, then login and
   downloads stay. A second account only for this is a good idea.
3. Only the first time, on the iPhone: trust the account in Settings → General → VPN & Device Management, and switch on Settings → Privacy &
   Security → Developer Mode. The iPhone restarts.

When iloader keeps loading devices: close it, unplug the iPhone, `sudo systemctl restart usbmuxd`, unlock the iPhone and connect it again.
`idevicepair validate` has to say `SUCCESS`; the error -8 means that the iPhone does not answer.

SideStore could renew the app on the iPhone itself, but it needs LocalDevVPN, which was removed from the App Store in December 2026. There are
[ways around it](https://github.com/SideStore/SideStore/issues/1826), none of them tried here.

The server needs the endpoint `POST /api/auth/app-login`.

## 6. Manual checks on a real iPhone

The simulator cannot show these:

- [ ] Music goes on with a locked screen for a whole album; lock screen and headphone buttons work
- [ ] A call pauses the music and it goes on afterwards; unplugging headphones pauses
- [ ] Change between Wi-Fi and mobile network while playing
- [ ] Without Wi-Fi a download waits, says so, and starts by itself in the Wi-Fi
- [ ] A playlist heard for the second time sends no requests for its songs from the second one on, and there is still no gap between them
- [ ] Flight mode: a downloaded playlist plays, afterwards the server knows the position
- [ ] Flight mode: like a song, change a playlist, make a new one and add songs; everything is on the server afterwards
- [ ] Crossfade: with a locked screen, over Bluetooth, with a call in the middle of it; paused and skipped while both songs sound
- [ ] Search by sound and on YouTube, with the keyboard open and closed
- [ ] Offline mode: switch it on while a song that is not downloaded plays; the next downloaded one follows, and the plays appear on the
      server after switching it off
- [ ] Party: two devices are in time, also with a locked iPhone; Bluetooth with the delay slider
- [ ] Device list on another device: the iPhone stays there after leaving the app, is gone at once when it is closed while it plays, and
      coming back shows no message that it was not reachable
- [ ] Radio, started in the app and on another device: it plays on with a locked screen while the server adds songs, and "next" works
- [ ] Several radios in the library: go on with an older one, swipe one away, start it again, and switch the list off in the settings
- [ ] Swipe a track in a list to the left and to the right: a little shows the buttons as symbols, far queues at once and does not
      play it; on a page with a way back the swipe to the right does not leave the page; in an own playlist "Remove" works by swipe and after "Edit"
- [ ] Folder for the downloads: choose one in "On My iPhone", then in iCloud Drive and on a USB drive; the songs move, play in flight mode
      and are still found after a restart; pull the drive; let a download end with a locked screen
- [ ] AirPlay and Bluetooth
- [ ] Settings → Change server: logging in to another server deletes the downloads, logging in to the same one keeps them
- [ ] Login and downloads are still there after installing it again
