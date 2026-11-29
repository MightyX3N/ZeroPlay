//! The app's window.
//!
//! Windows: a window of its own with the system's web view (WebView2, the
//! engine of Microsoft Edge, part of Windows 10 and 11).
//!
//! Linux: the page in an app window of an installed Chrome, Chromium, Edge or
//! Brave (no address bar, its own profile). The system web view on Linux
//! (WebKitGTK) usually comes without the video parts ZeroPlay needs.

use std::path::Path;

use anyhow::Result;

#[cfg(windows)]
pub use windows::{close, failed, show};

#[cfg(not(windows))]
pub use other::{close, failed, show};

#[cfg(windows)]
mod windows {
    use super::*;
    use anyhow::Context;
    use tao::dpi::LogicalSize;
    use tao::event::{Event, WindowEvent};
    use tao::event_loop::{ControlFlow, EventLoopBuilder};
    use tao::platform::run_return::EventLoopExtRunReturn;
    use tao::window::{Fullscreen, Icon, WindowBuilder};
    use wry::{WebContext, WebViewBuilder};

    enum FromPage {
        Fullscreen(bool),
        ToggleFullscreen,
        Close,
    }

    static CLOSER: std::sync::Mutex<Option<tao::event_loop::EventLoopProxy<FromPage>>> = std::sync::Mutex::new(None);

    /// Closes the window from another thread, as if its X was clicked.
    pub fn close() {
        if let Some(proxy) = CLOSER.lock().unwrap().as_ref() {
            let _ = proxy.send_event(FromPage::Close);
        }
    }

    /// The page asks for full screen as on any site (the in-game menu, or F11);
    /// the window follows.
    const BRIDGE: &str = r#"
        document.addEventListener("fullscreenchange", () => {
            window.ipc.postMessage(document.fullscreenElement ? "fullscreen:on" : "fullscreen:off");
        });
        window.addEventListener("keydown", (event) => {
            if (event.code === "F11") { event.preventDefault(); window.ipc.postMessage("fullscreen:toggle"); }
        }, true);
    "#;

    pub fn show(url: &str, browser_data: &Path) -> Result<()> {
        let mut event_loop = EventLoopBuilder::<FromPage>::with_user_event().build();
        let icon = Icon::from_rgba(include_bytes!("../assets/icon-64.rgba").to_vec(), 64, 64).ok();
        let window = WindowBuilder::new()
            .with_title("ZeroPlay")
            .with_inner_size(LogicalSize::new(1280.0, 720.0))
            .with_min_inner_size(LogicalSize::new(480.0, 320.0))
            .with_window_icon(icon)
            .build(&event_loop)
            .context("opening the window")?;

        let proxy = event_loop.create_proxy();
        *CLOSER.lock().unwrap() = Some(event_loop.create_proxy());
        let mut context = WebContext::new(Some(browser_data.to_path_buf()));
        let webview = WebViewBuilder::new_with_web_context(&mut context)
            .with_url(url)
            .with_background_color((0, 0, 0, 255))
            // Sound starts with the game, without a click first.
            .with_autoplay(true)
            .with_initialization_script(BRIDGE)
            .with_ipc_handler(move |request| {
                let message = match request.body().as_str() {
                    "fullscreen:on" => FromPage::Fullscreen(true),
                    "fullscreen:off" => FromPage::Fullscreen(false),
                    "fullscreen:toggle" => FromPage::ToggleFullscreen,
                    _ => return,
                };
                let _ = proxy.send_event(message);
            })
            .build(&window)
            .context(
                "starting the web view. ZeroPlay needs Microsoft Edge WebView2, which is part of \
                 Windows 10 and 11; it can be installed from developer.microsoft.com/microsoft-edge/webview2",
            )?;

        event_loop.run_return(|event, _, control_flow| {
            *control_flow = ControlFlow::Wait;
            match event {
                Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => {
                    *control_flow = ControlFlow::Exit;
                }
                Event::UserEvent(FromPage::Close) => {
                    *control_flow = ControlFlow::Exit;
                }
                Event::UserEvent(message) => {
                    let on = match message {
                        FromPage::Close => return,
                        FromPage::Fullscreen(on) => on,
                        FromPage::ToggleFullscreen => window.fullscreen().is_none(),
                    };
                    window.set_fullscreen(on.then(|| Fullscreen::Borderless(None)));
                }
                _ => {}
            }
        });
        drop(webview);
        Ok(())
    }

    /// The program has no console window, so a failure is said in a box.
    pub fn failed(message: &str) {
        use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
        let wide = |text: &str| text.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
        let text = wide(&format!("ZeroPlay could not start.\n\n{message}"));
        let title = wide("ZeroPlay");
        unsafe {
            MessageBoxW(std::ptr::null_mut(), text.as_ptr(), title.as_ptr(), MB_OK | MB_ICONERROR);
        }
    }
}

#[cfg(not(windows))]
mod other {
    use super::*;
    use std::process::Command;

    const BROWSERS: &[&str] = &[
        "google-chrome",
        "google-chrome-stable",
        "chromium",
        "chromium-browser",
        "microsoft-edge",
        "microsoft-edge-stable",
        "brave-browser",
    ];

    static CLOSE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

    /// Closes the window from another thread.
    pub fn close() {
        CLOSE.store(true, std::sync::atomic::Ordering::SeqCst);
    }

    fn closing() -> bool {
        CLOSE.load(std::sync::atomic::Ordering::SeqCst)
    }

    pub fn show(url: &str, browser_data: &Path) -> Result<()> {
        let chosen = std::env::var("ZEROPLAY_BROWSER").ok().filter(|b| !b.trim().is_empty());
        let candidates: Vec<String> = match chosen {
            Some(browser) => vec![browser],
            None => BROWSERS.iter().map(|b| b.to_string()).collect(),
        };
        for browser in &candidates {
            let mut command = Command::new(browser);
            command
                .arg(format!("--app={url}"))
                .arg(format!("--user-data-dir={}", browser_data.display()))
                .arg("--class=ZeroPlay")
                .arg("--no-first-run")
                .arg("--no-default-browser-check")
                // Sound starts with the game, without a click first.
                .arg("--autoplay-policy=no-user-gesture-required")
                .arg("--window-size=1280,720");
            if let Ok(extra) = std::env::var("ZEROPLAY_BROWSER_ARGS") {
                command.args(extra.split_whitespace());
            }
            match command.spawn() {
                Ok(mut child) => {
                    println!("ZeroPlay is open in {browser}. Close its window to stop ZeroPlay.");
                    while !matches!(child.try_wait(), Ok(Some(_)) | Err(_)) {
                        if closing() {
                            let _ = child.kill();
                            let _ = child.wait();
                            break;
                        }
                        std::thread::sleep(std::time::Duration::from_millis(150));
                    }
                    return Ok(());
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                Err(error) => return Err(anyhow::anyhow!("starting {browser}: {error}")),
            }
        }

        // No Chrome-like browser: the default browser, until Ctrl+C.
        println!("No Chrome, Chromium, Edge or Brave was found, so ZeroPlay opens in your default browser.");
        println!("ZeroPlay is on {url}  (Ctrl+C here stops it)");
        let _ = Command::new("xdg-open").arg(url).spawn();
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build()?;
        runtime.block_on(async {
            tokio::select! {
                _ = tokio::signal::ctrl_c() => {}
                _ = async { while !closing() { tokio::time::sleep(std::time::Duration::from_millis(150)).await; } } => {}
            }
        });
        Ok(())
    }

    pub fn failed(message: &str) {
        eprintln!("ZeroPlay could not start: {message}");
    }
}
