//! What the app around the server offers the page: its update state, a restart,
//! and the controllers it reads itself. A server in Docker has none of this.

use std::net::SocketAddr;
use std::sync::{Arc, Mutex};

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{ConnectInfo, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::sync::broadcast;

use crate::app::App;

type Callback<T> = Mutex<Option<Box<dyn Fn(T) + Send + Sync>>>;

pub struct Host {
    update: Mutex<Value>,
    restart: Callback<()>,
    /// Controller messages for the page, as JSON text.
    pads: broadcast::Sender<String>,
    /// The latest list of controllers, for a page that opens later.
    pad_list: Mutex<Option<String>>,
    /// Messages from the page for the controllers (rumble).
    to_pads: Callback<String>,
}

impl std::fmt::Debug for Host {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Host")
    }
}

impl Host {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            update: Mutex::new(json!({ "state": "none" })),
            restart: Mutex::new(None),
            pads: broadcast::channel(256).0,
            pad_list: Mutex::new(None),
            to_pads: Mutex::new(None),
        })
    }

    /// Shown under About: `{"state": "none" | "downloading" | "ready" | "failed", "version": …}`.
    pub fn set_update(&self, state: Value) {
        *self.update.lock().unwrap() = state;
    }

    pub fn on_restart(&self, run: impl Fn() + Send + Sync + 'static) {
        *self.restart.lock().unwrap() = Some(Box::new(move |()| run()));
    }

    /// The app reads controllers itself from now on; `from_page` gets what the page sends back.
    pub fn on_pad_message(&self, from_page: impl Fn(String) + Send + Sync + 'static) {
        *self.to_pads.lock().unwrap() = Some(Box::new(from_page));
    }

    /// The list of controllers: kept, and sent to every open page.
    pub fn pad_list(&self, message: String) {
        *self.pad_list.lock().unwrap() = Some(message.clone());
        let _ = self.pads.send(message);
    }

    /// One controller's new state.
    pub fn pad_frame(&self, message: String) {
        let _ = self.pads.send(message);
    }

    fn reads_pads(&self) -> bool {
        self.to_pads.lock().unwrap().is_some()
    }
}

/// The app's own window only: the page on this device.
fn host_of(app: &App, peer: SocketAddr) -> Option<Arc<Host>> {
    app.config.host.clone().filter(|_| peer.ip().is_loopback())
}

pub async fn state(State(app): State<Arc<App>>, ConnectInfo(peer): ConnectInfo<SocketAddr>) -> Response {
    match host_of(&app, peer) {
        Some(host) => Json(json!({
            "app": true,
            "update": host.update.lock().unwrap().clone(),
            "pads": host.reads_pads(),
        }))
        .into_response(),
        None => Json(json!({ "app": false })).into_response(),
    }
}

pub async fn restart(State(app): State<Arc<App>>, ConnectInfo(peer): ConnectInfo<SocketAddr>) -> Response {
    let Some(host) = host_of(&app, peer) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let restart = host.restart.lock().unwrap();
    match restart.as_ref() {
        Some(run) => {
            run(());
            Json(json!({ "ok": true })).into_response()
        }
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

pub async fn pads(
    State(app): State<Arc<App>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    upgrade: WebSocketUpgrade,
) -> Response {
    match host_of(&app, peer).filter(|host| host.reads_pads()) {
        Some(host) => upgrade.on_upgrade(move |socket| pad_socket(socket, host)),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn pad_socket(socket: WebSocket, host: Arc<Host>) {
    let (mut out, mut inp) = socket.split();
    let mut frames = host.pads.subscribe();
    let first = host.pad_list.lock().unwrap().clone();
    if let Some(list) = first {
        if out.send(Message::Text(list.into())).await.is_err() {
            return;
        }
    }
    loop {
        tokio::select! {
            frame = frames.recv() => match frame {
                Ok(text) => {
                    if out.send(Message::Text(text.into())).await.is_err() {
                        break;
                    }
                }
                // Behind: the next state replaces the missed ones.
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => break,
            },
            message = inp.next() => match message {
                Some(Ok(Message::Text(text))) => {
                    if let Some(run) = host.to_pads.lock().unwrap().as_ref() {
                        run(text.to_string());
                    }
                }
                Some(Ok(_)) => {}
                _ => break,
            },
        }
    }
}
