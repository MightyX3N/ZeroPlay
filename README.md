# ZeroPlay

Play your Xbox from any screen, with any controller.

ZeroPlay is a server that runs in Docker at home (on a NAS or mini PC) and the
ZeroPlay app, which connects to it. The server holds the Remote Play session to
the console (or reads a capture card plugged into it), keeps the profiles and
the Microsoft sign-in, and passes the picture, sound and controllers between the
console and the app.

The app is the same everywhere: Android TV, Android phones and handhelds,
Windows, Linux, and in a browser on the server's own address (iPhone, iPad,
any computer). It works with a remote's arrows and OK, with a controller, and
with touch, mouse and keyboard.

## Run the server

Use [`docker-compose.yml`](docker-compose.yml): paste it into your container
manager (Portainer, Synology Container Manager, Unraid, TrueNAS, ZeroOS) or save
it and run `docker compose up -d`. It pulls the ready-made image
`ghcr.io/mightyx3n/zeroplay:latest` (amd64 and arm64).

Everything is kept in the `/data` folder (`zeroplay.json`).

| Port | What for |
| --- | --- |
| 8080/tcp | The app's connection to the server, and the browser version |
| 50000–50009/udp | Video and sound for the browser version |
| 7377/udp | Apps find the server on the home network by themselves |

## Get started

1. Open the app (or `http://<server-address>:8080` in a browser). It finds the
   server on the home network; otherwise type its address.
2. Create the first profile: name, colour and an optional PIN. The first profile
   is the admin.
3. Sign in to Microsoft with the code shown (at microsoft.com/link). Your
   consoles and games appear.

Your console needs remote features switched on:
*Settings > Devices & connections > Remote features > Enable remote features*.

## Using it

- **Tabs:** Console, Games, Apps (Android) and Search. LB / RB switch tabs.
- **Console:** pick a console, wake it or turn it off, connect, or open Xbox
  Home (for profiles that are allowed to).
- **Games:** your Xbox games, with Recently played first. Choosing one starts it
  on the console and connects. On Android, the games installed on the device are
  listed in their own sub-tab, and other apps are under Apps.
- **Profiles:** each person has their own profile with a colour and an optional
  PIN. The admin decides per profile whether it may open Xbox Home; profiles
  without it open straight on Games.
- **While playing:** Back on the remote, B + Menu, or the guide opens the quick
  panel: Back to game, stream quality, controllers, Xbox Home, the Xbox guide and
  Disconnect.
- **Home screen (Android):** ZeroPlay can be set as the device's home screen
  under Settings → Home screen, so the device starts in it. This is optional.

## Controllers

Every controller the device sees is passed to the Xbox, each in its own slot.
Under **Settings → Controllers** each controller gets its own setups:

- **Buttons:** any button can send any Xbox button, or nothing. A **combo**
  sends several Xbox buttons at once from one button, for back buttons and
  paddles (DualSense Edge back and Fn buttons, Elite paddles, Steam Controller
  grips). Buttons can be set to hold or tap.
- **Sticks:** dead zone, invert, and swapping the sticks.
- **Touchpad** and **gyro** (on controllers that have them, Android 12+): touchpad
  as a stick, buttons, or off; gyro aiming with sensitivity.

Setups are saved on the server with the profile, so they follow you to every
device.

## Picture

On Android the app decodes the video itself with the device's hardware decoder
(no web view in between), tuned for low delay. **Sharpen picture** (Settings →
Stream) runs AMD FidelityFX Super Resolution 1 on the picture before it is shown,
on every device.

## Capture card (optional)

A capture card between the Xbox and the TV gives a cleaner picture than Remote
Play. Cards that work like a webcam (most current ones) are supported: plug it
into the server, then pick it under **Settings → Picture source**. Remote Play
stays connected for the controllers. The server picks the card's best 1080p
mode, and encodes on the graphics chip through VA-API when there is one
(otherwise on the processor). The compose file already gives the container
access to capture cards, sound and the graphics chip. Turn off HDCP on the Xbox
(Settings → General → TV & display options → Video fidelity), or the card only
gets a black picture.

## Build it

```
cargo build --release -p zeroplay-server     # needs the GStreamer development packages
cd client && flutter build apk --release     # or: flutter build web / windows / linux
```

Test mode runs the server without a console: fake consoles and games, a moving
test picture and a test tone.

```
ZEROPLAY_TEST=1 ZEROPLAY_WEB=client/build/web target/release/zeroplay-server
```

| Setting | Default |
| --- | --- |
| `ZEROPLAY_HTTP` | `0.0.0.0:8080` |
| `ZEROPLAY_DATA` | `/data` |
| `ZEROPLAY_RTC_PORTS` | `50000-50009` |
| `ZEROPLAY_WEB` | The browser version's folder |

## The test tool

`zeroplay-spike` talks to a real console from the command line: `login`,
`consoles`, `stream`. While `stream` runs, type `help` for the commands (buttons,
sticks, extra pads, keyboard and mouse). Build it with
`cargo build --release -p zeroplay-spike`.

## Tests

```
cargo test                  # server and Xbox code
cd client && flutter test   # app
```

## Layout

| Path | What it is |
| --- | --- |
| `crates/zeroplay-xbox` | Xbox Remote Play: sign-in, consoles, games, session, WebRTC stream, input |
| `crates/zeroplay-server` | The server: profiles, the stream to the apps, capture card, controllers |
| `crates/zeroplay-spike` | The command-line test tool |
| `client` | The ZeroPlay app (Flutter) for Android, Windows, Linux and browsers |
| `Dockerfile`, `docker-compose.yml` | The Docker image |

## Credits and licence

ZeroPlay is MIT licensed. The Xbox protocol code is a Rust port of work by
UnknownSKL (Jim Kroon) in Greenlight, xbox-xcloud-player, xal-node and
xbox-webapi-node, all MIT. See [CREDITS.md](CREDITS.md).

Included parts:

- AMD FidelityFX Super Resolution 1 (Sharpen picture): MIT, notice in
  `client/android/app/src/main/kotlin/dk/zeroplay/app/Sharpen.kt`.
- Inter font (`client/assets/fonts`): SIL Open Font License 1.1 (`Inter-OFL.txt`).

ZeroPlay is not made or endorsed by Microsoft.
