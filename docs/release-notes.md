Fixes the constant freezing on Android from 0.4.3, and the apps now come from your own server. Update the server (the Docker image `ghcr.io/mightyx3n/zeroplay:latest`). This one time the app still updates from GitHub; from now on it updates from your server.

**Android picture**
- 0.4.3 froze the picture again and again: after a lost packet the server held the last picture until the Xbox sent a fresh one, and the app also stopped to "catch up". Both are gone. After a lost packet the server asks the Xbox for a fresh picture and keeps going.
- One Xbox connection per start: a second start while the first is still connecting is ignored (it made the console show "remote play connected" twice).

**Apps from your server**
- The Docker image now carries the Android, Windows and Linux apps of its own release, so app and server are always the same version, and updates come over your home network instead of from GitHub.
- The server's web page has a download page at `/download` for all three.
- Updating shows a progress bar with MB downloaded and the speed.

**Remote and controller**
- When a press of OK or A opened another screen (Android's settings, a game starting), the app never saw the button being released, and from then on ignored the remote and controller until the screen was tapped. Fixed.
- Choosing Update took the focus off the button while it started, so after allowing installs in Android's settings no button was selected and OK did nothing. The button now keeps the focus, during the download too.
- The remote can leave a text field: from the server address, Right reaches Connect and Down reaches Look again (the arrows used to only move the text cursor).
- No coloured frame around the app after a tap, and the picture never takes the focus.
