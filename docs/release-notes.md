Two new designs, the app updates itself, and it reads controllers itself, so the Steam Controller works without Steam.

**Download**
- **Windows:** `ZeroPlay-windows-x64.zip`. Unpack it and open `ZeroPlay.exe`. Windows may warn that the program is not signed: choose *More info*, then *Run anyway*.
- **Linux:** `ZeroPlay-linux-x64.tar.gz`. Unpack it and run `./zeroplay`. It opens in an app window of Chrome, Chromium, Edge or Brave.

This is the last version to download by hand: from here the app fetches newer versions itself.

**New**
- **Big screen design**, for a controller or a TV remote. Home, Library, Players, Controls and Settings along the top; LB and RB switch between them. Every page is one row, one list or one grid.
- **Desktop design**, for mouse, keyboard and touch, laid out like a game library: the games down the side, a page for each game. It fits a phone too.
- ZeroPlay picks the design by what you use: a controller button gives the big screen, the mouse or a touch gives desktop. *Settings > Look and themes > Design* locks it to one.
- A short setup the first time: what to play, the look, who can connect.
- **The app updates itself.** It checks GitHub when it starts, downloads a newer version in the background and checks it against GitHub's checksum. The new version is used the next time the app opens; *Settings > About* has a Restart button. `ZEROPLAY_NO_UPDATE=1` switches it off.
- **The app reads controllers itself** (with SDL3, the same code as ZeroPad). PlayStation, Switch, Xbox and Steam controllers work, the Steam Controller (2015 and 2026) also without Steam running, with its right touchpad as the right stick. On Linux a Steam Controller needs the system's `steam-devices` rules.

**Not in this version**
- Controllers read by the app are only in the Windows and Linux app. The Docker server opened in a browser reads them the browser's way, as before.
- A game's activity and play time, mouse modes and layouts, and changing keyboard keys are shown as "Not available yet".
