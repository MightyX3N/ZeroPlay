//! The Android players' own stream.
//!
//! Android's hardware decoders hold pictures back unless the stream is built for low delay:
//! one reference frame, no B-frames, small frames, and a header that says "hold back at most one
//! picture" (Moonlight's decoder errata list this for Tegra, MediaTek, Exynos and others). The
//! console's own stream isn't built that way and can't be changed, so for Android players the
//! server decodes it and encodes it again the way Sunshine does for Moonlight: on the graphics
//! chip when there is one, with the same settings as the capture card's encoder
//! (capture::video_chain: CBR, one-frame buffer, one reference frame, no B-frames).
//!
//! Other players (browsers, desktop, iPhone) keep getting the console's stream untouched. With a
//! capture card the picture is already ZeroPlay's own encoding, so Android gets that directly.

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
    running: capture::Running,
    /// The re-encoded picture (and the console's sound, passed through).
    pub out: broadcast::Sender<MediaPacket>,
    feed: tokio::task::JoinHandle<()>,
    last_key: Mutex<Option<Instant>>,
}

impl Transcoder {
    /// A new key frame from our own encoder (a player joined or lost packets), at most every
    /// half second.
    pub fn keyframe(&self) {
        let mut last = self.last_key.lock().unwrap();
        if last.is_some_and(|at| at.elapsed() < Duration::from_millis(500)) {
            return;
        }
        *last = Some(Instant::now());
        self.running.keyframe();
    }
}

impl Drop for Transcoder {
    fn drop(&mut self) {
        self.feed.abort();
    }
}

fn has(element: &str) -> bool {
    gst::ElementFactory::find(element).is_some()
}

/// Starts re-encoding `input` (the console's packets). `source_key` asks the console for a key
/// frame, which the decoder needs to begin and after a loss. Blocks until the first packet
/// comes out (up to 8 seconds), so call it off the async threads.
pub fn start(
    input: broadcast::Sender<MediaPacket>,
    source_key: Arc<dyn Fn() + Send + Sync>,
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
        let started = move |pipeline: &gst::Pipeline| {
            let Some(src) = pipeline.by_name("in").and_then(|e| e.downcast::<gst_app::AppSrc>().ok()) else {
                return;
            };
            let mut rx = input2.subscribe();
            key2();
            let task = handle2.spawn(async move {
                loop {
                    match rx.recv().await {
                        Ok(MediaPacket::Video(packet)) => {
                            if let Ok(bytes) = packet.marshal() {
                                if src.push_buffer(gst::Buffer::from_slice(bytes.to_vec())).is_err() {
                                    return;
                                }
                            }
                        }
                        // The sound is the console's, as for every other player.
                        Ok(audio @ MediaPacket::Audio(_)) => {
                            let _ = out2.send(audio);
                        }
                        // Lost packets: the decoder needs a new key frame from the console.
                        Err(broadcast::error::RecvError::Lagged(_)) => key2(),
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
                println!("[android] re-encoding for Android on the {} at {width}x{height} {fps} fps, {kbps} kbit/s", encoder.name());
                return Ok(Transcoder { running, out, feed, last_key: Mutex::new(None) });
            }
            Err(e) => {
                if let Some(task) = feed_slot.lock().unwrap().take() {
                    task.abort();
                }
                println!("[android] the {} could not re-encode: {e:#}", encoder.name());
                errors.push(format!("{}: {e:#}", encoder.name()));
            }
        }
    }
    bail!("could not re-encode for Android ({})", errors.join("; "))
}
