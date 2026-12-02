Android streaming fix. Update the server (the Docker image `ghcr.io/mightyx3n/zeroplay:latest`); the apps update themselves.

**Video on Android**
- The server now makes its own video for Android players, the way Sunshine does for Moonlight. The Xbox's video uses several reference pictures, and Android's hardware decoders wait on them, which is what made it lag on Android while other devices were fine. The server decodes the Xbox video and re-encodes it with one reference picture and no frame buffering, at your chosen quality. It uses the graphics chip (VA-API) when the container has /dev/dri, and the processor otherwise. Other devices still get the Xbox video untouched.
- The Android app picks a hardware decoder that reports low-latency support and turns on each chip maker's low-latency mode (Qualcomm, Exynos, Kirin, MediaTek, Amlogic and the Android standard key).
- Capture cards already send this kind of video, so they go to Android untouched.

**Version check**
- The app and the server must be the same version. If not, the app says which one to update (and updates itself when it is the older one) instead of starting a session that fails.

**Controllers**
- Hold View + Menu (Create + Options) to open the menu in a game. A hint shows this when a game starts.
- On Android with ZeroPlay as the home screen, the Xbox (Home) button opens the menu during a game.

**Test mode**
- The pretend console now sends video encoded like a real Xbox, so the Android path is tested the same way.
