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
//! When a packet from the source goes missing the source is asked for a fresh key frame at once,
//! and decoding goes on meanwhile (never holding the picture: in 0.4.3 it waited for that key
//! frame, and with a real console that froze the picture again and again).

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
                let mut last_seq: Option<u16> = None;
                loop {
                    match rx.recv().await {
                        Ok(MediaPacket::Video(packet)) => {
                            let seq = packet.header.sequence_number;
                            // A packet went missing: ask for a fresh picture (the request is
                            // limited to a few a second), and keep decoding.
                            if last_seq.is_some_and(|last| {
                                let step = seq.wrapping_sub(last);
                                step > 1 && step < 3000
                            }) {
                                key2();
                            }
                            last_seq = Some(seq);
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
