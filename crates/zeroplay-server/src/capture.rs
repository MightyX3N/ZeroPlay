//! A capture card as the picture: GStreamer, inside the server.
//!
//! Built for low delay:
//! - The card's mode is picked for smoothness: the frame rate asked for (60
//!   by default) at the stream's size, uncompressed if the card can.
//! - A leaky one-frame queue sits in front of the encoder. When the encoder is
//!   briefly busy, the older frame is thrown away instead of every later frame
//!   waiting behind it (ffmpeg makes the card wait instead, and that delay
//!   stays for good).
//! - The encoder's buffer holds about one frame, with no B-frames, so a big
//!   frame never piles up seconds of data.
//! - A player that lost a packet gets a new key frame straight away (the
//!   encoder is asked through GStreamer), not only at the next interval.
//! - Packets go from the encoder to the players without leaving the process.

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{anyhow, bail, Context, Result};
use gstreamer as gst;
use gstreamer::prelude::*;
use gstreamer_app as gst_app;
use serde::Serialize;
use tokio::sync::broadcast;
use zeroplay_xbox::session::MediaPacket;

use crate::store::Quality;

/// A capture card the server can see.
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Card {
    pub path: String,
    pub name: String,
    /// What it offers, for the settings screen ("1920x1080 60 fps NV12", ...).
    pub modes: Vec<String>,
}

/// A sound card (ALSA).
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct SoundCard {
    /// ALSA card id ("Capture").
    pub id: String,
    pub name: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Mode {
    /// "video/x-raw" or "image/jpeg".
    pub media: String,
    /// NV12, YUY2, ... (raw only).
    pub format: Option<String>,
    pub width: i32,
    pub height: i32,
    /// Frames a second as a fraction.
    pub fps: (i32, i32),
}

impl Mode {
    fn rate(&self) -> f64 {
        self.fps.0 as f64 / self.fps.1.max(1) as f64
    }

    pub fn describe(&self) -> String {
        format!(
            "{}x{} {:.0} fps {}",
            self.width,
            self.height,
            self.rate(),
            self.format.as_deref().unwrap_or("MJPEG")
        )
    }

    fn caps(&self) -> String {
        let mut c = format!(
            "{},width={},height={},framerate={}/{}",
            self.media, self.width, self.height, self.fps.0, self.fps.1
        );
        if let Some(f) = &self.format {
            c.push_str(&format!(",format={f}"));
        }
        c
    }
}

pub fn init() -> Result<()> {
    gst::init().context("GStreamer could not start")
}

fn fractions(s: &gst::StructureRef, field: &str) -> Vec<(i32, i32)> {
    if let Ok(f) = s.get::<gst::Fraction>(field) {
        return vec![(f.numer(), f.denom())];
    }
    if let Ok(list) = s.get::<gst::List>(field) {
        return list
            .iter()
            .filter_map(|v| v.get::<gst::Fraction>().ok())
            .map(|f| (f.numer(), f.denom()))
            .collect();
    }
    if let Ok(range) = s.get::<gst::FractionRange>(field) {
        // Offer the common rates inside the range.
        let (min, max) = (range.min(), range.max());
        let lo = min.numer() as f64 / min.denom().max(1) as f64;
        let hi = max.numer() as f64 / max.denom().max(1) as f64;
        return [120, 60, 50, 30]
            .into_iter()
            .filter(|r| (*r as f64) >= lo && (*r as f64) <= hi)
            .map(|r| (r, 1))
            .collect();
    }
    Vec::new()
}

fn ints(s: &gst::StructureRef, field: &str) -> Vec<i32> {
    if let Ok(v) = s.get::<i32>(field) {
        return vec![v];
    }
    if let Ok(list) = s.get::<gst::List>(field) {
        return list.iter().filter_map(|v| v.get::<i32>().ok()).collect();
    }
    Vec::new()
}

/// Every mode in a card's caps.
pub fn modes_of(caps: &gst::CapsRef) -> Vec<Mode> {
    let mut out = Vec::new();
    for s in caps.iter() {
        let media = s.name().to_string();
        if media != "video/x-raw" && media != "image/jpeg" {
            continue;
        }
        let formats: Vec<Option<String>> = if media == "video/x-raw" {
            if let Ok(f) = s.get::<String>("format") {
                vec![Some(f)]
            } else if let Ok(list) = s.get::<gst::List>("format") {
                list.iter().filter_map(|v| v.get::<String>().ok()).map(Some).collect()
            } else {
                continue;
            }
        } else {
            vec![None]
        };
        for format in &formats {
            for width in ints(s, "width") {
                for height in ints(s, "height") {
                    for fps in fractions(s, "framerate") {
                        let m = Mode {
                            media: media.clone(),
                            format: format.clone(),
                            width,
                            height,
                            fps,
                        };
                        if !out.contains(&m) {
                            out.push(m);
                        }
                    }
                }
            }
        }
    }
    out
}

/// The best mode for the stream: as close to the wanted frame rate as the
/// card has (never more than it: 120 would only double the work), at the
/// stream's size or the next size up, uncompressed when the card can.
pub fn choose_mode(modes: &[Mode], height: u32, fps: u32) -> Option<Mode> {
    let height = height as i32;
    let fps = fps as f64;
    let format_rank = |m: &Mode| match m.format.as_deref() {
        Some("NV12") => 3,
        Some("YUY2") | Some("UYVY") | Some("I420") => 2,
        Some(_) => 1,
        None => 0, // MJPEG has to be decoded first
    };
    modes
        .iter()
        .filter(|m| m.height >= 480)
        .max_by(|a, b| {
            let key = |m: &Mode| {
                let rate = m.rate();
                // Closest to the wanted rate without going over (within 1 fps).
                let rate_score = if rate <= fps + 1.0 { -(fps - rate).abs() } else { -1000.0 - rate };
                // Exactly the stream's height is best; bigger is next (scaled
                // down); smaller is last.
                let size_score = if m.height == height {
                    0
                } else if m.height > height {
                    -(m.height - height)
                } else {
                    -100_000 + m.height
                };
                ((rate_score * 10.0) as i64, size_score, format_rank(m))
            };
            key(a).cmp(&key(b))
        })
        .cloned()
}

/// A V4L2 capture node as the card itself reports it.
struct Node {
    path: String,
    name: String,
    modes: Vec<Mode>,
}

/// The /dev/video* nodes, read straight from the kernel (/sys/class/video4linux) and asked for
/// their modes by opening them, as ffmpeg and v4l2-ctl do. GStreamer's device monitor is not used:
/// it relies on udev's database, which a Docker container usually doesn't have, and then finds no
/// cards at all (https://gitlab.freedesktop.org/gstreamer/gst-plugins-base/-/issues/888).
/// Nodes that give no picture modes (metadata nodes, outputs) are left out.
fn nodes() -> Vec<Node> {
    let mut names: Vec<String> = std::fs::read_dir("/sys/class/video4linux")
        .map(|d| d.flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect())
        .unwrap_or_default();
    names.retain(|n| n.starts_with("video"));
    names.sort_by_key(|n| n.trim_start_matches("video").parse::<u32>().unwrap_or(u32::MAX));
    names
        .into_iter()
        .filter_map(|node| {
            let path = format!("/dev/{node}");
            let modes = probe_modes(&path);
            if modes.is_empty() {
                return None;
            }
            let name = std::fs::read_to_string(format!("/sys/class/video4linux/{node}/name"))
                .map(|n| n.trim().to_owned())
                .unwrap_or_else(|_| node.clone());
            Some(Node { path, name, modes })
        })
        .collect()
}

/// Opens one node and returns every mode it offers (what v4l2src reads from the driver).
fn probe_modes(path: &str) -> Vec<Mode> {
    let Ok(src) = gst::ElementFactory::make("v4l2src").property("device", path).build() else {
        return Vec::new();
    };
    if src.set_state(gst::State::Ready).is_err() {
        let _ = src.set_state(gst::State::Null);
        return Vec::new();
    }
    let modes = src
        .static_pad("src")
        .map(|pad| pad.query_caps(None))
        .map(|caps| modes_of(&caps))
        .unwrap_or_default();
    let _ = src.set_state(gst::State::Null);
    modes
}

/// The capture cards (and cameras) the server can see.
pub fn cards() -> Vec<Card> {
    nodes()
        .into_iter()
        .map(|n| Card {
            path: n.path,
            name: n.name,
            modes: n.modes.iter().map(Mode::describe).collect(),
        })
        .collect()
}

fn card_modes(path: &str) -> Vec<Mode> {
    probe_modes(path)
}

/// ALSA sound cards from /proc/asound/cards.
pub fn sound_cards() -> Vec<SoundCard> {
    let text = std::fs::read_to_string("/proc/asound/cards").unwrap_or_default();
    parse_asound_cards(&text)
}

fn parse_asound_cards(text: &str) -> Vec<SoundCard> {
    // " 1 [Capture        ]: USB-Audio - JVA14-Capture"
    text.lines()
        .filter_map(|line| {
            let open = line.find('[')?;
            let close = line.find(']')?;
            let id = line[open + 1..close].trim().to_owned();
            let name = line[close + 1..]
                .split_once(" - ")
                .map(|(_, n)| n.trim().to_owned())
                .unwrap_or_else(|| id.clone());
            if id.is_empty() {
                return None;
            }
            Some(SoundCard { id, name })
        })
        .collect()
}

/// The sound card that is part of the same USB device as a capture card.
pub fn sound_of_card(video_path: &str) -> Option<SoundCard> {
    let node = video_path.strip_prefix("/dev/")?;
    let usb = |class: &str| -> Option<std::path::PathBuf> {
        let dev = std::fs::canonicalize(format!("/sys/class/{class}/device")).ok()?;
        // The USB device holds the interfaces: go up from the interface.
        dev.parent().map(|p| p.to_path_buf())
    };
    let video_usb = usb(&format!("video4linux/{node}"))?;
    for entry in std::fs::read_dir("/sys/class/sound").ok()?.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.starts_with("card") {
            continue;
        }
        if usb(&format!("sound/{name}")).as_ref() == Some(&video_usb) {
            let number: usize = name.trim_start_matches("card").parse().ok()?;
            let id = std::fs::read_to_string(format!("/sys/class/sound/{name}/id")).ok()?;
            let id = id.trim().to_owned();
            let cards = sound_cards();
            return cards
                .into_iter()
                .find(|c| c.id == id)
                .or(Some(SoundCard { id: id.clone(), name: format!("card {number}") }));
        }
    }
    None
}

fn has(element: &str) -> bool {
    gst::ElementFactory::find(element).is_some()
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Encoder {
    /// The graphics chip (VA-API), low-power mode first where it exists.
    GpuLowPower,
    Gpu,
    /// The processor (x264).
    Cpu,
}

impl Encoder {
    pub fn name(self) -> &'static str {
        match self {
            Encoder::GpuLowPower | Encoder::Gpu => "graphics chip",
            Encoder::Cpu => "processor",
        }
    }
}

/// The video part of the pipeline, after the source.
pub fn video_chain(mode: Option<&Mode>, encoder: Encoder, width: i32, height: i32, fps: u32, kbps: u32) -> String {
    let decode = match mode {
        Some(m) if m.format.is_none() => "jpegparse ! jpegdec ! ",
        _ => "",
    };
    // One frame of buffer: at 60 fps and 20 Mbit/s, about 333 kbit.
    let frame_kbits = (kbps / fps.max(1)).max(50);
    // Key frames only when a player asks for one (it joined, or lost packets), as Sunshine does:
    // with a one-frame buffer a key frame has to be squeezed into the size of an ordinary frame,
    // so a timed one every few seconds would blur the picture each time. 1024 is the longest the
    // graphics chip's encoder allows.
    let gop = 1024;
    let leaky = "queue leaky=downstream max-size-buffers=1 max-size-bytes=0 max-size-time=0";
    let encode = match encoder {
        Encoder::GpuLowPower | Encoder::Gpu => format!(
            "vapostproc ! video/x-raw(memory:VAMemory),format=NV12,width={width},height={height} ! \
             {} rate-control=cbr bitrate={kbps} cpb-size={frame_kbits} key-int-max={gop} b-frames=0 ref-frames=1 target-usage=4 ! \
             video/x-h264,profile=main",
            if encoder == Encoder::GpuLowPower { "vah264lpenc" } else { "vah264enc" }
        ),
        Encoder::Cpu => format!(
            "videoconvert ! videoscale ! video/x-raw,format=I420,width={width},height={height} ! \
             x264enc tune=zerolatency speed-preset={} bitrate={kbps} vbv-buf-capacity={} key-int-max={gop} bframes=0 ref=1 sliced-threads=true ! \
             video/x-h264,profile=main",
            if (width as u64) * (height as u64) * (fps as u64) > 1280 * 720 * 60 { "ultrafast" } else { "superfast" },
            (1000 / fps.max(1)).max(1),
        ),
    };
    format!(
        "{decode}{leaky} ! {encode} ! h264parse config-interval=-1 ! \
         rtph264pay pt=96 mtu=1200 config-interval=-1 aggregate-mode=zero-latency ! \
         appsink name=out sync=false max-buffers=256 drop=true"
    )
}

pub fn sound_chain() -> &'static str {
    "queue leaky=downstream max-size-buffers=4 max-size-bytes=0 max-size-time=0 ! audioconvert ! \
     audioresample ! audio/x-raw,rate=48000,channels=2 ! \
     opusenc bitrate=160000 frame-size=10 ! rtpopuspay pt=111 ! \
     appsink name=out sync=false max-buffers=256 drop=true"
}

/// A running pipeline whose packets go to the players.
pub struct Running {
    pipeline: gst::Pipeline,
    sink: gst_app::AppSink,
    /// Whole video frames sent so far.
    #[allow(dead_code)]
    pub frames: Arc<AtomicU32>,
}

impl Running {
    pub fn keyframe(&self) {
        let event = gstreamer_video::UpstreamForceKeyUnitEvent::builder()
            .all_headers(true)
            .build();
        self.sink.send_event(event);
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.pipeline.set_state(gst::State::Null);
    }
}

/// Starts a pipeline and waits until its first packet (or its error).
pub fn run(description: &str, video: bool, media: broadcast::Sender<MediaPacket>) -> Result<Running> {
    run_with(description, video, media, |_| {})
}

/// [run], with `started` called once the pipeline plays and before waiting for its first packet
/// (for pipelines whose input has to be fed, like the Android transcoder's).
pub fn run_with(
    description: &str,
    video: bool,
    media: broadcast::Sender<MediaPacket>,
    started: impl FnOnce(&gst::Pipeline),
) -> Result<Running> {
    let pipeline = gst::parse::launch(description)
        .map_err(|e| anyhow!("{e}"))?
        .downcast::<gst::Pipeline>()
        .map_err(|_| anyhow!("not a pipeline"))?;
    let sink = pipeline
        .by_name("out")
        .context("no output")?
        .downcast::<gst_app::AppSink>()
        .map_err(|_| anyhow!("output is not an appsink"))?;
    let frames = Arc::new(AtomicU32::new(0));
    let (first_tx, first_rx) = std::sync::mpsc::channel::<()>();
    {
        let frames = frames.clone();
        let first = std::sync::Mutex::new(Some(first_tx));
        sink.set_callbacks(
            gst_app::AppSinkCallbacks::builder()
                .new_sample(move |s| {
                    let sample = s.pull_sample().map_err(|_| gst::FlowError::Eos)?;
                    let buffer = sample.buffer().ok_or(gst::FlowError::Error)?;
                    let map = buffer.map_readable().map_err(|_| gst::FlowError::Error)?;
                    let mut bytes: &[u8] = map.as_slice();
                    use rtc::shared::marshal::Unmarshal;
                    if let Ok(mut packet) = rtc::rtp::Packet::unmarshal(&mut bytes) {
                        if video {
                            // Every player's decoder shows pictures at once (see zeroplay_xbox::sps).
                            if let Some(fixed) = zeroplay_xbox::sps::fix_rtp_payload(&packet.payload) {
                                packet.payload = fixed;
                            }
                        }
                        if packet.header.marker && video {
                            frames.fetch_add(1, Ordering::Relaxed);
                        }
                        let _ = media.send(if video {
                            MediaPacket::Video(packet)
                        } else {
                            MediaPacket::Audio(packet)
                        });
                        if let Some(tx) = first.lock().unwrap().take() {
                            let _ = tx.send(());
                        }
                    }
                    Ok(gst::FlowSuccess::Ok)
                })
                .build(),
        );
    }
    pipeline
        .set_state(gst::State::Playing)
        .map_err(|_| anyhow!("the pipeline would not start"))?;
    started(&pipeline);
    let bus = pipeline.bus().context("no bus")?;
    let deadline = Instant::now() + Duration::from_secs(8);
    loop {
        if first_rx.try_recv().is_ok() {
            break;
        }
        if Instant::now() > deadline {
            let _ = pipeline.set_state(gst::State::Null);
            bail!("no packets within 8 seconds");
        }
        if let Some(msg) = bus.timed_pop_filtered(
            gst::ClockTime::from_mseconds(50),
            &[gst::MessageType::Error, gst::MessageType::Eos],
        ) {
            let text = match msg.view() {
                gst::MessageView::Error(e) => format!("{} ({:?})", e.error(), e.debug()),
                _ => "the source ended".to_owned(),
            };
            let _ = pipeline.set_state(gst::State::Null);
            bail!("{text}");
        }
    }
    Ok(Running { pipeline, sink, frames })
}

/// The capture card as a running picture (and sound).
pub struct Capture {
    pub video: Running,
    /// Kept so the sound pipeline runs as long as the picture.
    #[allow(dead_code)]
    pub sound: Option<Running>,
    pub encoder: Encoder,
    pub mode: Option<Mode>,
    /// Why there is no sound, when there is none.
    pub sound_error: Option<String>,
}

pub fn start(
    device: &str,
    audio: Option<&str>,
    quality: Quality,
    fps: u32,
    media: broadcast::Sender<MediaPacket>,
) -> Result<Capture> {
    let modes = card_modes(device);
    if modes.is_empty() {
        bail!("{device} is not there or offers no picture (is it plugged in, and is /dev shared with the container?)");
    }
    let mode = choose_mode(&modes, quality.height(), fps)
        .context("the card offers no usable mode")?;
    let height = (quality.height() as i32).min(mode.height);
    let width = (height * 16 / 9) & !1;
    let rate = (mode.fps.0 as f64 / mode.fps.1.max(1) as f64).round() as u32;
    let kbps = quality.kbps() * rate.max(30) / 60;
    println!(
        "[capture] {device}: offers {}; using {}",
        modes.iter().map(Mode::describe).collect::<Vec<_>>().join(", "),
        mode.describe()
    );
    let source = format!(
        "v4l2src device={device} do-timestamp=true ! {} ! ",
        mode.caps()
    );
    let mut encoders = Vec::new();
    if has("vah264lpenc") {
        encoders.push(Encoder::GpuLowPower);
    }
    if has("vah264enc") {
        encoders.push(Encoder::Gpu);
    }
    encoders.push(Encoder::Cpu);
    let mut errors = Vec::new();
    for encoder in encoders {
        let description = source.clone() + &video_chain(Some(&mode), encoder, width, height, rate, kbps);
        match run(&description, true, media.clone()) {
            Ok(video) => {
                println!("[capture] running at {width}x{height} {rate} fps, {kbps} kbit/s, on the {}", encoder.name());
                let (sound, sound_error) = match start_sound(device, audio, media) {
                    Ok(s) => (Some(s), None),
                    Err(e) => {
                        println!("[capture] no sound: {e:#}");
                        (None, Some(format!("{e:#}")))
                    }
                };
                return Ok(Capture {
                    video,
                    sound,
                    encoder,
                    mode: Some(mode),
                    sound_error,
                });
            }
            Err(e) => {
                println!("[capture] the {} could not encode: {e:#}", encoder.name());
                errors.push(format!("{}: {e:#}", encoder.name()));
            }
        }
    }
    bail!("could not start the capture card ({})", errors.join("; "))
}

fn start_sound(device: &str, audio: Option<&str>, media: broadcast::Sender<MediaPacket>) -> Result<Running> {
    let card = match audio {
        Some(id) => id.to_owned(),
        None => sound_of_card(device)
            .map(|c| c.id)
            .context("the capture card has no sound of its own; pick a sound card in Settings")?,
    };
    let description = format!(
        "alsasrc device=plughw:CARD={card} buffer-time=20000 latency-time=10000 ! {}",
        sound_chain()
    );
    run(&description, false, media)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mode(format: Option<&str>, w: i32, h: i32, fps: i32) -> Mode {
        Mode {
            media: if format.is_some() { "video/x-raw" } else { "image/jpeg" }.to_owned(),
            format: format.map(str::to_owned),
            width: w,
            height: h,
            fps: (fps, 1),
        }
    }

    /// The JVA14-Capture card the user has (its real list of modes).
    fn jva14() -> Vec<Mode> {
        let mut m = Vec::new();
        for (w, h, rates) in [
            (3840, 2160, vec![30]),
            (2560, 1440, vec![60, 30]),
            (1920, 1080, vec![120, 60, 30]),
            (1280, 720, vec![60, 30]),
            (640, 480, vec![60, 30]),
        ] {
            for r in rates {
                m.push(mode(Some("NV12"), w, h, r));
            }
        }
        for (w, h, rates) in [(2560, 1440, vec![50, 30]), (1920, 1080, vec![60, 30]), (1280, 720, vec![60, 30])] {
            for r in rates {
                m.push(mode(Some("YUY2"), w, h, r));
            }
        }
        m
    }

    #[test]
    fn the_jva14_gets_1080p60_nv12_not_4k30() {
        assert_eq!(choose_mode(&jva14(), 1080, 60), Some(mode(Some("NV12"), 1920, 1080, 60)));
        assert_eq!(choose_mode(&jva14(), 720, 60), Some(mode(Some("NV12"), 1280, 720, 60)));
        assert_eq!(choose_mode(&jva14(), 1080, 30), Some(mode(Some("NV12"), 1920, 1080, 30)));
    }

    #[test]
    fn a_card_without_60_at_1080p_takes_a_bigger_60_mode_over_1080p30() {
        let modes = vec![mode(Some("NV12"), 1920, 1080, 30), mode(Some("NV12"), 2560, 1440, 60), mode(None, 1920, 1080, 60)];
        assert_eq!(choose_mode(&modes, 1080, 60), Some(mode(None, 1920, 1080, 60)));
        let modes = vec![mode(Some("NV12"), 1920, 1080, 30), mode(Some("NV12"), 2560, 1440, 60)];
        assert_eq!(choose_mode(&modes, 1080, 60), Some(mode(Some("NV12"), 2560, 1440, 60)));
    }

    #[test]
    fn alsa_cards_are_read() {
        let cards = parse_asound_cards(" 0 [Generic        ]: HDA-Intel - HD-Audio Generic\n                      HD-Audio Generic at 0xfcd00000 irq 89\n 1 [Capture        ]: USB-Audio - JVA14-Capture\n");
        assert_eq!(cards.len(), 2);
        assert_eq!(cards[1], SoundCard { id: "Capture".into(), name: "JVA14-Capture".into() });
    }

    /// A live test picture through the real chain: packets arrive, and a
    /// key frame comes on request (not only every 2 seconds).
    #[test]
    fn a_test_picture_streams_and_answers_key_frame_requests() {
        init().unwrap();
        let (tx, mut rx) = broadcast::channel(8192);
        let description = format!(
            "videotestsrc is-live=true pattern=ball ! video/x-raw,width=1280,height=720,framerate=60/1 ! {}",
            video_chain(None, Encoder::Cpu, 1280, 720, 60, 8000)
        );
        let running = run(&description, true, tx).unwrap();
        std::thread::sleep(Duration::from_millis(700));
        // Empty what came so far, then ask for a key frame.
        while rx.try_recv().is_ok() {}
        running.keyframe();
        let asked = Instant::now();
        let mut idr_after = None;
        while asked.elapsed() < Duration::from_millis(600) {
            match rx.try_recv() {
                Ok(MediaPacket::Video(p)) => {
                    let p = &p.payload;
                    let nal = p[0] & 0x1f;
                    let is_idr = nal == 5 || nal == 7 || (nal == 24 && p.len() > 3 && p[3] & 0x1f == 7) || (nal == 28 && p.len() > 1 && p[1] & 0x1f == 5);
                    if is_idr {
                        idr_after = Some(asked.elapsed());
                        break;
                    }
                }
                Ok(_) => {}
                Err(_) => std::thread::sleep(Duration::from_millis(2)),
            }
        }
        let after = idr_after.expect("no key frame within 600 ms of asking");
        assert!(after < Duration::from_millis(200), "key frame took {after:?}");
        assert!(running.frames.load(Ordering::Relaxed) > 20);
    }
}
