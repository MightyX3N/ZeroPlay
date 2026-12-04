//! ZeroPlay server: holds the stream from the Xbox (or a capture card) and
//! passes it on to every player, takes their controllers, and keeps the
//! profiles. It has no screens of its own: the ZeroPlay app is the screen,
//! on every device (and in a browser, served from here).

mod downloads;
mod feeds;
mod reencode;
mod api;
mod app;
mod capture;
pub mod config;
mod frames;
mod keyframes;
mod media;
mod rtc_peer;
mod sdp;
mod store;
mod test_mode;
mod xbox;

use anyhow::{Context, Result};
pub use config::Config;

/// Runs the server until `stop` finishes.
pub async fn serve(config: Config, stop: impl std::future::Future<Output = ()> + Send + 'static) -> Result<()> {
    capture::init()?;
    let addr = config.http_addr;
    let app = app::App::new(config).await?;
    app.start_background();
    spawn_discovery(addr.port());
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .with_context(|| format!("could not listen on {addr}"))?;
    println!("ZeroPlay is running on http://{addr}");
    // Every connection keeps at most 16 KiB of data the network hasn't taken yet. The Android
    // player's picture goes over one of these: with the system's default (megabytes), a link
    // that couldn't keep up for a moment queued seconds of video that then all played late (a
    // reader that took 30 of 60 frames a second fell 16 s behind). With this, sending waits at
    // once, the server drops frames and sends a fresh key frame instead (frames.rs), and the
    // delay stays small. No waiting to fill packets either (Nagle off).
    let listener = axum::serve::ListenerExt::tap_io(listener, |tcp: &mut tokio::net::TcpStream| {
        let _ = tcp.set_nodelay(true);
        let _ = socket2::SockRef::from(&*tcp).set_tcp_notsent_lowat(16 * 1024);
    });
    axum::serve(listener, api::router(app).into_make_service())
        .with_graceful_shutdown(stop)
        .await?;
    Ok(())
}

/// Answers "zeroplay?" on UDP 7377, so apps on the home network find the
/// server by themselves.
fn spawn_discovery(port: u16) {
    tokio::spawn(async move {
        let socket = match tokio::net::UdpSocket::bind("0.0.0.0:7377").await {
            Ok(s) => s,
            Err(e) => {
                println!("[discovery] not answering on UDP 7377: {e}");
                return;
            }
        };
        let answer = serde_json::json!({ "name": "ZeroPlay", "port": port }).to_string();
        let mut buf = [0u8; 256];
        loop {
            let Ok((n, from)) = socket.recv_from(&mut buf).await else { continue };
            if String::from_utf8_lossy(&buf[..n]).trim().eq_ignore_ascii_case("zeroplay?") {
                let _ = socket.send_to(answer.as_bytes(), from).await;
            }
        }
    });
}
