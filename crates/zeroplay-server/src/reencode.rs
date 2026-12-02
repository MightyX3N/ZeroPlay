//! The server's own encoding of the picture, for players that need something other than the
//! source's stream: another quality than the console sends (each device picks its own, see
//! feeds.rs), or a stream built for low delay (Android).
//!
//! Android's hardware decoders hold pictures back unless the stream is built for low delay:
//! one reference frame, no B-frames, small frames, and a header that says "hold back at most one
//! picture" (Moonlight's decoder errata list this for Tegra, MediaTek, Exynos and others). The
//! console's own stream isn't built that way and can't be changed, so the server decodes it and
//! encodes it again the way Sunshine does for Moonlight: on the graphics chip when there is one,
//! with the same settings as the capture card's encoder (capture::video_chain: CBR, one-frame
//! buffer, one reference frame, no B-frames, key frames only when a player asks).
//!
//! When a packet from the source goes missing, the decoder would turn the frames after it into
//! smeared pictures and the encoder would pass them on faithfully. So after a gap nothing is
//! decoded until the source's next key frame (asked for at once); the players see the last good
//! picture for those few frames instead of a broken one, as Moonlight does.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::{bail, Result};
use gstreamer as gst;
use gstreamer::prelude::*;
use gstreamer_app as gst_app;
use rtc::shared::marshal::Marshal;
use tokio::sync::broadcast;
use zeroplay_xbox::session::MediaPacket;

use crate::capture::{self, Encoder};

pub struct Transcoder {
    running: Arc<capture::Running>,
    /// The re-encoded picture (and the source's sound, passed through).
    pub out: broadcast::Sender<MediaPacket>,
    feed: tokio::task::JoinHandle<()>,
    last_key: Arc<Mutex<(Option<Instant>, bool)>>,
    label: String,
}

impl Transcoder {
    /// A new key frame from our own encoder (a player joined or lost packets), at most every
    /// quarter second; a request inside that time is sent when it ends, not dropped.
    pub fn keyframe(&self) {
        const GAP: Duration = Duration::from_millis(250);
        let wait = {
            let mut last = self.last_key.lock().unwrap();
            match last.0 {
                Some(at) if at.elapsed() < GAP => {
                    if last.1 {
                        return; // already coming
                    }
                    last.1 = true;
                    GAP - at.elapsed()
                }
                _ => {
                    last.0 = Some(Instant::now());
                    self.running.keyframe();
                    return;
                }
            }
        };
        let (running, last) = (Arc::downgrade(&self.running), self.last_key.clone());
        let Ok(handle) = tokio::runtime::Handle::try_current() else { return };
        handle.spawn(async move {
            tokio::time::sleep(wait).await;
            let Some(running) = running.upgrade() else { return };
            *last.lock().unwrap() = (Some(Instant::now()), false);
            running.keyframe();
        });
    }
}

impl Drop for Transcoder {
    fn drop(&mut self) {
        self.feed.abort();
        println!("[reencode] {}: no players left, stopped", self.label);
    }
}

fn has(element: &str) -> bool {
    gst::ElementFactory::find(element).is_some()
}

/// Does this H.264 RTP packet start a key frame (an SPS, or the first piece of an IDR picture)?
pub fn starts_keyframe(payload: &[u8]) -> bool {
    let Some(&first) = payload.first() else { return false };
    match first & 0x1f {
        5 | 7 => true,
        // STAP-A: several NAL units, each after a two-byte size.
        24 => {
            let mut i = 1;
            while i + 2 < payload.len() {
                let size = u16::from_be_bytes([payload[i], payload[i + 1]]) as usize;
                if let Some(&nal) = payload.get(i + 2) {
                    if matches!(nal & 0x1f, 5 | 7) {
                        return true;
                    }
                }
                i += 2 + size;
            }
            false
        }
        // FU-A: the start of a fragmented NAL unit.
        28 => payload.get(1).is_some_and(|h| h & 0x80 != 0 && h & 0x1f == 5),
        _ => false,
    }
}

/// Decides which source packets go to the decoder: after a gap in the sequence numbers, none
/// until the next key frame. If the key frame doesn't come within a second, decoding goes on
/// anyway (a smeared picture beats a frozen one).
pub struct Gate {
    last_seq: Option<u16>,
    waiting_since: Option<Instant>,
    pub gaps: u64,
}

pub enum Verdict {
    Pass,
    /// A gap was found: ask the source for a key frame.
    GapAskKey,
    Hold,
}

impl Gate {
    pub fn new() -> Self {
        Gate { last_seq: None, waiting_since: None, gaps: 0 }
    }

    pub fn check(&mut self, seq: u16, payload: &[u8], now: Instant) -> Verdict {
        let gap = match self.last_seq {
            None => false,
            Some(last) => {
                let step = seq.wrapping_sub(last);
                if step == 0 || step > u16::MAX - 3000 {
                    // A repeat or a late packet: the decoder has moved on.
                    return Verdict::Hold;
                }
                // A big jump either way is a new stream (a reconnect), which starts with a key
                // frame.
                step != 1 && step < 3000
            }
        };
        self.last_seq = Some(seq);
        let key = starts_keyframe(payload);
        if gap {
            self.gaps += 1;
            if !key {
                self.waiting_since = Some(now);
                return Verdict::GapAskKey;
            }
        }
        match self.waiting_since {
            Some(_) if key => {
                self.waiting_since = None;
                Verdict::Pass
            }
            Some(since) if now.duration_since(since) < Duration::from_secs(1) => Verdict::Hold,
            Some(_) => {
                self.waiting_since = None;
                Verdict::Pass
            }
            None => Verdict::Pass,
        }
    }
}

/// Starts re-encoding `input` (the source's packets). `source_key` asks the source for a key
/// frame, which the decoder needs to begin and after a loss. `received` is told the timestamp of
/// each whole source frame taken in: the server is the console's client here, and the console
/// tunes its stream by when its frames arrive. Blocks until the first packet comes out (up to
/// 8 seconds), so call it off the async threads.
pub fn start(
    input: broadcast::Sender<MediaPacket>,
    source_key: Arc<dyn Fn() + Send + Sync>,
    received: Arc<dyn Fn(u32) + Send + Sync>,
    handle: tokio::runtime::Handle,
    width: i32,
    height: i32,
    fps: u32,
    kbps: u32,
) -> Result<Transcoder> {
    // Decoder and encoder on the same side: the graphics chip's decoder hands its pictures to its
    // encoder without copying; the processor pair is the fallback.
    let mut pairs: Vec<(&str, Encoder)> = Vec::new();
    if has("vah264dec") && has("vah264lpenc") {
        pairs.push(("vah264dec", Encoder::GpuLowPower));
    }
    if has("vah264dec") && has("vah264enc") {
        pairs.push(("vah264dec", Encoder::Gpu));
    }
    if has("avdec_h264") && has("x264enc") {
        pairs.push(("avdec_h264", Encoder::Cpu));
    }
    if pairs.is_empty() {
        bail!("no H.264 decoder and encoder pair (vah264dec + vah264enc, or avdec_h264 + x264enc)");
    }
    let label = format!("{width}x{height} {fps} fps, {kbps} kbit/s");
    let mut errors = Vec::new();
    for (decoder, encoder) in pairs {
        let (out, _) = broadcast::channel(4096);
        let description = format!(
            "appsrc name=in is-live=true format=time do-timestamp=true \
             caps=application/x-rtp,media=video,clock-rate=90000,encoding-name=H264,payload=96 ! \
             rtph264depay ! h264parse ! {decoder} ! {}",
            capture::video_chain(None, encoder, width, height, fps, kbps)
        );
        let feed_slot: Arc<Mutex<Option<tokio::task::JoinHandle<()>>>> = Arc::default();
        let slot = feed_slot.clone();
        let (input2, out2, key2, handle2) = (input.clone(), out.clone(), source_key.clone(), handle.clone());
        let received2 = received.clone();
        let started = move |pipeline: &gst::Pipeline| {
            let Some(src) = pipeline.by_name("in").and_then(|e| e.downcast::<gst_app::AppSrc>().ok()) else {
                return;
            };
            let mut rx = input2.subscribe();
            key2();
            let task = handle2.spawn(async move {
                let mut gate = Gate::new();
                loop {
                    match rx.recv().await {
                        Ok(MediaPacket::Video(packet)) => {
                            match gate.check(packet.header.sequence_number, &packet.payload, Instant::now()) {
                                Verdict::Pass => {}
                                Verdict::GapAskKey => {
                                    key2();
                                    continue;
                                }
                                Verdict::Hold => continue,
                            }
                            if packet.header.marker {
                                received2(packet.header.timestamp);
                            }
                            if let Ok(bytes) = packet.marshal() {
                                if src.push_buffer(gst::Buffer::from_slice(bytes.to_vec())).is_err() {
                                    return;
                                }
                            }
                        }
                        // The sound is the source's, as for every other player.
                        Ok(audio @ MediaPacket::Audio(_)) => {
                            let _ = out2.send(audio);
                        }
                        // We fell behind and lost packets: the next ones show as a gap.
                        Err(broadcast::error::RecvError::Lagged(_)) => {}
                        Err(broadcast::error::RecvError::Closed) => return,
                    }
                }
            });
            *slot.lock().unwrap() = Some(task);
        };
        match capture::run_with(&description, true, out.clone(), started) {
            Ok(running) => {
                let feed = feed_slot.lock().unwrap().take();
                let Some(feed) = feed else {
                    errors.push(format!("{}: no input", encoder.name()));
                    continue;
                };
                let label = format!("{label} on the {}", encoder.name());
                println!("[reencode] started: {label}");
                return Ok(Transcoder { running: Arc::new(running), out, feed, last_key: Arc::default(), label });
            }
            Err(e) => {
                if let Some(task) = feed_slot.lock().unwrap().take() {
                    task.abort();
                }
                println!("[reencode] the {} could not re-encode: {e:#}", encoder.name());
                errors.push(format!("{}: {e:#}", encoder.name()));
            }
        }
    }
    bail!("could not re-encode ({})", errors.join("; "))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_key_frames_in_every_packet_form() {
        assert!(starts_keyframe(&[0x67, 1, 2])); // SPS
        assert!(starts_keyframe(&[0x65, 1])); // IDR
        assert!(!starts_keyframe(&[0x41, 1])); // P slice
        assert!(starts_keyframe(&[0x78, 0, 2, 0x67, 1, 0, 1, 0x68])); // STAP-A with SPS
        assert!(starts_keyframe(&[0x7c, 0x85, 9])); // FU-A start of IDR
        assert!(!starts_keyframe(&[0x7c, 0x05, 9])); // FU-A middle of IDR
        assert!(!starts_keyframe(&[0x7c, 0x81, 9])); // FU-A start of P slice
    }

    #[test]
    fn holds_after_a_gap_until_the_key_frame() {
        let mut g = Gate::new();
        let t = Instant::now();
        assert!(matches!(g.check(10, &[0x41], t), Verdict::Pass));
        assert!(matches!(g.check(11, &[0x41], t), Verdict::Pass));
        // 12 lost.
        assert!(matches!(g.check(13, &[0x41], t), Verdict::GapAskKey));
        assert!(matches!(g.check(14, &[0x41], t), Verdict::Hold));
        assert!(matches!(g.check(15, &[0x67], t), Verdict::Pass));
        assert!(matches!(g.check(16, &[0x41], t), Verdict::Pass));
        assert_eq!(g.gaps, 1);
    }

    #[test]
    fn goes_on_if_the_key_frame_never_comes() {
        let mut g = Gate::new();
        let t = Instant::now();
        g.check(1, &[0x41], t);
        assert!(matches!(g.check(3, &[0x41], t), Verdict::GapAskKey));
        assert!(matches!(g.check(4, &[0x41], t + Duration::from_millis(500)), Verdict::Hold));
        assert!(matches!(g.check(5, &[0x41], t + Duration::from_millis(1100)), Verdict::Pass));
    }

    #[test]
    fn a_new_stream_is_not_a_gap() {
        let mut g = Gate::new();
        let t = Instant::now();
        g.check(100, &[0x41], t);
        assert!(matches!(g.check(40000, &[0x67], t), Verdict::Pass));
    }
}
