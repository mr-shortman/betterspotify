# Design system

The look and the interaction rules of all Homejam apps: the web app (implemented 2026-12-22), the desktop app (a shell
around it), the iOS app and the Android app (both native). This document says how it looks and behaves.
Where a platform has its own way (system back gesture, share sheet), the platform wins.

## 1. Idea

**The music brings the color.** The app has no brand color of its own while something plays: it takes the hue of the current
cover and fades to the next one. Everything else stays calm: few surfaces, one typeface, round shapes.

## 2. Color

### 2.1 Two inputs

Every color follows from a **hue** (0 to 359, OKLCH) and a **tint** (0 = gray, 1 = full color). The lightness of every role is
fixed. That is why text stays readable with every cover, and why no app may pick its own lightness.

| Setting `color` | Hue | Tint |
|---|---|---|
| `cover` (default) | `cover_color.hue` of the current track | `cover_color.saturation` |
| `cover`, nothing plays or no cover | 232 | 1 |
| `ocean` | 232 | 1 |
| `honey` | 85 | 1 |
| `coral` | 28 | 1 |
| `fir` | 160 | 1 |
| `lilac` | 310 | 1 |
| `graphite` | 250 | 0.12 |

The server measures `cover_color` once per cover (`cover_color.py`). Apps never analyze covers themselves, also not with Material
You, so that all devices show the same color. Pages of albums and playlists do not bring their own color: there is only one
source, the playing track.

### 2.2 Roles

`oklch(L, C × tint, hue)`; the values live in `frontend/src/index.css`.

| Role | Dark L / C | Light L / C | Used for |
|---|---|---|---|
| canvas | 0.17 / 0.028 | 0.945 / 0.022 | Window, on phones the page |
| surface | 0.215 / 0.036 | 0.985 / 0.008 | Content area, dialogs, sheets |
| surface-raised | 0.275 / 0.046 | 0.915 / 0.035 | Cards, fields, chips, hovered rows |
| surface-hover | 0.33 / 0.055 | 0.87 / 0.045 | Hover on raised surfaces |
| text | 0.97 / 0.008 | 0.22 / 0.03 | Text, active chip |
| text-muted | 0.76 / 0.03 | 0.45 / 0.035 | Second line, hints |
| accent | 0.82 / 0.13 | 0.48 / 0.13 | Main button, progress, active state |
| on-accent | 0.2 / 0.05 | white | Text on accent |
| hero → hero-end | 0.42 / 0.115 → 0.29 / 0.07 | 0.85 / 0.085 → 0.92 / 0.045 | Heads of pages, active device, player background |
| danger | 0.78 / 0.13, hue 25 | 0.48 / 0.17, hue 25 | Errors, deleting; never tinted |

Checked for every hue in both themes: at least 4.5 : 1 for text and buttons (`theme/oklch.test.ts`). A new pair of roles needs a
line there.

Brightness (`theme`) is `system` by default, `dark` or `light` by choice. Both settings belong to the account and apply live on
all devices.

## 3. Type

**Instrument Sans** (variable, 400 to 700, SIL Open Font License), bundled with the app; the system font for other scripts.

| Style | Size / weight | Notes |
|---|---|---|
| Page title | 36 px, phones 30 px / 600 | letter-spacing −0.025 em |
| Section | 20 px / 600 | −0.012 em |
| Title of a track, album, … | 16 px / 600 | one line, cut off with … |
| Second line | 14 px / 400 | text-muted |
| Tab bar | 12 px / 500 | the smallest text |

Times and counts use tabular figures. Sentence case everywhere, no capitals for labels.

## 4. Shape and space

- **Corners:** 24 px content area, sheets, dialogs, heads; 16 px cards, rows, large covers; 12 px small covers; fully round
  buttons, chips and the search field. Artists are circles, everything else is square.
- **Touch targets:** at least 44 × 44 px; in lists with a mouse 36 px are allowed.
- **Page padding:** 24 px, phones 16 px. Horizontal rows run to the edge of the screen. Nothing else is wider than the screen: a grid also
  names its column on phones (`grid-cols-1`), otherwise the longest title sets the width.
- **Depth:** areas differ by lightness, not by lines. Only what floats (player, tab bar, menus, dialogs) has a shadow.
  Menus also have a fine edge (`.menu`), because they open above rows of their own color.
- **Icons:** Lucide, 2 px stroke; play, pause, next and previous are filled.

## 5. Motion

| What | How |
|---|---|
| Color of the app | 700 ms, the short way around the color wheel |
| Full-screen player | Slides up in 300 ms, closes with a swipe down |
| Sheets on phones | Slide up in 220 ms |
| Swiped track | Follows the finger, goes back in 200 ms |
| Track swiped in the player | Follows the finger with its neighbor beside it, 200 ms to the end |
| Bars at the current track | Move while it plays, stand still when paused |

With "reduce motion" in the system nothing moves; colors change at once.

## 6. Interaction rules

1. **One search.** A single field finds the library and YouTube Music and takes links. Results of the library come first. A switch above
   the online results changes from YouTube Music to regular YouTube or SoundCloud; the browser remembers it.
   A second switch at the top changes from names to a description of the sound. It shows only songs of the library and is
   part of the address instead of remembered, because the next search is usually for a name again.
2. **Where it plays is always visible.** The device name stands at the player; tapping it opens the devices.
   In a party the button and the panel say "Party" instead: its speakers and people take the place of the devices.
3. **Nothing technical in the navigation:** Home, (Search,) Library. Downloads are a button with the number of loading tracks and
   a dot when something needs the user.
4. **The player never moves.** It keeps its place when panels open.
5. **Menus and panels** stand next to their button in wide windows and come from the bottom edge on phones, with the cover and
   title of what they are about. A right-click opens the menu with its corner at the pointer. Tracks and playlists
   have one. A sort order is picked in the same menu, with a tick at the current one.
   The menu of a track stays short: in the web app everything that changes the song itself (details, cover, source, cut, analysis) is behind one "Edit",
   in a dialog with a section for each. Every section saves on its own, and the dialog stays open while another one has changes.
6. **Deleting asks first** and says what else is affected.
7. **Artist names are links** (`ArtistLink`, `ArtistNames` for YouTube Music), also in rows and cards that do something else on
   click: there the main button is `.stretched` over the row, never around the link.
8. **Changes show at once** and are taken back when the server refuses them. The playlists of a track are checkboxes without a save
   button for that reason.
9. **Shuffle and repeat fill a circle with the accent color while they are on.** A colored icon alone is not enough: with gray
   covers the accent color is almost the text color. "Repeat one" also has a small 1 at the edge
   of the circle, and the smart shuffle a sparkle. Its songs carry the same sparkle in the queue and one button that adds them to the list.

10. **Swiping a track to the right adds it to the queue,** in all apps, only with a finger. The menu of the track can do the same.
    In the Android app swiping it to the left likes it, a finished import is swiped into the archive, and a row that can be removed
    (queue, downloads, radios) is swiped away. The mark behind the row takes the accent color, with a tick for the finger, once letting go is enough.
    In the iOS app a long swipe queues in both directions and a short one shows the button, a symbol without text. To the left it stands next to what fits
    the place: "Remove" in an own playlist, "Keep" for a new song of a radio, "Import" for one of YouTube Music, otherwise "Like".
    A song that is not in the library yet is imported and joins the queue when it is downloaded.
    In the player a swipe to the side changes the track, on the cover of the large one and anywhere on the small one: to the left the
    next one, to the right always the one before, never the beginning of the same track.
11. **Without a connection a page shows what is on the device** and disables what needs the server. The banner says whether the
   connection is missing or the offline mode is on; only the latter has a button. A second bar asks for the folder of the downloads
   when the browser wants a click before it opens it again.
12. **What happens out of sight says so:** queueing and adding to a playlist show a short message above the player, at the top edge while
   a dialog is open.
13. **Every app starts with the same two steps:** the address of the server, which has to answer before it goes on, then the login. The
   login shows the server and leads back to it. The web app is already at its server: it only has the login and shows no steps.
14. **A song that will disappear says so and is kept with one tap:** songs of the radio are marked as new on its page, and "Keep"
   stands next to them and in the full-screen player, not only in the menu. What counts for the whole radio ("Keep all", "Make a
   playlist") stands in its head, and "More songs" at the end of its list, where somebody notices that it ends.
   In the iOS app the ones of the head are symbols without text, next to each other.
   What the radio sounds like compared with its song ("Sadder", "Calmer", …) is a row of chips below the head. It changes at once, and the
   songs follow.
   Radios stand between the liked songs and the playlists, with the cover of their song and a radio mark on it. In the phone apps one
   is swiped away to hide it, its page has a button for that as well. Hiding asks nothing, because starting it again brings it back.
15. **A new version of the Android app** stands on top of the home page until it is installed or hidden, and always in the settings.
16. **A cover is picked from pictures, not from names:** the one the song came with, those of the album, those of YouTube Music, an own one or
   none, with a ring and a tick at the chosen one. Unlike other changes it is saved with a button, because it can count for a whole album.
17. **The home page begins with what was heard last:** first the artists as pills with a round cover, then playlists, albums and radios as
   cards; a card opens its page, only a single song plays. Below stands "For you" with a title as large as the one of the page: songs like one that was
   heard, albums, songs never heard, songs to begin a radio with. A row without content is left out.

## 7. Layout by width

| Width | Navigation | Player | Panels |
|---|---|---|---|
| < 768 px | Floating tab bar | Floating mini player above it, full screen on tap | Sheets |
| 768 to 1023 px | Sidebar with icons only | Floating bar without shuffle and repeat (they are in the full-screen player) | Column on the right |
| ≥ 1024 px | Sidebar with names | Floating bar; volume from 1440 px, always in the devices panel | Column on the right |

Android: the first row up to 720 dp, above that a rail with icons and the floating mini player.

**The player of the Android app is one piece:** the small one grows into the large one under the finger, and its cover with it. Pulling down closes it,
pulling up from the large one opens the queue. Swiping the cover, or the text of the small one, changes the track.

## 8. Logo

A jam jar with headphones, an eighth note in the jam. It exists in two versions on the same 64 × 64 grid:

- **App icon** (`assets/icon.svg`), fixed and the only place with colors of its own: headphones and lid `#17191c`, glass and note
  `#fffaf0`, jam `#e2434f` on honey yellow `#f9c737`. In the maskable icon the drawing is at 82 %, in the adaptive icon of Android at 66 %.
- **Mark** in one color (`frontend/src/ui/Logo.tsx`): inside the apps it takes the accent color; on Android it is the monochrome layer
  of the themed icon and the notification icon. The note is cut out of the jam and the headphones stand apart from the jar, so that
  it stays readable at 24 px. The sidebar shows only the note of the app icon (`LogoNote` in the same file).

After a change of `assets/icon.svg` run `scripts/icons.sh` (needs `rsvg-convert`) and copy the paths to the Android drawable
`ic_launcher_foreground.xml`. The mark is drawn by hand: `Logo.tsx`, `desktop/pages/setup.html` and the Android drawables
`ic_launcher_monochrome.xml` and `ic_notification.xml` have the same paths.
