//! Where the picture and sound meet the players.
//!
//! Whatever is the source (the console's own stream, or a capture card),
//! its RTP packets go into one broadcast channel. Every player's connection
//! (WebRTC for browsers and desktop, the frame socket for the Android
//! player) reads from it.

use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use tokio::sync::broadcast;
use zeroplay_xbox::session::MediaPacket;

pub struct Hub {
    /// Every video and audio packet of the current source.
    pub media: broadcast::Sender<MediaPacket>,
    /// Free UDP ports for WebRTC players.
    ports: Mutex<Vec<u16>>,
    /// Asks the current source for a new key frame.
    keyframe: OnceLock<Box<dyn Fn() + Send + Sync>>,
    last_request: Mutex<Option<Instant>>,
}

impl Hub {
    pub fn new(ports: Vec<u16>) -> Self {
        // Big enough for a few key frames: a slow reader drops the oldest
        // packets instead of holding everyone back.
        let (media, _) = broadcast::channel(4096);
        Hub {
            media,
            ports: Mutex::new(ports),
            keyframe: OnceLock::new(),
            last_request: Mutex::new(None),
        }
    }

    /// Who to ask for key frames (set once, when the server starts).
    pub fn on_keyframe(&self, ask: impl Fn() + Send + Sync + 'static) {
        let _ = self.keyframe.set(Box::new(ask));
    }

    /// A player needs a full picture (it joined, or lost packets). At most
    /// once every half second: every player that lost the same packet asks.
    pub fn request_keyframe(&self) {
        {
            let mut last = self.last_request.lock().unwrap();
            if last.is_some_and(|at| at.elapsed() < Duration::from_millis(500)) {
                return;
            }
            *last = Some(Instant::now());
        }
        if let Some(ask) = self.keyframe.get() {
            ask();
        }
    }

    pub fn take_port(&self) -> Option<u16> {
        self.ports.lock().unwrap().pop()
    }

    pub fn return_port(&self, port: u16) {
        self.ports.lock().unwrap().push(port);
    }
}
