Less lag on Android, two stream qualities, a cleaner picture after lost packets, and keyboard fixes. Update the server (the Docker image `ghcr.io/mightyx3n/zeroplay:latest`); the apps update themselves.

**Lag on Android**
- The Android app's picture comes over a normal network connection, and when the network or the device couldn't keep up for a moment, the video queued up in the connection's buffers and everything after it played late. The delay never went away by itself: in a test, a device taking 30 of 60 frames a second fell 16 s behind. The server now keeps at most 16 KB waiting per connection, so a slow moment drops a frame and sends a fresh picture instead (the same test now stays under a second, most of it the test client's own buffers).
- The app does the same on its side: when frames start piling up in front of the decoder (a device that decodes slower than the picture comes), it skips them and goes on from a fresh picture instead of falling further behind.
- When the app connected before the stream was live, the server could give it the Xbox's own picture (the one Android decoders lag on) for the first minute. Fixed.

**Two qualities: console and device**
- Settings › Stream now has **Console quality** (from the Xbox to the server, for everyone; best by default) and **Device quality** (from the server to this device, saved on each device).
- Changing the device quality applies right away, also from the in-game menu: the server switches that device's picture over without reconnecting to the Xbox.
- A device that wants what the Xbox sends gets the Xbox's picture untouched, with no added delay. Otherwise the server encodes the picture for it, one encoding per quality, shared by every device that wants that quality.
- Chrome on Android now gets the same low-delay picture as the Android app.

**Fewer smeared pictures and shorter hiccups**
- When a packet from the Xbox goes missing, the server no longer decodes the broken frames after it (they came out smeared). It shows the last good picture and asks the Xbox for a fresh one at once. In a test losing 0.3 % of the packets, most recoveries took 10–20 ms and the longest 0.28 s.
- A request for a fresh picture that came too soon after the last one was dropped, which could leave the picture frozen or smeared until the next loss. It is now sent as soon as it's allowed.
- The server's encoder no longer makes a full picture every two seconds (each one blurred the picture for a moment). Full pictures come only when a device needs one, as Sunshine does. The graphics chip encodes at its balanced quality setting instead of its fastest.
- The server now tells the Xbox when its frames arrive, so the Xbox tunes its stream to the server's real connection.

**Keyboard**
- Escape opens the menu in a game (it did nothing there before) and goes back everywhere else.
- In the browser the arrow keys move between buttons instead of scrolling the page.
- In the in-game menu, a page opens on its current choice, and the focus stays on the quality you pick.
