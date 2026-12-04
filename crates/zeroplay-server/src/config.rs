//! Settings from environment variables. All have defaults.

use std::net::SocketAddr;
use std::path::PathBuf;

use anyhow::{bail, Context, Result};

#[derive(Clone, Debug)]
pub struct Config {
    pub http_addr: SocketAddr,
    /// Profiles, the Microsoft sign-in and settings are kept here.
    pub data_dir: PathBuf,
    /// UDP ports for WebRTC players (browsers and desktop apps), one each.
    pub rtc_ports: Vec<u16>,
    /// The app built for browsers, served to anyone who opens the server's address.
    pub web_dir: Option<PathBuf>,
    /// The apps of the same release (Android, Windows, Linux), offered at /download and used to
    /// update the apps from this server.
    pub apps_dir: Option<PathBuf>,
}

impl Config {
    pub fn from_env() -> Result<Config> {
        let var = |name: &str| std::env::var(name).ok().filter(|v| !v.trim().is_empty());
        Ok(Config {
            http_addr: var("ZEROPLAY_HTTP")
                .unwrap_or_else(|| "0.0.0.0:8080".to_owned())
                .parse()
                .context("ZEROPLAY_HTTP must look like 0.0.0.0:8080")?,
            data_dir: PathBuf::from(var("ZEROPLAY_DATA").unwrap_or_else(|| "zeroplay-data".to_owned())),
            rtc_ports: parse_ports(&var("ZEROPLAY_RTC_PORTS").unwrap_or_else(|| "50000-50009".to_owned()))
                .context("ZEROPLAY_RTC_PORTS must look like 50000-50009")?,
            web_dir: var("ZEROPLAY_WEB").map(PathBuf::from),
            apps_dir: var("ZEROPLAY_APPS").map(PathBuf::from),
        })
    }
}

/// `50000-50009` or `50000,50002`.
pub fn parse_ports(text: &str) -> Result<Vec<u16>> {
    let mut ports = Vec::new();
    for part in text.split(',').map(str::trim).filter(|p| !p.is_empty()) {
        match part.split_once('-') {
            Some((a, b)) => {
                let (a, b): (u16, u16) = (a.trim().parse()?, b.trim().parse()?);
                if b < a || b - a > 1000 {
                    bail!("bad range {part}");
                }
                ports.extend(a..=b);
            }
            None => ports.push(part.parse()?),
        }
    }
    if ports.is_empty() {
        bail!("no ports");
    }
    Ok(ports)
}
