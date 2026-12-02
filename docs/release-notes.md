Fixes for 0.4.0. Update the server (the Docker image `ghcr.io/mightyx3n/zeroplay:latest`); the apps update themselves.

**Video on Android**
- The server now tells every player's video decoder to show each picture as soon as it is decoded (the H.264 stream header's "no reordering" information, as Moonlight does). Android's hardware decoders, in the ZeroPlay app and in Chrome on Android, held pictures back without it.

**Controllers**
- Browsers read controllers directly. A controller that was already in use when the page opened was listed but its buttons were never read.
- Controllers work in the menus on Windows, Linux and in browsers: D-pad or left stick to move, A to choose, B to go back, LB / RB to switch tabs.
- Hold View + Menu (Create + Options on PlayStation controllers) to open the menu in a game, on every device. Windows doesn't give apps the Xbox button, and Android turns it into Home. A hint shows how when a game starts.
- On Android with ZeroPlay as the home screen, the Xbox (Home) button opens the menu during a game.
- Touchpad and Gyro pages show only for controllers that report having them.

**Signing in to Xbox**
- A QR code to scan with your phone, an "Open sign-in page" button and a "Copy code" button.

**Capture cards**
- Found inside Docker: the server reads /dev/video* directly instead of relying on udev, which containers usually don't have.

**Smaller fixes**
- Every pop-up has a Close button and closes when you click beside it.
- The Wi-Fi, Ethernet and battery icons show only what the device reports; no more guesses.
