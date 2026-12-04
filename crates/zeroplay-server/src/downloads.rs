//! The ZeroPlay apps, served by the server itself: the Docker image carries the builds of the
//! same release as the server (ZEROPLAY_APPS), so an app updated from here always matches its
//! server, and the download comes over the home network instead of from GitHub.
//!
//! `/download` is a page with a button per app; `/download/<file>` is the file itself (with its
//! size, so the apps can show how far a download has got).

use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::extract::{Path as UrlPath, Request, State};
use axum::http::{header, StatusCode};
use axum::response::{Html, IntoResponse, Response};
use tower::ServiceExt;

use crate::app::App;

/// (file, who it is for, how to install it)
pub const APPS: [(&str, &str, &str); 3] = [
    (
        "ZeroPlay-android.apk",
        "Android",
        "Phones, tablets and TVs. Open the file on the device and allow installing from this source when Android asks.",
    ),
    (
        "ZeroPlay-windows.zip",
        "Windows",
        "Unzip it anywhere and start ZeroPlay.exe.",
    ),
    (
        "ZeroPlay-linux.tar.gz",
        "Linux",
        "Unpack it anywhere and start the zeroplay program inside.",
    ),
];

/// The app files this server has, with their sizes.
pub fn available(dir: Option<&Path>) -> Vec<(&'static str, &'static str, &'static str, u64)> {
    let Some(dir) = dir else { return Vec::new() };
    APPS.iter()
        .filter_map(|(file, name, how)| {
            let size = std::fs::metadata(dir.join(file)).ok()?.len();
            Some((*file, *name, *how, size))
        })
        .collect()
}

fn megabytes(bytes: u64) -> String {
    format!("{:.0} MB", bytes as f64 / 1_000_000.0)
}

fn escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

pub async fn page(State(app): State<Arc<App>>) -> Html<String> {
    let version = env!("CARGO_PKG_VERSION");
    let apps = available(app.config.apps_dir.as_deref());
    let mut items = String::new();
    for (file, name, how, size) in &apps {
        items.push_str(&format!(
            r#"<a class="app" href="/download/{file}" download>
  <span class="name">{name}</span>
  <span class="how">{how}</span>
  <span class="get">Download · {size}</span>
</a>
"#,
            file = escape(file),
            name = escape(name),
            how = escape(how),
            size = megabytes(*size),
        ));
    }
    if apps.is_empty() {
        items.push_str(r#"<p class="none">This server has no app files. They come with the ZeroPlay Docker image (ghcr.io/mightyx3n/zeroplay).</p>"#);
    }
    Html(format!(
        r#"<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Get ZeroPlay {version}</title>
<style>
  :root {{ color-scheme: dark; }}
  * {{ box-sizing: border-box; }}
  body {{ margin: 0; min-height: 100vh; background: #0a0b0e; color: #f2f3f5;
         font: 16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
         display: flex; justify-content: center; padding: clamp(20px, 5vw, 64px); }}
  main {{ width: min(720px, 100%); }}
  h1 {{ font-size: clamp(26px, 4vw, 36px); font-weight: 600; margin: 0 0 4px; }}
  .sub {{ color: #9aa0aa; margin: 0 0 28px; }}
  .app {{ display: grid; gap: 4px; padding: 18px 20px; margin-bottom: 12px; border-radius: 16px;
          background: #16181d; border: 2px solid transparent; color: inherit; text-decoration: none; }}
  .app:hover, .app:focus-visible {{ border-color: #f2f3f5; outline: none; }}
  .name {{ font-size: 20px; font-weight: 600; }}
  .how {{ color: #9aa0aa; }}
  .get {{ color: #8f7bff; font-weight: 600; margin-top: 4px; }}
  .none {{ color: #9aa0aa; }}
  .back {{ display: inline-block; margin-top: 16px; color: #9aa0aa; }}
</style>
</head>
<body>
<main>
  <h1>Get ZeroPlay {version}</h1>
  <p class="sub">The apps for this server, the same version as the server.</p>
  {items}
  <a class="back" href="/">Play in this browser instead</a>
</main>
</body>
</html>
"#
    ))
}

pub async fn file(State(app): State<Arc<App>>, UrlPath(name): UrlPath<String>, request: Request) -> Response {
    let Some(dir) = app.config.apps_dir.clone() else {
        return (StatusCode::NOT_FOUND, "This server has no app files.").into_response();
    };
    let Some((file, ..)) = APPS.iter().find(|(file, ..)| *file == name) else {
        return (StatusCode::NOT_FOUND, "No such app file.").into_response();
    };
    let path: PathBuf = dir.join(file);
    match tower_http::services::ServeFile::new(&path).oneshot(request).await {
        Ok(mut response) => {
            response.headers_mut().insert(
                header::CONTENT_DISPOSITION,
                header::HeaderValue::from_str(&format!("attachment; filename=\"{file}\"")).unwrap(),
            );
            response.into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}
