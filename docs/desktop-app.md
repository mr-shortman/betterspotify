# Desktop app (Linux and Windows)

An own window with tray, media keys and autostart. It loads the web app from the server, so update the server first.

`./setup.sh apps computer` installs it on Linux and enters the address of your server. By hand:

**Arch Linux:** the releases on GitHub are a pacman repository. Trust its key once:

```sh
curl -fLO https://github.com/mr-shortman/homejam/releases/latest/download/homejam.asc
sudo pacman-key --add homejam.asc
sudo pacman-key --lsign-key FDCF8880D79252300C90E5B1554D607D171A7447
```

Add this to the end of `/etc/pacman.conf`, then run `sudo pacman -Syu homejam`. From then on updates come with those of the system.

```ini
[homejam]
SigLevel = Required
Server = https://github.com/mr-shortman/homejam/releases/latest/download
```

**Other distributions:** download the
[AppImage](https://github.com/mr-shortman/homejam/releases/latest/download/Homejam-x86_64.AppImage), make it executable and start it. It
loads new versions by itself and replaces its file when it quits; "Restart with version …" in the tray menu and Settings → Devices do it
at once. It needs a folder you may write to.

**Windows:** download and start [Homejam-Setup.exe](https://github.com/mr-shortman/homejam/releases/latest/download/Homejam-Setup.exe), and
again for an update. It is not signed, so Windows warns at its first start: "More info" → "Run anyway". It needs no administrator.

The first start asks for the address of the server (`PUBLIC_URL`) and then for your login. Closing the window keeps the music playing; "Quit" is in
the tray menu, or Ctrl+Q. Autostart is under Settings → Devices. GNOME shows tray icons only with the extension
"AppIndicator and KStatusNotifierItem Support"; without it, start the app again to get the window back.

How to build it: [development.md](development.md#releases-of-the-apps).
