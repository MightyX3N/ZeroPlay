//! `ZEROPLAY_TEST=1`: a pretend Xbox account for trying the apps without a
//! console. Two consoles with real game art (from `ZEROPLAY_TEST_ART`, served
//! at /test-art), and a live test picture and tone through the same path a
//! capture card takes. Everything else (profiles, controllers, WebRTC, the
//! Android frame socket) is the real server.

use std::path::PathBuf;

use serde_json::json;
use zeroplay_xbox::consoles::Console;

use crate::xbox::Game;

pub fn on() -> bool {
    std::env::var("ZEROPLAY_TEST").is_ok_and(|v| v == "1")
}

/// The pretend console's packets on their way to the players, losing the share of video packets
/// set in ZEROPLAY_TEST_LOSS (0.01 = 1 %), as a real connection to a console sometimes does.
pub fn lossy(
    to: tokio::sync::broadcast::Sender<zeroplay_xbox::session::MediaPacket>,
) -> tokio::sync::broadcast::Sender<zeroplay_xbox::session::MediaPacket> {
    let loss: f64 = std::env::var("ZEROPLAY_TEST_LOSS").ok().and_then(|v| v.parse().ok()).unwrap_or(0.0);
    if loss <= 0.0 {
        return to;
    }
    println!("[test] losing {:.1} % of the pretend console's video packets", loss * 100.0);
    let (tx, mut rx) = tokio::sync::broadcast::channel(4096);
    tokio::spawn(async move {
        let mut seed: u64 = 0x2545_f491_4f6c_dd1d;
        loop {
            match rx.recv().await {
                Ok(packet @ zeroplay_xbox::session::MediaPacket::Video(_)) => {
                    seed ^= seed << 13;
                    seed ^= seed >> 7;
                    seed ^= seed << 17;
                    if (seed % 1_000_000) as f64 / 1_000_000.0 >= loss {
                        let _ = to.send(packet);
                    }
                }
                Ok(other) => {
                    let _ = to.send(other);
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {}
                Err(tokio::sync::broadcast::error::RecvError::Closed) => return,
            }
        }
    });
    tx
}

pub fn art_dir() -> Option<PathBuf> {
    std::env::var("ZEROPLAY_TEST_ART").ok().map(PathBuf::from)
}

const GAMES: &[(&str, &str)] = &[
    ("1551360", "Forza Horizon 5"),
    ("1240440", "Halo Infinite"),
    ("1172620", "Sea of Thieves"),
    ("1716740", "Starfield"),
    ("990080", "Hogwarts Legacy"),
    ("1091500", "Cyberpunk 2077"),
    ("1174180", "Red Dead Redemption 2"),
    ("1245620", "Elden Ring"),
    ("1426210", "It Takes Two"),
    ("271590", "Grand Theft Auto V"),
    ("2344520", "Diablo IV"),
    ("2677660", "Indiana Jones and the Great Circle"),
];

pub fn consoles() -> Vec<Console> {
    serde_json::from_value(json!([
        { "id": "TEST1", "name": "Living room Xbox", "consoleType": "XboxSeriesX", "powerState": "On", "consoleStreamingEnabled": true, "remoteManagementEnabled": true },
        { "id": "TEST2", "name": "Bedroom Xbox One", "consoleType": "XboxOneS", "powerState": "ConnectedStandby", "consoleStreamingEnabled": true, "remoteManagementEnabled": true },
    ]))
    .unwrap()
}

pub fn games() -> Vec<Game> {
    GAMES
        .iter()
        .enumerate()
        .map(|(i, (id, name))| Game {
            id: format!("STORE{id}"),
            title_id: id.parse().unwrap(),
            name: (*name).to_owned(),
            tile: Some(format!("/test-art/c_{id}.jpg")),
            cover: Some(format!("/test-art/p_{id}.jpg")),
            hero: Some(format!("/test-art/h_{id}.jpg")),
            last_played: Some(format!("2026-12-{:02}T10:00:00Z", 28 - i.min(27))),
        })
        .collect()
}

/// The pretend console's picture. It is encoded the way a console's stream is, not the way
/// ZeroPlay encodes: 1080p with several reference frames and a larger frame buffer, so what
/// players get from it is what they'd get from a real console (Android needs it re-encoded).
pub fn picture(kbps: u32) -> String {
    format!(
        "videotestsrc is-live=true pattern=ball motion=sweep background-color=0xff102030 ! \
         video/x-raw,width=1920,height=1080,framerate=60/1 ! videoconvert ! video/x-raw,format=I420 ! \
         x264enc tune=zerolatency speed-preset=ultrafast bitrate={kbps} key-int-max=120 bframes=0 ref=4 ! \
         video/x-h264,profile=high ! h264parse config-interval=-1 ! \
         rtph264pay pt=96 mtu=1200 config-interval=-1 aggregate-mode=zero-latency ! \
         appsink name=out sync=false max-buffers=256 drop=true"
    )
}

pub fn tone() -> String {
    format!("audiotestsrc is-live=true wave=sine freq=440 volume=0.05 ! {}", crate::capture::sound_chain())
}
