# Credits

ZeroPlay's Xbox code is a Rust port of protocol work done by other people.
All of these projects are MIT licensed.

| Project | Author | What ZeroPlay took from it |
| --- | --- | --- |
| [Greenlight](https://github.com/unknownskl/greenlight) | UnknownSKL (Jim Kroon) | Session API calls, data channel handshake, input packet format, Teredo handling |
| [xbox-xcloud-player](https://github.com/unknownskl/xbox-xcloud-player) | UnknownSKL (Jim Kroon) | SDP and ICE exchange flow |
| [xal-node](https://github.com/unknownskl/xal-node) | UnknownSKL (Jim Kroon) | Microsoft device-code sign-in and Xbox Live token chain |
| [xbox-webapi-node](https://github.com/unknownskl/xbox-webapi-node) | UnknownSKL (Jim Kroon) | Console list and wake command |

The MIT License (MIT)

Copyright (c) 2019-2023 UnknownSKL (Jim Kroon)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

WebRTC is provided by [webrtc-rs](https://github.com/webrtc-rs/webrtc) (MIT / Apache-2.0).

Controllers in the Windows and Linux app are read with [SDL3](https://www.libsdl.org) (zlib licence) through the
[sdl3 crate](https://github.com/vhspace/sdl3-rs) (MIT). The controller code in `crates/zeroplay-pads` comes from
[ZeroPad](https://github.com/MightyX3N/ZeroPad) (MIT); its Steam Controller touchpad haptics follow
SteamlessController (MIT).

Moving around the page with a controller uses [js-spatial-navigation](https://github.com/luke-chang/js-spatial-navigation)
by Luke Chang (MPL 2.0), unchanged, in `crates/zeroplay-server/web/vendor`.
