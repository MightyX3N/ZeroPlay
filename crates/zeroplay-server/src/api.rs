//! What the apps talk to.
//!
//! - `GET /api/hello`: the server's name, whether it needs setting up, and
//!   the profiles to pick from.
//! - `POST /api/setup`, `/api/login`, `/api/logout`: profiles and device tokens.
//! - `GET /ws?token=`: one WebSocket per app with everything else, as JSON:
//!   the state (sent whenever it changes), controller input, actions, and
//!   WebRTC signalling for browsers and desktop apps.
//! - `GET /media?token=`: whole video frames and sound for the Android player.

use std::sync::Arc;

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::mpsc;
use zeroplay_xbox::input::GamepadState;

use crate::app::App;
use crate::rtc_peer::{self, ViewerPeer};
use crate::store::{ProfileChanges, Quality, Source};

pub fn router(app: Arc<App>) -> Router {
    let api = Router::new()
        .route("/api/hello", get(hello))
        .route("/api/setup", post(setup))
        .route("/api/login", post(login))
        .route("/api/logout", post(logout))
        .route("/ws", get(control_upgrade))
        .route("/media", get(media_upgrade))
        .route("/download", get(crate::downloads::page))
        .route("/download/{name}", get(crate::downloads::file));
    let api = match crate::test_mode::art_dir().filter(|_| crate::test_mode::on()) {
        Some(dir) => api.nest_service("/test-art", tower_http::services::ServeDir::new(dir)),
        None => api,
    };
    let api = match &app.config.web_dir {
        Some(dir) => api
            .fallback_service(
                tower_http::services::ServeDir::new(dir)
                    .fallback(tower_http::services::ServeFile::new(dir.join("index.html"))),
            ),
        None => api.fallback(|| async { (StatusCode::NOT_FOUND, "Open ZeroPlay in its app, or point ZEROPLAY_WEB at the web build.") }),
    };
    api.with_state(app)
}

fn refused(status: StatusCode, message: impl std::fmt::Display) -> Response {
    (status, Json(json!({ "error": message.to_string() }))).into_response()
}

async fn hello(State(app): State<Arc<App>>) -> Json<Value> {
    Json(json!({
        "name": "ZeroPlay",
        "version": env!("CARGO_PKG_VERSION"),
        // The app files this server offers (the apps update from here).
        "downloads": crate::downloads::available(app.config.apps_dir.as_deref())
            .iter()
            .map(|(file, _, _, size)| json!({ "file": file, "size": size }))
            .collect::<Vec<_>>(),
        "setup": app.store.needs_setup(),
        "profiles": app.store.profiles().iter().map(|p| json!({
            "id": p.id, "name": p.name, "color": p.color, "pin": p.pin.is_some(), "admin": p.admin,
        })).collect::<Vec<_>>(),
    }))
}

#[derive(Deserialize)]
struct NewProfile {
    name: String,
    color: String,
    #[serde(default)]
    pin: Option<String>,
}

async fn setup(State(app): State<Arc<App>>, Json(form): Json<NewProfile>) -> Response {
    if !app.store.needs_setup() {
        return refused(StatusCode::FORBIDDEN, "This server is already set up.");
    }
    let result = app
        .store
        .add_profile(&form.name, &form.color, form.pin.as_deref())
        .and_then(|id| app.store.sign_in(&id, form.pin.as_deref()));
    match result {
        Ok(token) => Json(json!({ "token": token })).into_response(),
        Err(e) => refused(StatusCode::BAD_REQUEST, e),
    }
}

#[derive(Deserialize)]
struct LoginForm {
    id: String,
    #[serde(default)]
    pin: Option<String>,
}

async fn login(State(app): State<Arc<App>>, Json(form): Json<LoginForm>) -> Response {
    match app.store.sign_in(&form.id, form.pin.as_deref()) {
        Ok(token) => Json(json!({ "token": token })).into_response(),
        Err(e) => refused(StatusCode::UNAUTHORIZED, e),
    }
}

fn bearer(headers: &HeaderMap) -> Option<String> {
    headers
        .get("authorization")?
        .to_str()
        .ok()?
        .strip_prefix("Bearer ")
        .map(str::to_owned)
}

async fn logout(State(app): State<Arc<App>>, headers: HeaderMap) -> Response {
    if let Some(token) = bearer(&headers) {
        let _ = app.store.sign_out(&token);
    }
    Json(json!({ "ok": true })).into_response()
}

#[derive(Deserialize)]
struct TokenQuery {
    token: String,
}

#[derive(Deserialize)]
struct MediaQuery {
    token: String,
    /// The device's own quality, so the first picture is already right.
    quality: Option<String>,
}

async fn control_upgrade(State(app): State<Arc<App>>, Query(q): Query<TokenQuery>, ws: WebSocketUpgrade) -> Response {
    let Some(profile) = app.store.session(&q.token) else {
        return refused(StatusCode::UNAUTHORIZED, "Signed out.");
    };
    ws.on_upgrade(move |socket| control(app, socket, profile.id, q.token))
}

async fn media_upgrade(State(app): State<Arc<App>>, Query(q): Query<MediaQuery>, ws: WebSocketUpgrade) -> Response {
    if app.store.session(&q.token).is_none() {
        return refused(StatusCode::UNAUTHORIZED, "Signed out.");
    }
    if let Some(quality) = q.quality.as_deref().and_then(Quality::parse) {
        app.first_device_quality(&q.token, quality);
    }
    ws.on_upgrade(move |socket| media(app, socket, q.token))
}

/// Video frames and sound for the Android player. A frame that cannot be
/// sent at once is dropped (and the rest until the next key frame): falling
/// behind would add delay that never goes away.
///
/// Android's decoders need a low-delay stream, so this player always gets the server's own
/// encoding of the console (feeds.rs). When its feed changes (another quality), the frames
/// switch over at the next key frame.
async fn media(app: Arc<App>, socket: WebSocket, token: String) {
    let (mut tx, mut rx) = socket.split();
    let (out, mut queue) = mpsc::channel::<Vec<u8>>(6);
    let mut feed = app.follow(&token, true).await;
    let current = feed.borrow_and_update().clone();
    let k = current.clone();
    let mut task = crate::frames::spawn(Arc::new(move || k.keyframe()), current.media.subscribe(), out.clone());
    // Only the running task holds this feed, so the server's encoding for it stops once the
    // player has moved to another one.
    drop(current);
    loop {
        tokio::select! {
            m = queue.recv() => match m {
                Some(bytes) => if tx.send(Message::Binary(bytes.into())).await.is_err() { break },
                None => break,
            },
            changed = feed.changed() => {
                if changed.is_err() { break; }
                let next = feed.borrow_and_update().clone();
                task.abort();
                let k = next.clone();
                task = crate::frames::spawn(Arc::new(move || k.keyframe()), next.media.subscribe(), out.clone());
            }
            m = rx.next() => match m {
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                _ => {}
            },
        }
    }
    task.abort();
}

async fn control(app: Arc<App>, socket: WebSocket, profile: String, token: String) {
    let (id, mut direct) = app.add_client(&profile, &token);
    let (mut tx, mut rx) = socket.split();
    let mut version = app.watch();
    let mut peer: Option<ViewerPeer> = None;
    let snapshot = app.snapshot(id).to_string();
    if tx.send(Message::Text(snapshot.into())).await.is_err() {
        app.remove_client(id).await;
        return;
    }
    loop {
        tokio::select! {
            changed = version.changed() => {
                if changed.is_err() { break; }
                let snap = app.snapshot(id);
                let signed_out = snap["t"] == "signedOut";
                if tx.send(Message::Text(snap.to_string().into())).await.is_err() || signed_out { break; }
            }
            m = direct.recv() => match m {
                Some(m) => if tx.send(Message::Text(m.to_string().into())).await.is_err() { break },
                None => break,
            },
            m = rx.next() => match m {
                Some(Ok(Message::Text(text))) => {
                    let Ok(msg) = serde_json::from_str::<Value>(&text) else { continue };
                    if let Err(e) = handle(&app, id, &msg, &mut peer).await {
                        app.send(id, json!({ "t": "error", "text": format!("{e:#}") }));
                    }
                }
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                _ => {}
            },
        }
    }
    if let Some(p) = peer.take() {
        p.close().await;
    }
    app.remove_client(id).await;
}

fn f(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or(0.0).clamp(-1.0, 1.0)
}

fn s<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

async fn handle(app: &Arc<App>, client: u64, msg: &Value, peer: &mut Option<ViewerPeer>) -> anyhow::Result<()> {
    let me = app.client_profile(client).ok_or_else(|| anyhow::anyhow!("Signed out."))?;
    let admin = || -> anyhow::Result<()> {
        if me.admin { Ok(()) } else { anyhow::bail!("Only an admin can change this.") }
    };
    match s(msg, "t").unwrap_or("") {
        "pad" => {
            let local = msg.get("local").and_then(Value::as_u64).unwrap_or(0) as u8;
            let state = GamepadState {
                index: 0,
                buttons: msg.get("b").and_then(Value::as_u64).unwrap_or(0) as u16,
                left_x: f(msg, "lx"),
                left_y: f(msg, "ly"),
                right_x: f(msg, "rx"),
                right_y: f(msg, "ry"),
                left_trigger: f(msg, "lt").max(0.0),
                right_trigger: f(msg, "rt").max(0.0),
            };
            app.set_pad(client, local, state).await;
        }
        "padGone" => {
            let local = msg.get("local").and_then(Value::as_u64).unwrap_or(0) as u8;
            app.drop_pad(client, local).await;
        }
        "swap" => {
            let a = msg.get("a").and_then(Value::as_u64).unwrap_or(0) as usize;
            let b = msg.get("b").and_then(Value::as_u64).unwrap_or(0) as usize;
            app.swap_slots(a, b).await;
        }
        "start" => {
            let console = s(msg, "console").ok_or_else(|| anyhow::anyhow!("Which console?"))?;
            app.start(client, console, s(msg, "game"))?;
        }
        "stop" => app.stop().await,
        "guide" => app.guide().await?,
        "wake" => {
            let console = s(msg, "console").unwrap_or_default();
            app.account.wake(console).await?;
            let a = app.account.clone();
            tokio::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(8)).await;
                a.refresh_consoles(true).await;
            });
        }
        "off" => {
            let console = s(msg, "console").unwrap_or_default();
            app.account.turn_off(console).await?;
            let a = app.account.clone();
            tokio::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                a.refresh_consoles(true).await;
            });
        }
        "refresh" => {
            let a = app.account.clone();
            let console = s(msg, "console").map(str::to_owned);
            tokio::spawn(async move {
                a.refresh_consoles(true).await;
                if let Some(c) = console {
                    a.refresh_games(&c, true).await;
                }
            });
        }
        "offer" => {
            if let Some(p) = peer.take() {
                p.close().await;
            }
            let sdp = s(msg, "sdp").unwrap_or_default().to_owned();
            let token = app.client_token(client).unwrap_or_default();
            if let Some(quality) = s(msg, "quality").and_then(Quality::parse) {
                app.set_device_quality(&token, quality);
            }
            let low_delay = msg.get("lowDelay").and_then(Value::as_bool).unwrap_or(false);
            let feed = app.follow(&token, low_delay).await;
            let (p, answer) = rtc_peer::connect(&app.hub, feed, sdp).await?;
            *peer = Some(p);
            app.send(client, json!({ "t": "answer", "sdp": answer }));
        }
        "hangup" => {
            if let Some(p) = peer.take() {
                p.close().await;
            }
        }
        "keyframe" => match peer.as_ref() {
            Some(p) => p.keyframe(),
            None => app.hub.request_keyframe(),
        },
        // This device's own quality: its streams switch over without reconnecting anything.
        "deviceQuality" => {
            let quality = s(msg, "quality").and_then(Quality::parse).ok_or_else(|| anyhow::anyhow!("Unknown quality."))?;
            app.set_device_quality(&app.client_token(client).unwrap_or_default(), quality);
        }
        "frame" => {
            let ts = msg.get("ts").and_then(Value::as_u64).unwrap_or(0) as u32;
            let arrived = msg.get("arrived").and_then(Value::as_f64).unwrap_or(0.0);
            let shown = msg.get("shown").and_then(Value::as_f64).unwrap_or(0.0);
            // WebRTC players see their own timestamps, mapped back to the console's. The Android
            // player gets the server's own encoding, whose frames the server reports itself.
            let ts = match peer.as_ref() {
                _ if msg.get("native").and_then(Value::as_bool) == Some(true) => None,
                Some(p) => p.console_timestamp(ts),
                None => None,
            };
            if let Some(ts) = ts {
                app.report_frame(ts, arrived, shown);
            }
        }
        "devices" => app.send(client, app.devices()),
        "pads" => {
            app.store.set_pads(&me.id, msg.get("data").cloned().unwrap_or(Value::Null))?;
            app.changed();
        }
        "me" => {
            // Own name, colour and PIN.
            let changes = ProfileChanges {
                name: s(msg, "name").map(str::to_owned),
                color: s(msg, "color").map(str::to_owned),
                pin: s(msg, "pin").map(str::to_owned),
                ..Default::default()
            };
            app.store.change_profile(&me.id, changes)?;
            app.changed();
        }
        "settings" => {
            admin()?;
            let source = match s(msg, "source") {
                Some("capture") => Some(Source::Capture),
                Some("xbox") => Some(Source::Xbox),
                _ => None,
            };
            let quality = s(msg, "quality").and_then(Quality::parse);
            app.store.set_settings(|st| {
                if let Some(v) = source {
                    st.source = v;
                }
                if let Some(v) = quality {
                    st.quality = v;
                }
                if let Some(v) = msg.get("fps").and_then(Value::as_u64) {
                    st.fps = v as u32;
                }
                if let Some(v) = msg.get("captureDevice") {
                    st.capture_device = v.as_str().map(str::to_owned);
                }
                if let Some(v) = msg.get("captureAudio") {
                    st.capture_audio = v.as_str().map(str::to_owned);
                }
            })?;
            app.changed();
            if source.is_some() || msg.get("captureDevice").is_some() || msg.get("captureAudio").is_some() {
                let app = app.clone();
                tokio::spawn(async move { app.apply_settings().await });
            }
        }
        "signIn" => {
            admin()?;
            app.account.start_sign_in().await?;
        }
        "signOut" => {
            admin()?;
            app.stop().await;
            app.account.sign_out().await?;
        }
        "addProfile" => {
            admin()?;
            app.store.add_profile(
                s(msg, "name").unwrap_or_default(),
                s(msg, "color").unwrap_or("#34d399"),
                s(msg, "pin"),
            )?;
            app.changed();
        }
        "profile" => {
            admin()?;
            let id = s(msg, "id").unwrap_or_default();
            let changes: ProfileChanges = serde_json::from_value(msg.get("changes").cloned().unwrap_or(Value::Null)).unwrap_or_default();
            app.store.change_profile(id, changes)?;
            app.changed();
        }
        "removeProfile" => {
            admin()?;
            app.store.remove_profile(s(msg, "id").unwrap_or_default())?;
            app.changed();
        }
        _ => {}
    }
    Ok(())
}
