//! The server's state: the stream, the controllers in it, and the players
//! connected to the server.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use tokio::sync::{broadcast, mpsc, watch};
use zeroplay_xbox::api::HomeApi;
use zeroplay_xbox::input::{button, GamepadState, Vibration};
use zeroplay_xbox::session::{start_home_session, MediaPacket, Session, SessionEvent, Signaling, StreamOptions};

use crate::capture;
use crate::config::Config;
use crate::feeds::{self, Feed, Feeds};
use crate::media::Hub;
use crate::store::{Profile, Quality, Source, Store};
use crate::xbox::Account;

#[derive(Clone, Debug, PartialEq)]
pub enum Stream {
    Idle,
    Starting { console: String, step: String },
    Live { console: String, title_id: Option<u64>, title: Option<String> },
}

/// A player's connection to the server (one app or browser tab).
struct Client {
    profile: String,
    /// The device's sign-in token (its own stream quality goes by it).
    token: String,
    /// Messages only for this player (answers, rumble, notices).
    direct: mpsc::UnboundedSender<Value>,
}

/// One controller in the stream: which player holds it, as which of their
/// controllers.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
struct Seat {
    client: u64,
    local: u8,
}

pub struct App {
    pub config: Config,
    pub store: Store,
    pub account: Arc<Account>,
    pub hub: Arc<Hub>,
    version: watch::Sender<u64>,
    clients: Mutex<HashMap<u64, Client>>,
    next_client: AtomicU64,
    stream: Mutex<Stream>,
    error: Mutex<Option<String>>,
    session: Mutex<Option<Arc<Session>>>,
    capture: Mutex<Option<capture::Capture>>,
    capture_note: Mutex<Option<String>>,
    /// The console's own picture; passed to the players unless a capture card is the picture.
    console_media: broadcast::Sender<MediaPacket>,
    console_to_players: AtomicBool,
    /// Bumped by every start and stop, so an old start that finishes late does nothing.
    generation: AtomicU64,
    seats: Mutex<[Option<Seat>; 4]>,
    pads: Mutex<[Option<GamepadState>; 4]>,
    /// Frames a second of the picture players get, measured.
    fps: Mutex<(u64, Instant, u32)>,
    video_frames: AtomicU64,
    /// Each player's stream (feeds.rs).
    feeds: Feeds,
    /// The quality the console was asked for when the stream started (a change applies at the
    /// next start).
    console_quality: Mutex<Quality>,
    /// The quality the players' source is running at, and whether it is ZeroPlay's own
    /// low-delay encoding (a capture card).
    source: Mutex<(Quality, bool)>,
}

fn console_kind(t: &str) -> &'static str {
    match t {
        "XboxSeriesX" => "Xbox Series X",
        "XboxSeriesS" => "Xbox Series S",
        "XboxOneX" => "Xbox One X",
        "XboxOneS" => "Xbox One S",
        "XboxOne" => "Xbox One",
        _ => "Xbox",
    }
}

fn power(p: &str) -> &'static str {
    match p {
        "On" => "on",
        "ConnectedStandby" | "Standby" => "standby",
        _ => "off",
    }
}

fn disconnect_reason(raw: &str) -> String {
    let lower = raw.to_ascii_lowercase();
    if lower.contains("signed in elsewhere") || lower.contains("anotherclient") || lower.contains("another") {
        "Someone else started remote play on this console.".to_owned()
    } else if lower.contains("idle") || lower.contains("inactiv") {
        "The Xbox ended the stream because nothing was pressed for a while.".to_owned()
    } else if lower.contains("off") || lower.contains("shutdown") {
        "The console was turned off.".to_owned()
    } else {
        "The stream ended.".to_owned()
    }
}

impl App {
    pub async fn new(config: Config) -> Result<Arc<App>> {
        let store = Store::load(&config.data_dir)?;
        let (version, _) = watch::channel(0u64);
        let hub = Arc::new(Hub::new(config.rtc_ports.clone()));
        let (console_media, _) = broadcast::channel(4096);
        // The account tells the App when something changed; the App exists only after it.
        let slot: Arc<std::sync::OnceLock<Weak<App>>> = Arc::new(std::sync::OnceLock::new());
        let s = slot.clone();
        let changed: Arc<dyn Fn() + Send + Sync> = Arc::new(move || {
            if let Some(app) = s.get().and_then(Weak::upgrade) {
                app.changed();
            }
        });
        let account = Account::load(&config.data_dir, changed).await?;
        let app = Arc::new(App {
            config,
            store,
            account: Arc::new(account),
            hub,
            version,
            clients: Mutex::new(HashMap::new()),
            next_client: AtomicU64::new(1),
            stream: Mutex::new(Stream::Idle),
            error: Mutex::new(None),
            session: Mutex::new(None),
            capture: Mutex::new(None),
            capture_note: Mutex::new(None),
            console_media,
            console_to_players: AtomicBool::new(true),
            generation: AtomicU64::new(0),
            seats: Mutex::new([None; 4]),
            pads: Mutex::new([None; 4]),
            fps: Mutex::new((0, Instant::now(), 0)),
            video_frames: AtomicU64::new(0),
            feeds: Feeds::default(),
            console_quality: Mutex::new(Quality::High),
            source: Mutex::new((Quality::High, false)),
        });
        let _ = slot.set(Arc::downgrade(&app));
        Ok(app)
    }
}

impl App {
    /// Background work: pass the console's picture on, ask for key frames,
    /// refresh the consoles, measure frames a second.
    pub fn start_background(self: &Arc<Self>) {
        let weak = Arc::downgrade(self);
        self.hub.on_keyframe(move || {
            if let Some(app) = weak.upgrade() {
                app.keyframe();
            }
        });
        let app = self.clone();
        tokio::spawn(async move {
            let mut rx = app.console_media.subscribe();
            loop {
                match rx.recv().await {
                    Ok(packet) => {
                        if app.console_to_players.load(Ordering::Relaxed) {
                            let _ = app.hub.media.send(packet);
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => {}
                    Err(broadcast::error::RecvError::Closed) => return,
                }
            }
        });
        let app = self.clone();
        tokio::spawn(async move {
            let mut rx = app.hub.media.subscribe();
            loop {
                match rx.recv().await {
                    Ok(MediaPacket::Video(p)) if p.header.marker => {
                        app.video_frames.fetch_add(1, Ordering::Relaxed);
                    }
                    Ok(_) => {}
                    Err(broadcast::error::RecvError::Lagged(_)) => {}
                    Err(broadcast::error::RecvError::Closed) => return,
                }
            }
        });
        let app = self.clone();
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(Duration::from_secs(1));
            let mut n = 0u64;
            loop {
                tick.tick().await;
                n += 1;
                let frames = app.video_frames.load(Ordering::Relaxed);
                let fps = {
                    let mut f = app.fps.lock().unwrap();
                    let rate = ((frames - f.0) as f64 / f.1.elapsed().as_secs_f64().max(0.1)).round() as u32;
                    *f = (frames, Instant::now(), rate);
                    rate
                };
                let live = matches!(*app.stream.lock().unwrap(), Stream::Live { .. });
                if live && n % 2 == 0 {
                    let _ = fps;
                    app.changed();
                }
                // Consoles and what they run: every 15 s while anyone is connected.
                if n % 15 == 1 && !app.clients.lock().unwrap().is_empty() && app.account.signed_in() {
                    let a = app.account.clone();
                    tokio::spawn(async move { a.refresh_consoles(false).await });
                }
            }
        });
        if self.account.signed_in() {
            let a = self.account.clone();
            tokio::spawn(async move { a.refresh_consoles(true).await });
        }
    }

    pub fn changed(&self) {
        self.version.send_modify(|v| *v += 1);
    }

    pub fn watch(&self) -> watch::Receiver<u64> {
        self.version.subscribe()
    }

    pub fn add_client(&self, profile: &str, token: &str) -> (u64, mpsc::UnboundedReceiver<Value>) {
        let id = self.next_client.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::unbounded_channel();
        self.clients.lock().unwrap().insert(id, Client { profile: profile.to_owned(), token: token.to_owned(), direct: tx });
        self.changed();
        (id, rx)
    }

    pub async fn remove_client(&self, id: u64) {
        self.clients.lock().unwrap().remove(&id);
        let gone: Vec<u8> = self
            .seats
            .lock()
            .unwrap()
            .iter()
            .flatten()
            .filter(|s| s.client == id)
            .map(|s| s.local)
            .collect();
        for local in gone {
            self.drop_pad(id, local).await;
        }
        self.changed();
    }

    pub fn send(&self, client: u64, message: Value) {
        if let Some(c) = self.clients.lock().unwrap().get(&client) {
            let _ = c.direct.send(message);
        }
    }

    fn send_all(&self, message: Value) {
        for c in self.clients.lock().unwrap().values() {
            let _ = c.direct.send(message.clone());
        }
    }

    pub fn client_token(&self, client: u64) -> Option<String> {
        self.clients.lock().unwrap().get(&client).map(|c| c.token.clone())
    }

    pub fn client_profile(&self, client: u64) -> Option<Profile> {
        let id = self.clients.lock().unwrap().get(&client)?.profile.clone();
        self.store.profile(&id)
    }

    fn set_error(&self, error: Option<String>) {
        *self.error.lock().unwrap() = error;
        self.changed();
    }

    // ---------- what a player sees ----------

    pub fn snapshot(&self, client: u64) -> Value {
        let Some(me) = self.client_profile(client) else {
            return json!({ "t": "signedOut" });
        };
        let (login, login_error) = self.account.login();
        let stream = self.stream.lock().unwrap().clone();
        let live_console = match &stream {
            Stream::Live { console, .. } | Stream::Starting { console, .. } => Some(console.clone()),
            Stream::Idle => None,
        };
        let consoles: Vec<Value> = self
            .account
            .consoles()
            .iter()
            .map(|c| {
                let playing = self.account.playing_on(c).filter(|p| p.title_id != 750_323_071);
                json!({
                    "id": c.id,
                    "name": c.name,
                    "kind": console_kind(&c.console_type),
                    "power": power(&c.power_state),
                    "remotePlay": c.console_streaming_enabled,
                    "streaming": live_console.as_deref() == Some(c.id.as_str()),
                    "running": playing.map(|p| p.name),
                    "games": self.account.games(&c.id).iter().map(|g| json!({
                        "id": g.id, "titleId": g.title_id, "name": g.name,
                        "tile": g.tile, "cover": g.cover, "hero": g.hero,
                        "lastPlayed": g.last_played,
                        "locked": me.blocked.contains(&g.id),
                    })).collect::<Vec<_>>(),
                    "gamesError": self.account.games_error(&c.id),
                })
            })
            .collect();
        let fps = self.fps.lock().unwrap().2;
        let stream_json = match &stream {
            Stream::Idle => json!({ "state": "idle" }),
            Stream::Starting { console, step } => json!({ "state": "starting", "console": console, "step": step }),
            Stream::Live { console, title, title_id } => json!({ "state": "live", "console": console, "title": title, "titleId": title_id, "fps": fps }),
        };
        let settings = self.store.settings();
        let players: Vec<Value> = {
            let seats = *self.seats.lock().unwrap();
            let clients = self.clients.lock().unwrap();
            seats
                .iter()
                .enumerate()
                .filter_map(|(slot, s)| {
                    let s = (*s)?;
                    let profile = clients.get(&s.client).and_then(|c| self.store.profile(&c.profile));
                    Some(json!({
                        "slot": slot, "mine": s.client == client, "local": s.local,
                        "name": profile.as_ref().map(|p| p.name.clone()),
                    }))
                })
                .collect()
        };
        let mut out = json!({
            "t": "state",
            "me": {
                "id": me.id, "name": me.name, "color": me.color, "admin": me.admin,
                "xboxHome": me.xbox_home, "hasPin": me.pin.is_some(), "pads": me.pads,
            },
            "account": {
                "signedIn": self.account.signed_in(),
                "login": login,
                "error": login_error,
            },
            "consoles": consoles,
            "stream": stream_json,
            "error": self.error.lock().unwrap().clone(),
            "players": players,
            "settings": {
                "source": settings.source,
                "quality": settings.quality,
                "fps": settings.fps,
                "captureDevice": settings.capture_device,
                "captureAudio": settings.capture_audio,
                "captureNote": self.capture_note.lock().unwrap().clone(),
            },
        });
        if me.admin {
            out["profiles"] = Value::Array(
                self.store
                    .profiles()
                    .iter()
                    .map(|p| json!({
                        "id": p.id, "name": p.name, "color": p.color, "admin": p.admin,
                        "xboxHome": p.xbox_home, "hasPin": p.pin.is_some(), "blocked": p.blocked,
                    }))
                    .collect(),
            );
        }
        out
    }

    /// Capture cards and sound cards (slow to read: only when Settings asks).
    pub fn devices(&self) -> Value {
        json!({ "t": "devices", "cards": capture::cards(), "sound": capture::sound_cards() })
    }

    // ---------- streams ----------

    fn set_step(&self, generation: u64, step: &str) {
        if self.generation.load(Ordering::SeqCst) != generation {
            return;
        }
        if let Stream::Starting { step: s, .. } = &mut *self.stream.lock().unwrap() {
            *s = step.to_owned();
        }
        self.changed();
    }

    /// Starts a game (or, with no game, the console's home screen) and the
    /// stream from that console.
    pub fn start(self: &Arc<Self>, client: u64, console: &str, game: Option<&str>) -> Result<()> {
        let me = self.client_profile(client).context("Signed out.")?;
        if let Some(game) = game {
            if me.blocked.iter().any(|b| b == game) {
                bail!("This game is locked for your profile.");
            }
        } else if !me.xbox_home {
            bail!("Your profile can start games, but not open Xbox Home.");
        }
        let c = self.account.console(console).context("That console is gone.")?;
        if !c.console_streaming_enabled {
            bail!("Remote play is switched off on {}. Turn it on in the console's settings under Devices & connections › Remote features.", c.name);
        }
        let already = matches!(&*self.stream.lock().unwrap(), Stream::Live { console: id, .. } if id == console);
        if already {
            // Same console: only start the game.
            if let Some(game) = game {
                let app = self.clone();
                let (console, game) = (console.to_owned(), game.to_owned());
                tokio::spawn(async move {
                    if let Err(e) = app.account.launch(&console, &game).await {
                        app.set_error(Some(format!("{e:#}")));
                    }
                });
            }
            return Ok(());
        }
        // Already connecting to this console (a second tap, or two devices at once): one
        // connection is enough. Two made the console show "remote play connected" twice and
        // the first one was thrown away.
        if matches!(&*self.stream.lock().unwrap(), Stream::Starting { console: id, .. } if id == console) {
            return Ok(());
        }
        let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        *self.stream.lock().unwrap() = Stream::Starting { console: console.to_owned(), step: "Waking console".into() };
        *self.error.lock().unwrap() = None;
        self.changed();
        let app = self.clone();
        let (console, game) = (console.to_owned(), game.map(str::to_owned));
        tokio::spawn(async move {
            let old = app.session.lock().unwrap().take();
            if let Some(old) = old {
                let _ = old.shutdown().await;
            }
            app.stop_capture();
            if let Err(error) = app.run_start(&console, game.as_deref(), generation).await {
                println!("[stream] could not start: {error:#}");
                if app.generation.load(Ordering::SeqCst) == generation {
                    *app.stream.lock().unwrap() = Stream::Idle;
                    app.set_error(Some(format!("Could not start: {error:#}")));
                }
            }
        });
        Ok(())
    }

    async fn run_start(self: &Arc<Self>, console: &str, game: Option<&str>, generation: u64) -> Result<()> {
        if crate::test_mode::on() {
            return self.run_test_start(console, game, generation).await;
        }
        let was_on = self.account.console(console).is_some_and(|c| c.power_state == "On");
        if let Err(e) = self.account.wake(console).await {
            println!("[stream] wake: {e:#} (continuing)");
        }
        if let Some(game) = game {
            self.set_step(generation, "Starting game");
            // A console that was asleep needs a moment before it takes commands.
            let tries = if was_on { 1 } else { 6 };
            for i in 0..tries {
                match self.account.launch(console, game).await {
                    Ok(()) => break,
                    Err(e) if i + 1 == tries => println!("[stream] launch: {e:#}"),
                    Err(_) => tokio::time::sleep(Duration::from_secs(5)).await,
                }
            }
        }
        self.set_step(generation, "Starting stream");
        let settings = self.store.settings();
        let capturing = settings.source == Source::Capture && settings.capture_device.is_some();
        // With a capture card the console's picture is not shown: ask for the lightest.
        let quality = if capturing { Quality::Low } else { settings.quality };
        let signaling = {
            let mut auth = self.account.auth.lock().await;
            let token = auth.home_streaming_token().await?;
            let api = HomeApi::new(&token)?.with_720p(quality == Quality::Low);
            let app = self.clone();
            let status = move |line: &str| {
                println!("[stream] {line}");
                if line.contains("authorization") {
                    app.set_step(generation, "Authorizing");
                } else if line.contains("ready") {
                    app.set_step(generation, "Connecting");
                }
            };
            start_home_session(&api, &mut auth, console, &status).await?
        };
        self.set_step(generation, "Connecting");
        let signaling = Arc::new(signaling);
        let options = StreamOptions {
            media: Some(self.console_media.clone()),
            max_video_kbps: match quality {
                Quality::High => None,
                Quality::Standard => Some(10_000),
                Quality::Low => Some(if capturing { 2_000 } else { 5_000 }),
            },
            ..Default::default()
        };
        let mut session = match Session::connect(signaling.clone(), options).await {
            Ok(s) => s,
            Err(e) => {
                let _ = signaling.stop().await;
                return Err(e);
            }
        };
        let events = session.take_events();
        let session = Arc::new(session);
        if self.generation.load(Ordering::SeqCst) != generation {
            let _ = session.shutdown().await;
            return Ok(());
        }
        let held: Vec<GamepadState> = self.pads.lock().unwrap().iter().flatten().copied().collect();
        for pad in held {
            let _ = session.set_gamepad(pad).await;
        }
        *self.session.lock().unwrap() = Some(session.clone());
        *self.stream.lock().unwrap() = Stream::Live { console: console.to_owned(), title_id: None, title: None };
        *self.console_quality.lock().unwrap() = quality;
        *self.source.lock().unwrap() = (quality, false);
        self.console_to_players.store(!capturing, Ordering::Relaxed);
        self.changed();
        println!("[stream] live");
        if capturing {
            self.start_capture().await;
        }
        if let Some(mut events) = events {
            let app = self.clone();
            let console = console.to_owned();
            tokio::spawn(async move {
                let mut reason = None;
                while let Some(event) = events.recv().await {
                    if app.generation.load(Ordering::SeqCst) != generation {
                        return;
                    }
                    match event {
                        SessionEvent::Ready => app.keyframe(),
                        SessionEvent::Connection(state) => {
                            if state == "failed" || state == "closed" {
                                reason = Some("The connection to the console was lost.".to_owned());
                                break;
                            }
                        }
                        SessionEvent::TitleInfo(info) => app.show_title(&console, &info),
                        SessionEvent::Vibration(v) => app.rumble(v),
                        SessionEvent::IdleWarning { seconds } => {
                            app.send_all(json!({ "t": "notice", "text": format!("The Xbox ends the stream in {} unless something is pressed.", if seconds >= 60 { format!("{} min", (seconds + 30) / 60) } else { format!("{seconds} s") }) }));
                        }
                        SessionEvent::Disconnected(why) => {
                            reason = Some(disconnect_reason(&why));
                            break;
                        }
                        _ => {}
                    }
                }
                if app.generation.load(Ordering::SeqCst) == generation {
                    app.end(reason).await;
                }
            });
        }
        Ok(())
    }

    /// Test mode: the pretend console's stream (a live test picture and tone).
    async fn run_test_start(self: &Arc<Self>, console: &str, game: Option<&str>, generation: u64) -> Result<()> {
        let _ = self.account.wake(console).await;
        for step in ["Starting game", "Starting stream", "Connecting"] {
            self.set_step(generation, step);
            tokio::time::sleep(Duration::from_millis(400)).await;
        }
        if self.generation.load(Ordering::SeqCst) != generation {
            return Ok(());
        }
        let quality = self.store.settings().quality;
        let kbps = quality.kbps();
        *self.console_quality.lock().unwrap() = quality;
        *self.source.lock().unwrap() = (quality, false);
        let media = crate::test_mode::lossy(self.hub.media.clone());
        let running = tokio::task::spawn_blocking(move || {
            let video = capture::run(&crate::test_mode::picture(kbps), true, media.clone())?;
            let sound = capture::run(&crate::test_mode::tone(), false, media).ok();
            anyhow::Ok(capture::Capture { video, sound, encoder: capture::Encoder::Cpu, mode: None, sound_error: None })
        })
        .await??;
        *self.capture.lock().unwrap() = Some(running);
        let (title_id, title) = match game {
            Some(g) => {
                let found = self.account.games(console).into_iter().find(|x| x.id == g);
                (found.as_ref().map(|x| x.title_id), found.map(|x| x.name))
            }
            None => (Some(750_323_071), Some("Xbox Home".to_owned())),
        };
        *self.stream.lock().unwrap() = Stream::Live { console: console.to_owned(), title_id, title };
        self.changed();
        println!("[test] live");
        Ok(())
    }

    fn show_title(&self, console: &str, info: &str) {
        let Some(id) = zeroplay_xbox::consoles::title_info_id(info) else { return };
        let name = self.account.games(console).iter().find(|g| g.title_id == id).map(|g| g.name.clone());
        let name = name.or_else(|| if id == 750_323_071 { Some("Xbox Home".to_owned()) } else { None });
        if let Stream::Live { title, title_id, .. } = &mut *self.stream.lock().unwrap() {
            *title_id = Some(id);
            *title = name;
        }
        self.changed();
    }

    /// Ends the stream (the game keeps running on the console).
    pub async fn stop(&self) {
        self.generation.fetch_add(1, Ordering::SeqCst);
        self.end(None).await;
    }

    async fn end(&self, reason: Option<String>) {
        let session = self.session.lock().unwrap().take();
        if let Some(s) = session {
            let _ = s.shutdown().await;
        }
        self.stop_capture();
        *self.stream.lock().unwrap() = Stream::Idle;
        *self.error.lock().unwrap() = reason;
        self.changed();
    }

    fn session(&self) -> Option<Arc<Session>> {
        self.session.lock().unwrap().clone()
    }

    /// Presses the Xbox button in the stream (opens the guide).
    pub async fn guide(&self) -> Result<()> {
        if crate::test_mode::on() {
            println!("[test] guide");
            return Ok(());
        }
        let s = self.session().context("Nothing is streaming.")?;
        let mut pad = GamepadState::new(3);
        // A slot of its own, so a held controller is not disturbed.
        let free = (0..4u8).rev().find(|i| self.pads.lock().unwrap()[*i as usize].is_none()).unwrap_or(3);
        pad.index = free;
        pad.buttons = button::NEXUS;
        s.set_gamepad(pad).await?;
        tokio::time::sleep(Duration::from_millis(150)).await;
        pad.buttons = 0;
        s.set_gamepad(pad).await?;
        if self.pads.lock().unwrap()[free as usize].is_none() {
            s.remove_gamepad(free).await?;
        }
        Ok(())
    }

    /// This device's own quality (Settings > Stream > Device quality), by its sign-in token.
    pub fn set_device_quality(&self, token: &str, quality: Quality) {
        self.feeds.set_device(token, quality);
    }

    pub fn first_device_quality(&self, token: &str, quality: Quality) {
        self.feeds.first_device(token, quality);
    }

    async fn feed_for(self: &Arc<Self>, want: Quality, low_delay: bool) -> Arc<Feed> {
        let (source, source_low_delay) = *self.source.lock().unwrap();
        // Nothing to encode until the stream is live: the player's feed is worked out again
        // then (every change of state reaches `follow`).
        let live = matches!(*self.stream.lock().unwrap(), Stream::Live { .. });
        let reencode = if live { feeds::reencode_at(source, source_low_delay, want, low_delay) } else { None };
        let app = Arc::downgrade(self);
        let received: Arc<dyn Fn(u32) + Send + Sync> = Arc::new(move |ts| {
            if let Some(app) = app.upgrade() {
                app.report_frame(ts, 0.0, 0.0);
            }
        });
        Arc::new(self.feeds.get(&self.hub, reencode, received).await)
    }

    /// The stream for one player's connection, following the device's quality and the source
    /// while it is held. `low_delay`: the device needs a stream built for low delay (Android).
    pub async fn follow(self: &Arc<Self>, token: &str, low_delay: bool) -> watch::Receiver<Arc<Feed>> {
        let mut device = self.feeds.device(token);
        let mut version = self.watch();
        version.borrow_and_update();
        let want = *device.borrow_and_update();
        let first = self.feed_for(want, low_delay).await;
        let (tx, rx) = watch::channel(first);
        let app = self.clone();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    r = device.changed() => if r.is_err() { return },
                    r = version.changed() => if r.is_err() { return },
                    _ = tx.closed() => return,
                }
                version.borrow_and_update();
                let want = *device.borrow_and_update();
                let next = app.feed_for(want, low_delay).await;
                if !next.same(&tx.borrow()) {
                    let _ = tx.send(next);
                }
            }
        });
        rx
    }

    pub fn keyframe(&self) {
        if let Some(c) = self.capture.lock().unwrap().as_ref() {
            c.video.keyframe();
            return;
        }
        if let Some(s) = self.session() {
            tokio::spawn(async move {
                let _ = s.request_keyframe().await;
            });
        }
    }

    pub fn report_frame(&self, timestamp: u32, arrived_ago: f64, shown_ago: f64) {
        if self.capture.lock().unwrap().is_some() {
            return; // the console's own picture is not shown
        }
        if let Some(s) = self.session() {
            s.report_frame(timestamp, arrived_ago, shown_ago);
        }
    }

    // ---------- capture card ----------

    async fn start_capture(self: &Arc<Self>) {
        let settings = self.store.settings();
        let Some(device) = settings.capture_device.clone() else { return };
        let media = self.hub.media.clone();
        let audio = settings.capture_audio.clone();
        let result = tokio::task::spawn_blocking(move || {
            capture::start(&device, audio.as_deref(), settings.quality, settings.fps, media)
        })
        .await;
        match result {
            Ok(Ok(c)) => {
                *self.capture_note.lock().unwrap() = Some(format!(
                    "{}, encoded on the {}{}",
                    c.mode.as_ref().map(|m| m.describe()).unwrap_or_default(),
                    c.encoder.name(),
                    c.sound_error.as_ref().map(|e| format!(". No sound: {e}")).unwrap_or_default()
                ));
                *self.capture.lock().unwrap() = Some(c);
                *self.source.lock().unwrap() = (settings.quality, true);
            }
            Ok(Err(e)) => {
                println!("[capture] {e:#}");
                // Fall back to the console's own picture rather than none.
                self.console_to_players.store(true, Ordering::Relaxed);
                *self.source.lock().unwrap() = (*self.console_quality.lock().unwrap(), false);
                *self.capture_note.lock().unwrap() = Some(format!("{e:#}. Showing the console's own picture instead."));
            }
            Err(e) => println!("[capture] {e}"),
        }
        self.keyframe();
        self.changed();
    }

    fn stop_capture(&self) {
        self.capture.lock().unwrap().take();
    }

    /// Settings changed while streaming: switch the picture over.
    pub async fn apply_settings(self: &Arc<Self>) {
        if self.session().is_none() {
            return;
        }
        let s = self.store.settings();
        let capturing = s.source == Source::Capture && s.capture_device.is_some();
        self.stop_capture();
        self.console_to_players.store(!capturing, Ordering::Relaxed);
        if capturing {
            self.start_capture().await;
        } else {
            *self.capture_note.lock().unwrap() = None;
            *self.source.lock().unwrap() = (*self.console_quality.lock().unwrap(), false);
            self.keyframe();
        }
        self.changed();
    }

    // ---------- controllers ----------

    /// A player's controller changed. The first time, it gets the lowest
    /// free player slot.
    pub async fn set_pad(&self, client: u64, local: u8, mut state: GamepadState) {
        let seat = Seat { client, local };
        let slot = {
            let mut seats = self.seats.lock().unwrap();
            match seats.iter().position(|s| *s == Some(seat)) {
                Some(i) => i,
                None => match seats.iter().position(Option::is_none) {
                    Some(i) => {
                        seats[i] = Some(seat);
                        drop(seats);
                        self.changed();
                        i
                    }
                    None => return, // four players already
                },
            }
        };
        state.index = slot as u8;
        if crate::test_mode::on() && self.pads.lock().unwrap()[slot] != Some(state) {
            println!("[test] pad slot {slot}: buttons {} lx {:.2} ly {:.2} rx {:.2} ry {:.2} lt {:.2} rt {:.2}", state.buttons, state.left_x, state.left_y, state.right_x, state.right_y, state.left_trigger, state.right_trigger);
        }
        self.pads.lock().unwrap()[slot] = Some(state);
        if let Some(s) = self.session() {
            let _ = s.set_gamepad(state).await;
        }
    }

    pub async fn drop_pad(&self, client: u64, local: u8) {
        let slot = {
            let mut seats = self.seats.lock().unwrap();
            let Some(i) = seats.iter().position(|s| *s == Some(Seat { client, local })) else { return };
            seats[i] = None;
            i
        };
        self.pads.lock().unwrap()[slot] = None;
        if let Some(s) = self.session() {
            let _ = s.remove_gamepad(slot as u8).await;
        }
        self.changed();
    }

    /// Swaps two player slots (Controllers › Swap players).
    pub async fn swap_slots(&self, a: usize, b: usize) {
        if a > 3 || b > 3 || a == b {
            return;
        }
        let (pa, pb) = {
            let mut seats = self.seats.lock().unwrap();
            seats.swap(a, b);
            let mut pads = self.pads.lock().unwrap();
            pads.swap(a, b);
            for (i, p) in pads.iter_mut().enumerate() {
                if let Some(p) = p {
                    p.index = i as u8;
                }
            }
            (pads[a], pads[b])
        };
        if let Some(s) = self.session() {
            for (slot, p) in [(a, pa), (b, pb)] {
                match p {
                    Some(p) => {
                        let _ = s.set_gamepad(p).await;
                    }
                    None => {
                        let _ = s.remove_gamepad(slot as u8).await;
                    }
                }
            }
        }
        self.changed();
    }

    fn rumble(&self, v: Vibration) {
        let seat = self.seats.lock().unwrap().get(v.gamepad_index as usize).copied().flatten();
        if let Some(seat) = seat {
            self.send(seat.client, json!({
                "t": "rumble", "local": seat.local,
                "left": v.left_motor, "right": v.right_motor,
                "lt": v.left_trigger_motor, "rt": v.right_trigger_motor,
                "ms": v.duration_ms,
            }));
        }
    }
}
