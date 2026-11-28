//! ZeroPlay as an app.
//!
//! The same server that runs in Docker is started inside this program, on this
//! device only, and its page is shown in the app's own window. Closing the
//! window stops the server.

#![cfg_attr(windows, windows_subsystem = "windows")]

mod window;

use std::net::{SocketAddr, TcpListener};
use std::path::PathBuf;

use anyhow::{anyhow, Context, Result};
use zeroplay_server::Config;

/// The port the page is on. Kept the same from run to run, because the page's
/// saved choices (controller buttons, volume) belong to its address.
const PORT: u16 = 47378;

fn main() {
    if let Err(error) = run() {
        window::failed(&format!("{error:#}"));
        std::process::exit(1);
    }
}

fn run() -> Result<()> {
    let data_dir = data_dir()?;
    std::fs::create_dir_all(&data_dir)
        .with_context(|| format!("making {}", data_dir.display()))?;

    let config = Config {
        // This device only: nothing outside it can reach the page.
        http_addr: SocketAddr::from(([127, 0, 0, 1], free_port(PORT)?)),
        remote_addr: SocketAddr::from(([127, 0, 0, 1], 0)),
        data_dir: data_dir.join("server"),
        rtc_ports: (50000..=50009).collect(),
        discoverable: false,
    };

    let (address, started) = std::sync::mpsc::channel::<Result<SocketAddr>>();
    let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
    let server = std::thread::spawn(move || {
        let failed = address.clone();
        let result = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .map_err(anyhow::Error::from)
            .and_then(|runtime| {
                runtime.block_on(zeroplay_server::serve(
                    config,
                    move |addr| {
                        let _ = address.send(Ok(addr));
                    },
                    async move {
                        let _ = stopped.await;
                    },
                ))
            });
        if let Err(error) = result {
            let _ = failed.send(Err(error));
        }
    });

    let addr = started
        .recv()
        .map_err(|_| anyhow!("the server inside the app stopped before it started"))??;
    let url = format!("http://127.0.0.1:{}/", addr.port());

    // Until the window is closed.
    let shown = window::show(&url, &data_dir.join("browser"));

    let _ = stop.send(());
    let _ = server.join();
    shown
}

/// `%APPDATA%\ZeroPlay` on Windows, `~/.local/share/zeroplay` on Linux.
fn data_dir() -> Result<PathBuf> {
    if let Some(dir) = std::env::var_os("ZEROPLAY_DATA").filter(|v| !v.is_empty()) {
        return Ok(PathBuf::from(dir));
    }
    let base = dirs::data_dir().context("this system has no folder for app data")?;
    Ok(base.join(if cfg!(windows) { "ZeroPlay" } else { "zeroplay" }))
}

/// The usual port when it is free, otherwise one the system picks.
fn free_port(wanted: u16) -> Result<u16> {
    if TcpListener::bind(("127.0.0.1", wanted)).is_ok() {
        return Ok(wanted);
    }
    let listener = TcpListener::bind(("127.0.0.1", 0))?;
    Ok(listener.local_addr()?.port())
}
