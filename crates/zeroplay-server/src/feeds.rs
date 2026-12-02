//! Which stream each player gets.
//!
//! The console (or capture card) sends one stream to the server, at the console quality in the
//! server's settings. Each device picks its own quality on top of that, saved on the device. A
//! device that wants what the source sends, and doesn't need a low-delay stream, gets the
//! source's packets untouched (no added delay). Otherwise it gets the server's own encoding
//! (reencode.rs), one per quality, shared by every player that wants it and stopped when the
//! last one leaves.
//!
//! A player's feed can change while it plays (the device picks another quality, or the console
//! quality changes): the player's connection follows it without anything reconnecting, and the
//! console isn't asked to change anything.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

use tokio::sync::{broadcast, watch};
use zeroplay_xbox::session::MediaPacket;

use crate::media::Hub;
use crate::reencode::{self, Transcoder};
use crate::store::Quality;

/// The stream one player reads, and how to ask it for a key frame.
pub struct Feed {
    pub media: broadcast::Sender<MediaPacket>,
    transcoder: Option<Arc<Transcoder>>,
    hub: Arc<Hub>,
}

impl Feed {
    pub fn keyframe(&self) {
        match &self.transcoder {
            Some(t) => t.keyframe(),
            None => self.hub.request_keyframe(),
        }
    }

    /// The source's own stream, as it is.
    pub fn source(hub: &Arc<Hub>) -> Feed {
        Feed { media: hub.media.clone(), transcoder: None, hub: hub.clone() }
    }

    /// The source's own packets (with the source's timestamps).
    pub fn direct(&self) -> bool {
        self.transcoder.is_none()
    }

    pub fn same(&self, other: &Feed) -> bool {
        self.media.same_channel(&other.media)
    }
}

/// What the player needs from the source.
pub fn reencode_at(source: Quality, source_low_delay: bool, want: Quality, low_delay: bool) -> Option<Quality> {
    // A device can't get more than the source sends.
    let want = if want.rank() > source.rank() { source } else { want };
    if want != source || (low_delay && !source_low_delay) {
        Some(want)
    } else {
        None
    }
}

enum Slot {
    Running(Weak<Transcoder>),
    /// Couldn't start: don't try again for ten seconds (players get the source meanwhile).
    Failed(Instant),
}

#[derive(Default)]
pub struct Feeds {
    transcoders: tokio::sync::Mutex<HashMap<Quality, Slot>>,
    /// Each device's own quality (by its sign-in token), followed by its connections.
    devices: Mutex<HashMap<String, watch::Sender<Quality>>>,
}

impl Feeds {
    pub fn device(&self, token: &str) -> watch::Receiver<Quality> {
        self.devices
            .lock()
            .unwrap()
            .entry(token.to_owned())
            .or_insert_with(|| watch::channel(Quality::High).0)
            .subscribe()
    }

    /// A quality the device sent along when it connected: only used if the device hasn't said
    /// one yet (a player reconnecting by itself still has its first address, from before the
    /// device picked another quality).
    pub fn first_device(&self, token: &str, quality: Quality) {
        self.devices.lock().unwrap().entry(token.to_owned()).or_insert_with(|| watch::channel(quality).0);
    }

    pub fn set_device(&self, token: &str, quality: Quality) {
        let mut devices = self.devices.lock().unwrap();
        let tx = devices.entry(token.to_owned()).or_insert_with(|| watch::channel(quality).0);
        tx.send_if_modified(|q| std::mem::replace(q, quality) != quality);
    }

    /// The feed for one player. `reencode` is from `reencode_at`; `received` see reencode::start.
    pub async fn get(&self, hub: &Arc<Hub>, reencode: Option<Quality>, received: Arc<dyn Fn(u32) + Send + Sync>) -> Feed {
        let direct = || Feed::source(hub);
        let Some(quality) = reencode else { return direct() };
        let mut map = self.transcoders.lock().await;
        match map.get(&quality) {
            Some(Slot::Running(weak)) => {
                if let Some(t) = weak.upgrade() {
                    return Feed { media: t.out.clone(), transcoder: Some(t), hub: hub.clone() };
                }
            }
            Some(Slot::Failed(at)) if at.elapsed() < Duration::from_secs(10) => return direct(),
            _ => {}
        }
        let height = quality.height() as i32;
        let width = (height * 16 / 9) & !1;
        let kbps = quality.kbps();
        let input = hub.media.clone();
        let key_hub = hub.clone();
        let source_key: Arc<dyn Fn() + Send + Sync> = Arc::new(move || key_hub.request_keyframe());
        let handle = tokio::runtime::Handle::current();
        let started = tokio::task::spawn_blocking(move || {
            reencode::start(input, source_key, received, handle, width, height, 60, kbps)
        })
        .await;
        match started {
            Ok(Ok(t)) => {
                let t = Arc::new(t);
                map.insert(quality, Slot::Running(Arc::downgrade(&t)));
                Feed { media: t.out.clone(), transcoder: Some(t), hub: hub.clone() }
            }
            other => {
                let e = match other {
                    Ok(Err(e)) => format!("{e:#}"),
                    Err(e) => e.to_string(),
                    Ok(Ok(_)) => unreachable!(),
                };
                println!("[reencode] {e}; sending the source's stream as it is");
                map.insert(quality, Slot::Failed(Instant::now()));
                direct()
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use Quality::*;

    #[test]
    fn same_quality_goes_untouched() {
        assert_eq!(reencode_at(High, false, High, false), None);
        assert_eq!(reencode_at(Low, false, Low, false), None);
    }

    #[test]
    fn a_lower_quality_is_reencoded() {
        assert_eq!(reencode_at(High, false, Low, false), Some(Low));
        assert_eq!(reencode_at(High, false, Standard, false), Some(Standard));
    }

    #[test]
    fn never_more_than_the_source() {
        assert_eq!(reencode_at(Low, false, High, false), None);
        assert_eq!(reencode_at(Low, false, High, true), Some(Low));
    }

    #[test]
    fn low_delay_players_get_our_encoding_of_the_console() {
        assert_eq!(reencode_at(High, false, High, true), Some(High));
        // A capture card's picture already is.
        assert_eq!(reencode_at(High, true, High, true), None);
        assert_eq!(reencode_at(High, true, Low, true), Some(Low));
    }
}
