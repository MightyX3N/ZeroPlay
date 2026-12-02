//! One browser or desktop player's WebRTC connection: its feed's video and sound (the source's
//! own, or the server's encoding at this device's quality; see feeds.rs) are passed on to it.
//! Only the SSRC and payload type are rewritten to what this browser agreed to. When the feed
//! changes the packets switch over in place, with no new connection.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::{anyhow, Result};
use rtc::interceptor::{Registry, Slot};
use rtc::media_stream::MediaStreamTrack;
use rtc::peer_connection::configuration::interceptor_registry::register_default_interceptors;
use rtc::peer_connection::configuration::media_engine::{
    MediaEngine, MIME_TYPE_H264, MIME_TYPE_OPUS,
};
use rtc::peer_connection::configuration::RTCConfigurationBuilder;
use rtc::peer_connection::sdp::RTCSessionDescription;
use rtc::rtp_transceiver::rtp_sender::{
    RTCPFeedback, RTCRtpCodec, RTCRtpCodecParameters, RTCRtpCodingParameters,
    RTCRtpEncodingParameters, RtpCodecKind,
};
use tokio::sync::{broadcast, watch, Notify};
use webrtc::media_stream::track_local::static_rtp::TrackLocalStaticRTP;
use webrtc::media_stream::track_local::{TrackLocal, TrackLocalEvent};
use webrtc::peer_connection::{
    PeerConnection, PeerConnectionBuilder, PeerConnectionEventHandler, RTCIceGatheringState,
    RTCPeerConnectionState,
};
use zeroplay_xbox::session::MediaPacket;

use crate::feeds::Feed;
use crate::media::Hub as App;
use crate::keyframes::{is_keyframe_request, KeyframeRequests};
use crate::sdp::{pick_codecs, BrowserCodecs};

pub struct ViewerPeer {
    peer: Arc<dyn PeerConnection>,
    forwarder: tokio::task::JoinHandle<()>,
    port: u16,
    app: Arc<App>,
    feed: watch::Receiver<Arc<Feed>>,
    /// (timestamp sent to this player, the console's own) for recent frames.
    frames: Arc<std::sync::Mutex<std::collections::VecDeque<(u32, u32)>>>,
}

impl ViewerPeer {
    /// The console's timestamp for a video frame this player was sent.
    pub fn console_timestamp(&self, sent: u32) -> Option<u32> {
        self.frames
            .lock()
            .unwrap()
            .iter()
            .rev()
            .find(|(out, _)| *out == sent)
            .map(|(_, original)| *original)
    }

    /// A full picture for this player, from whatever it is watching.
    pub fn keyframe(&self) {
        self.feed.borrow().keyframe();
    }

    pub async fn close(self) {
        self.forwarder.abort();
        let _ = self.peer.close().await;
        self.app.return_port(self.port);
    }
}

struct Handler {
    feed: watch::Receiver<Arc<Feed>>,
    gathered: Notify,
    state: Mutex<RTCPeerConnectionState>,
}

#[async_trait::async_trait]
impl PeerConnectionEventHandler for Handler {
    async fn on_ice_gathering_state_change(&self, state: RTCIceGatheringState) {
        if state == RTCIceGatheringState::Complete {
            self.gathered.notify_one();
        }
    }

    async fn on_connection_state_change(&self, state: RTCPeerConnectionState) {
        *self.state.lock().unwrap() = state;
        if state == RTCPeerConnectionState::Connected {
            // A new picture so this player does not wait for the next full frame.
            self.feed.borrow().keyframe();
        }
    }
}

fn h264_codec(fmtp: &str) -> RTCRtpCodec {
    RTCRtpCodec {
        mime_type: MIME_TYPE_H264.to_owned(),
        clock_rate: 90000,
        channels: 0,
        sdp_fmtp_line: fmtp.to_owned(),
        rtcp_feedback: vec![
            RTCPFeedback {
                typ: "nack".to_owned(),
                parameter: String::new(),
            },
            RTCPFeedback {
                typ: "nack".to_owned(),
                parameter: "pli".to_owned(),
            },
            RTCPFeedback {
                typ: "ccm".to_owned(),
                parameter: "fir".to_owned(),
            },
        ],
    }
}

fn opus_codec() -> RTCRtpCodec {
    RTCRtpCodec {
        mime_type: MIME_TYPE_OPUS.to_owned(),
        clock_rate: 48000,
        channels: 2,
        sdp_fmtp_line: "minptime=10;useinbandfec=1;stereo=1;sprop-stereo=1".to_owned(),
        rtcp_feedback: vec![],
    }
}

fn track(kind: RtpCodecKind, ssrc: u32, codec: RTCRtpCodec) -> Arc<TrackLocalStaticRTP> {
    Arc::new(TrackLocalStaticRTP::new(MediaStreamTrack::new(
        "zeroplay".to_owned(),
        format!("zeroplay-{kind}"),
        format!("zeroplay-{kind}"),
        kind,
        vec![RTCRtpEncodingParameters {
            rtp_coding_parameters: RTCRtpCodingParameters {
                ssrc: Some(ssrc),
                ..Default::default()
            },
            codec,
            ..Default::default()
        }],
    )))
}

/// Answers a browser's offer and starts passing the stream on to it.
pub async fn connect(app: &Arc<App>, feed: watch::Receiver<Arc<Feed>>, offer_sdp: String) -> Result<(ViewerPeer, String)> {
    let codecs = pick_codecs(&offer_sdp)?;
    let port = app
        .take_port()
        .ok_or_else(|| anyhow!("too many people are connected; free media ports: none"))?;
    match build(app, feed, offer_sdp, &codecs, port).await {
        Ok(result) => Ok(result),
        Err(error) => {
            app.return_port(port);
            Err(error)
        }
    }
}

async fn build(
    app: &Arc<App>,
    feed: watch::Receiver<Arc<Feed>>,
    offer_sdp: String,
    codecs: &BrowserCodecs,
    port: u16,
) -> Result<(ViewerPeer, String)> {
    let mut engine = MediaEngine::default();
    engine
        .register_codec(
            RTCRtpCodecParameters {
                rtp_codec: h264_codec(&codecs.video_fmtp),
                payload_type: codecs.video_pt,
            },
            RtpCodecKind::Video,
        )
        .map_err(|e| anyhow!("{e}"))?;
    engine
        .register_codec(
            RTCRtpCodecParameters {
                rtp_codec: opus_codec(),
                payload_type: codecs.audio_pt,
            },
            RtpCodecKind::Audio,
        )
        .map_err(|e| anyhow!("{e}"))?;
    let registry =
        register_default_interceptors(Registry::new(), &mut engine).map_err(|e| anyhow!("{e}"))?;
    // Last in the chain: this player's requests for a fresh picture reach us (see keyframes.rs).
    let registry = registry.with(Slot::from(14_000), KeyframeRequests::default());

    let handler = Arc::new(Handler {
        feed: feed.clone(),
        gathered: Notify::new(),
        state: Mutex::new(RTCPeerConnectionState::New),
    });
    let peer = PeerConnectionBuilder::new()
        .with_configuration(RTCConfigurationBuilder::new().build())
        .with_media_engine(engine)
        .with_interceptor_registry(registry)
        .with_handler(handler.clone() as Arc<dyn PeerConnectionEventHandler>)
        .with_udp_addrs(vec![format!("0.0.0.0:{port}")])
        .build()
        .await
        .map_err(|e| anyhow!("could not create the player connection: {e}"))?;
    let peer: Arc<dyn PeerConnection> = Arc::new(peer);

    let video_ssrc = uuid::Uuid::new_v4().as_u128() as u32;
    let audio_ssrc = uuid::Uuid::new_v4().as_u128() as u32;
    let video = track(
        RtpCodecKind::Video,
        video_ssrc,
        h264_codec(&codecs.video_fmtp),
    );
    let audio = track(RtpCodecKind::Audio, audio_ssrc, opus_codec());
    let setup = async {
        peer.add_track(video.clone() as Arc<dyn TrackLocal>)
            .await
            .map_err(|e| anyhow!("{e}"))?;
        peer.add_track(audio.clone() as Arc<dyn TrackLocal>)
            .await
            .map_err(|e| anyhow!("{e}"))?;
        let offer = RTCSessionDescription::offer(offer_sdp)
            .map_err(|e| anyhow!("the browser's offer is invalid: {e}"))?;
        peer.set_remote_description(offer)
            .await
            .map_err(|e| anyhow!("{e}"))?;
        let answer = peer.create_answer(None).await.map_err(|e| anyhow!("{e}"))?;
        peer.set_local_description(answer)
            .await
            .map_err(|e| anyhow!("{e}"))?;
        let _ = tokio::time::timeout(Duration::from_secs(3), handler.gathered.notified()).await;
        let local = peer
            .local_description()
            .await
            .ok_or_else(|| anyhow!("no answer was made"))?;
        anyhow::Ok(local.sdp)
    };
    let answer = match setup.await {
        Ok(answer) => answer,
        Err(error) => {
            let _ = peer.close().await;
            return Err(error);
        }
    };

    // A player that lost packets asks for a new keyframe; ask its feed (at most twice a second).
    {
        let feed = feed.clone();
        let video = video.clone();
        tokio::spawn(async move {
            while let Some(event) = video.poll().await {
                if let TrackLocalEvent::OnRtcpPacket(packets) = event {
                    if packets.iter().any(is_keyframe_request) {
                        feed.borrow().keyframe();
                    }
                }
            }
        });
    }

    let frames = Arc::new(std::sync::Mutex::new(std::collections::VecDeque::new()));
    let forwarder = tokio::spawn(forward(
        feed.clone(),
        frames.clone(),
        video,
        audio,
        (video_ssrc, codecs.video_pt),
        (audio_ssrc, codecs.audio_pt),
    ));

    Ok((
        ViewerPeer {
            peer,
            forwarder,
            port,
            app: app.clone(),
            feed,
            frames,
        },
        answer,
    ))
}

/// Takes the console's packets and writes them to this player's tracks.
/// Keeps a player's sequence numbers and timestamps running on when the
/// console's stream is started again (a quality change or a reconnect). The new
/// stream starts from other numbers; without this the browser takes its
/// packets for old ones and drops them (the sound stayed silent).
///
/// The timestamps move on by the time that really passed between the two
/// streams; otherwise the browser takes the new packets for late ones and
/// plays everything behind (picture and sound out of sync).
struct Continuity {
    source: Option<(u32, u16, u32)>,
    seq_offset: u16,
    ts_offset: u32,
    last_out: Option<(u16, u32)>,
    last_at: Option<std::time::Instant>,
    /// RTP clock ticks per second (90 000 for video, 48 000 for Opus).
    rate: u32,
}

impl Continuity {
    fn new(rate: u32) -> Self {
        Continuity {
            source: None,
            seq_offset: 0,
            ts_offset: 0,
            last_out: None,
            last_at: None,
            rate,
        }
    }

    fn apply(&mut self, header: &mut rtc::rtp::header::Header) {
        self.apply_at(header, std::time::Instant::now())
    }

    fn apply_at(&mut self, header: &mut rtc::rtp::header::Header, now: std::time::Instant) {
        let (ssrc, seq, ts) = (header.ssrc, header.sequence_number, header.timestamp);
        let new_source = match self.source {
            None => false,
            Some((last_ssrc, last_seq, _)) => {
                let jump = seq.wrapping_sub(last_seq);
                last_ssrc != ssrc || (jump > 3000 && jump < 62536)
            }
        };
        if new_source {
            if let Some((out_seq, out_ts)) = self.last_out {
                let elapsed = self
                    .last_at
                    .map(|at| now.saturating_duration_since(at))
                    .unwrap_or_default();
                let gap = ((elapsed.as_secs_f64() * self.rate as f64) as u32).max(1);
                self.seq_offset = out_seq.wrapping_add(1).wrapping_sub(seq);
                self.ts_offset = out_ts.wrapping_add(gap).wrapping_sub(ts);
            }
        }
        self.source = Some((ssrc, seq, ts));
        header.sequence_number = seq.wrapping_add(self.seq_offset);
        header.timestamp = ts.wrapping_add(self.ts_offset);
        let out = (header.sequence_number, header.timestamp);
        // Remember the newest packet sent (not one that arrived late).
        match self.last_out {
            Some((last, _)) if out.0.wrapping_sub(last) > 32768 => {}
            _ => {
                self.last_out = Some(out);
                self.last_at = Some(now);
            }
        }
    }
}

async fn forward(
    mut feed: watch::Receiver<Arc<Feed>>,
    frames: Arc<std::sync::Mutex<std::collections::VecDeque<(u32, u32)>>>,
    video: Arc<TrackLocalStaticRTP>,
    audio: Arc<TrackLocalStaticRTP>,
    (video_ssrc, video_pt): (u32, u8),
    (audio_ssrc, audio_pt): (u32, u8),
) {
    let mut video_seq = Continuity::new(90_000);
    let mut audio_seq = Continuity::new(48_000);
    let mut current = feed.borrow_and_update().clone();
    let mut media = current.media.subscribe();
    loop {
        let received = tokio::select! {
            r = media.recv() => r,
            changed = feed.changed() => {
                if changed.is_err() { break; }
                // Another feed (this device picked another quality): carry on from its next
                // key frame. The continuity keeps the numbers running on for the browser.
                current = feed.borrow_and_update().clone();
                media = current.media.subscribe();
                current.keyframe();
                continue;
            }
        };
        let (mut packet, track, ssrc, pt) = match received {
            Ok(MediaPacket::Video(mut packet)) => {
                let original = packet.header.timestamp;
                video_seq.apply(&mut packet.header);
                let sent = packet.header.timestamp;
                let mut recent = frames.lock().unwrap();
                // Only the source's own frames are reported back to the console (the server
                // reports the re-encoded feeds' frames itself, see reencode.rs).
                if current.direct() && recent.back().map(|(out, _)| *out) != Some(sent) {
                    if recent.len() >= 300 {
                        recent.pop_front();
                    }
                    recent.push_back((sent, original));
                }
                drop(recent);
                (packet, &video, video_ssrc, video_pt)
            }
            Ok(MediaPacket::Audio(mut packet)) => {
                audio_seq.apply(&mut packet.header);
                (packet, &audio, audio_ssrc, audio_pt)
            }
            Err(broadcast::error::RecvError::Lagged(_)) => {
                // This player fell behind and lost packets: ask for a fresh picture.
                current.keyframe();
                continue;
            }
            Err(broadcast::error::RecvError::Closed) => break,
        };
        packet.header.ssrc = ssrc;
        packet.header.payload_type = pt;
        // The console's header extensions were not agreed with this browser.
        packet.header.extension = false;
        packet.header.extension_profile = 0;
        packet.header.extensions.clear();
        // Fails until the browser has connected; those packets are simply dropped.
        let _ = track.write_rtp(packet).await;
    }
}

#[cfg(test)]
mod continuity_tests {
    use super::Continuity;
    use rtc::rtp::header::Header;

    fn header(ssrc: u32, seq: u16, ts: u32) -> Header {
        Header {
            ssrc,
            sequence_number: seq,
            timestamp: ts,
            ..Default::default()
        }
    }

    #[test]
    fn a_new_stream_continues_after_the_time_that_passed() {
        let mut c = Continuity::new(48_000);
        let start = std::time::Instant::now();
        let at = |ms: u64| start + std::time::Duration::from_millis(ms);
        let mut out = Vec::new();
        // Old stream, then 3 seconds of nothing, then the new stream.
        for (ssrc, seq, ts, ms) in [
            (1, 100, 1000, 0),
            (1, 101, 1960, 20),
            (2, 40000, 7, 3020),
            (2, 40001, 967, 3040),
        ] {
            let mut h = header(ssrc, seq, ts);
            c.apply_at(&mut h, at(ms));
            out.push((h.sequence_number, h.timestamp));
        }
        assert_eq!(
            out,
            vec![
                (100, 1000),
                (101, 1960),
                (102, 1960 + 144_000),
                (103, 1960 + 144_960)
            ]
        );
    }

    #[test]
    fn ordinary_packets_pass_unchanged() {
        let mut c = Continuity::new(90_000);
        for (seq, ts) in [
            (65534u16, 10u32),
            (65535, 3010),
            (0, 6010),
            (2, 9010),
            (1, 9010),
        ] {
            let mut h = header(5, seq, ts);
            c.apply(&mut h);
            assert_eq!((h.sequence_number, h.timestamp), (seq, ts));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, AtomicU8, Ordering};

    use rtc::rtp_transceiver::{RTCRtpTransceiverDirection, RTCRtpTransceiverInit};
    use webrtc::media_stream::track_remote::{TrackRemote, TrackRemoteEvent};


    /// Plays the browser: receives video and audio and counts the packets.
    struct Browser {
        gathered: Notify,
        video_packets: Arc<AtomicU64>,
        audio_packets: Arc<AtomicU64>,
        video_pt: Arc<AtomicU8>,
    }

    #[async_trait::async_trait]
    impl PeerConnectionEventHandler for Browser {
        async fn on_ice_gathering_state_change(&self, state: RTCIceGatheringState) {
            if state == RTCIceGatheringState::Complete {
                self.gathered.notify_one();
            }
        }
        async fn on_track(&self, track: Arc<dyn TrackRemote>) {
            let kind = track.kind().await;
            let counter = if kind == RtpCodecKind::Video {
                self.video_packets.clone()
            } else {
                self.audio_packets.clone()
            };
            let video_pt = self.video_pt.clone();
            tokio::spawn(async move {
                while let Some(event) = track.poll().await {
                    if let TrackRemoteEvent::OnRtpPacket(packet) = event {
                        if kind == RtpCodecKind::Video {
                            video_pt.store(packet.header.payload_type, Ordering::Relaxed);
                        }
                        counter.fetch_add(1, Ordering::Relaxed);
                    }
                }
            });
        }
    }

    fn console_packet(video: bool, sequence: u16) -> MediaPacket {
        let mut packet = rtc::rtp::Packet::default();
        packet.header.version = 2;
        packet.header.sequence_number = sequence;
        packet.header.timestamp = sequence as u32 * 1500;
        packet.header.ssrc = 1234;
        packet.header.marker = true;
        if video {
            // Payload type the console uses, different from the browser's.
            packet.header.payload_type = 102;
            // A tiny H.264 NAL unit (an SPS header byte and some data).
            packet.payload = bytes::Bytes::from_static(&[0x67, 0x4d, 0x00, 0x1f, 0x95, 0xa8]);
            MediaPacket::Video(packet)
        } else {
            packet.header.payload_type = 111;
            packet.payload = bytes::Bytes::from_static(&[0xfc, 0xff, 0xfe]);
            MediaPacket::Audio(packet)
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn console_packets_reach_the_browser_with_its_payload_type() {
        let app = Arc::new(App::new(vec![0]));

        // The browser side, offering main-profile H.264 on payload type 108.
        let mut engine = MediaEngine::default();
        engine
            .register_codec(
                RTCRtpCodecParameters {
                    rtp_codec: h264_codec(
                        "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=4d001f",
                    ),
                    payload_type: 108,
                },
                RtpCodecKind::Video,
            )
            .unwrap();
        engine
            .register_codec(
                RTCRtpCodecParameters {
                    rtp_codec: opus_codec(),
                    payload_type: 111,
                },
                RtpCodecKind::Audio,
            )
            .unwrap();
        let registry = register_default_interceptors(Registry::new(), &mut engine).unwrap();
        let handler = Arc::new(Browser {
            gathered: Notify::new(),
            video_packets: Arc::new(AtomicU64::new(0)),
            audio_packets: Arc::new(AtomicU64::new(0)),
            video_pt: Arc::new(AtomicU8::new(0)),
        });
        let browser = PeerConnectionBuilder::new()
            .with_configuration(RTCConfigurationBuilder::new().build())
            .with_media_engine(engine)
            .with_interceptor_registry(registry)
            .with_handler(handler.clone() as Arc<dyn PeerConnectionEventHandler>)
            .with_udp_addrs(vec!["0.0.0.0:0"])
            .build()
            .await
            .unwrap();
        for kind in [RtpCodecKind::Video, RtpCodecKind::Audio] {
            browser
                .add_transceiver_from_kind(
                    kind,
                    Some(RTCRtpTransceiverInit {
                        direction: RTCRtpTransceiverDirection::Recvonly,
                        streams: vec![],
                        send_encodings: vec![],
                    }),
                )
                .await
                .unwrap();
        }
        let offer = browser.create_offer(None).await.unwrap();
        browser.set_local_description(offer).await.unwrap();
        let _ = tokio::time::timeout(Duration::from_secs(3), handler.gathered.notified()).await;
        let offer_sdp = browser.local_description().await.unwrap().sdp;

        let (feed_tx, feed) = tokio::sync::watch::channel(Arc::new(crate::feeds::Feed::source(&app)));
        let (viewer, answer) = connect(&app, feed, offer_sdp).await.unwrap();
        browser
            .set_remote_description(RTCSessionDescription::answer(answer).unwrap())
            .await
            .unwrap();

        // Feed console packets until the browser has received some of each.
        let mut sequence = 0u16;
        let deadline = std::time::Instant::now() + Duration::from_secs(20);
        while (handler.video_packets.load(Ordering::Relaxed) < 5
            || handler.audio_packets.load(Ordering::Relaxed) < 5)
            && std::time::Instant::now() < deadline
        {
            sequence = sequence.wrapping_add(1);
            let _ = app.media.send(console_packet(true, sequence));
            let _ = app.media.send(console_packet(false, sequence));
            tokio::time::sleep(Duration::from_millis(20)).await;
        }

        assert!(
            handler.video_packets.load(Ordering::Relaxed) >= 5,
            "no video reached the browser"
        );
        assert!(
            handler.audio_packets.load(Ordering::Relaxed) >= 5,
            "no audio reached the browser"
        );
        assert_eq!(handler.video_pt.load(Ordering::Relaxed), 108);

        // The device picks another quality: its feed changes to another stream (as the
        // server's own encoding would be), and the browser keeps getting packets on the same
        // connection.
        let other = Arc::new(App::new(vec![]));
        feed_tx.send(Arc::new(crate::feeds::Feed::source(&other))).unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        let before = handler.video_packets.load(Ordering::Relaxed);
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        let mut other_seq = 50_000u16;
        while handler.video_packets.load(Ordering::Relaxed) < before + 5 && std::time::Instant::now() < deadline {
            other_seq = other_seq.wrapping_add(1);
            let _ = other.media.send(console_packet(true, other_seq));
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(
            handler.video_packets.load(Ordering::Relaxed) >= before + 5,
            "the browser got nothing after the feed changed"
        );

        viewer.close().await;
        let _ = browser.close().await;
    }
}
