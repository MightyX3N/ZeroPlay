ZeroPlay starts over: one server in Docker and one simple app, in the style of the PlayStation Portal, the same on every screen: Android TV, phones and handhelds, Windows, Linux, and in the browser.

**Download**
- **Server:** the Docker image `ghcr.io/mightyx3n/zeroplay` (see `docker-compose.yml`). It also serves the browser version on its own address, for example `http://192.168.1.20:8080`.
- **Android TV, phones and handhelds:** `ZeroPlay-android.apk`.
- **Windows:** `ZeroPlay-windows.zip`. Unpack it and open `zeroplay.exe`.
- **Linux:** `ZeroPlay-linux.tar.gz`. Unpack it and run `./zeroplay`.

The 0.3 apps can't update themselves to this version; download it once by hand. The server's settings are new too: create your first profile and sign in to Microsoft again.

**New**
- **A new, simpler app.** Tabs for Console, Games, Apps (Android) and Search; LB / RB switch tabs. Everything works with a remote's arrows and OK, a controller, touch, or mouse and keyboard.
- **Profiles** with a colour and an optional PIN. Profiles that may not open Xbox Home open straight on Games.
- **Games** shows Recently played and all your games. On Android, games installed on the device have their own sub-tab, and other apps are under Apps.
- **Home screen mode (Android):** ZeroPlay can be set as the device's home screen. Optional.
- **Battery and connection** (Wi-Fi or Ethernet) are shown at the top on devices that have them.
- **Android plays the video itself** with the device's hardware decoder, tuned for low delay, instead of through a web view. This is the fix for laggy, low-quality video on Android TV boxes such as the Shield.
- **Sharpen picture** (AMD FidelityFX Super Resolution 1) on Android, Windows, Linux and in the browser: Settings → Stream, or the quick panel while playing.
- **Controller setups per controller:** any button to any Xbox button, **combos** (one button sends several Xbox buttons, for DualSense Edge back and Fn buttons, Elite paddles and Steam Controller grips), hold or tap, stick dead zone, invert and swap, touchpad and gyro on controllers that have them (Android 12+). Saved on the server with your profile.
- **Quick panel while playing:** Back to game, stream quality, controllers, Xbox Home, the Xbox guide and Disconnect. Opening it pauses the game with the guide.
- **Capture card:** read straight with GStreamer at the card's best 1080p mode, encoded on the graphics chip when there is one. Much less delay than before.
- **The Docker image is new and smaller:** just the server, with no playit.gg agent and no old web page.

**Not in this version**
- PlayStation and other services.
- Mouse and keyboard into games.
