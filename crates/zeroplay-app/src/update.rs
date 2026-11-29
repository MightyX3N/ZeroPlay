//! Keeps the app up to date by itself.
//!
//! At start it asks GitHub for the newest release. A newer one is downloaded
//! in the background, checked against the checksum GitHub publishes for the
//! file, and put in place of this program. It is used from the next start; the
//! page offers a restart.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{anyhow, bail, Context, Result};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use zeroplay_server::host::Host;

const LATEST: &str = "https://api.github.com/repos/MightyX3N/ZeroPlay/releases/latest";

#[cfg(windows)]
const PACKAGE: &str = "ZeroPlay-windows-x64.zip";
#[cfg(windows)]
const INSIDE: &str = "ZeroPlay/ZeroPlay.exe";
#[cfg(not(windows))]
const PACKAGE: &str = "ZeroPlay-linux-x64.tar.gz";
#[cfg(not(windows))]
const INSIDE: &str = "ZeroPlay/zeroplay";

/// The program file as it was before an update, kept until the next start.
fn old_file(exe: &Path) -> PathBuf {
    let mut name = exe.file_name().unwrap_or_default().to_os_string();
    name.push(".old");
    exe.with_file_name(name)
}

/// Starts the check in the background. Nothing here can stop the app from starting.
pub fn start(host: Arc<Host>, exe: PathBuf) {
    let _ = std::fs::remove_file(old_file(&exe));
    // Off for a build from source (it would replace itself with the release), or on request.
    // ZEROPLAY_UPDATE_URL points the check somewhere else, for trying the update out.
    let elsewhere = std::env::var("ZEROPLAY_UPDATE_URL").ok();
    if (cfg!(debug_assertions) && elsewhere.is_none()) || std::env::var_os("ZEROPLAY_NO_UPDATE").is_some() {
        return;
    }
    let latest = elsewhere.unwrap_or_else(|| LATEST.to_owned());
    std::thread::spawn(move || {
        let runtime = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
            Ok(runtime) => runtime,
            Err(_) => return,
        };
        if let Err(error) = runtime.block_on(update(&exe, &host, &latest)) {
            eprintln!("Update: {error:#}");
            host.set_update(json!({ "state": "failed", "error": format!("{error:#}") }));
        }
    });
}

async fn update(exe: &Path, host: &Host, latest: &str) -> Result<()> {
    let client = reqwest::Client::builder()
        .user_agent(concat!("ZeroPlay/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(15))
        .build()?;
    let release: Value = client
        .get(latest)
        .header("Accept", "application/vnd.github+json")
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .context("asking GitHub for the newest release")?
        .error_for_status()?
        .json()
        .await?;
    let tag = release["tag_name"].as_str().unwrap_or_default();
    let version = tag.trim_start_matches('v');
    if !newer(version, env!("CARGO_PKG_VERSION")) {
        return Ok(());
    }
    let asset = release["assets"]
        .as_array()
        .and_then(|assets| assets.iter().find(|a| a["name"] == PACKAGE))
        .ok_or_else(|| anyhow!("release {tag} has no {PACKAGE}"))?;
    let url = asset["browser_download_url"].as_str().context("the release file has no address")?;
    // GitHub's own checksum of the file it stores.
    let wanted = asset["digest"]
        .as_str()
        .and_then(|d| d.strip_prefix("sha256:"))
        .ok_or_else(|| anyhow!("GitHub gave no checksum for {PACKAGE}"))?
        .to_ascii_lowercase();

    host.set_update(json!({ "state": "downloading", "version": version }));
    let package = client
        .get(url)
        .timeout(Duration::from_secs(900))
        .send()
        .await
        .context("downloading the update")?
        .error_for_status()?
        .bytes()
        .await
        .context("downloading the update")?;
    let got = hex(&Sha256::digest(&package));
    if got != wanted {
        bail!("the downloaded update does not match GitHub's checksum");
    }

    let program = unpack(&package).context("opening the update")?;
    install(exe, &program).context("putting the update in place")?;
    println!("ZeroPlay {version} is in place and starts next time.");
    host.set_update(json!({ "state": "ready", "version": version }));
    Ok(())
}

/// The program file out of the release package.
#[cfg(windows)]
fn unpack(package: &[u8]) -> Result<Vec<u8>> {
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(package))?;
    let mut file = archive.by_name(INSIDE)?;
    let mut program = Vec::new();
    file.read_to_end(&mut program)?;
    Ok(program)
}

#[cfg(not(windows))]
fn unpack(package: &[u8]) -> Result<Vec<u8>> {
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(package));
    for entry in archive.entries()? {
        let mut entry = entry?;
        if entry.path()?.to_string_lossy() == INSIDE {
            let mut program = Vec::new();
            entry.read_to_end(&mut program)?;
            return Ok(program);
        }
    }
    bail!("{INSIDE} is not in the package")
}

/// A running program cannot be written over, but it can be renamed: the
/// running one steps aside as `.old` and the new one takes its name.
fn install(exe: &Path, program: &[u8]) -> Result<()> {
    if program.len() < 1_000_000 {
        bail!("the program in the update is too small to be right");
    }
    let mut name = exe.file_name().unwrap_or_default().to_os_string();
    name.push(".new");
    let fresh = exe.with_file_name(name);
    std::fs::write(&fresh, program).with_context(|| format!("writing {}", fresh.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&fresh, std::fs::Permissions::from_mode(0o755))?;
    }
    let old = old_file(exe);
    let _ = std::fs::remove_file(&old);
    std::fs::rename(exe, &old)?;
    if let Err(error) = std::fs::rename(&fresh, exe) {
        let _ = std::fs::rename(&old, exe);
        let _ = std::fs::remove_file(&fresh);
        return Err(error.into());
    }
    Ok(())
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// "0.10.0" is newer than "0.9.3". Anything that is not plain numbers is not newer.
fn newer(candidate: &str, current: &str) -> bool {
    let parts = |v: &str| v.split('.').map(|p| p.parse::<u64>().ok()).collect::<Option<Vec<_>>>();
    match (parts(candidate), parts(current)) {
        (Some(a), Some(b)) => a > b,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_compare_by_number() {
        assert!(newer("0.10.0", "0.9.3"));
        assert!(newer("0.3.0", "0.2.2"));
        assert!(newer("1.0.0", "0.9.9"));
        assert!(!newer("0.2.2", "0.2.2"));
        assert!(!newer("0.2.1", "0.2.2"));
        assert!(!newer("", "0.2.2"));
        assert!(!newer("0.3.0-beta", "0.2.2"));
    }

    #[test]
    fn the_new_program_takes_the_name_and_the_old_one_steps_aside() {
        let dir = std::env::temp_dir().join(format!("zeroplay-update-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("zeroplay");
        std::fs::write(&exe, b"old").unwrap();
        let program = vec![7u8; 1_500_000];
        install(&exe, &program).unwrap();
        assert_eq!(std::fs::read(&exe).unwrap(), program);
        assert_eq!(std::fs::read(old_file(&exe)).unwrap(), b"old");
        assert!(install(&exe, b"tiny").is_err());
        assert_eq!(std::fs::read(&exe).unwrap(), program);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(not(windows))]
    #[test]
    fn the_program_is_found_in_a_package() {
        let mut builder = tar::Builder::new(flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast()));
        for (path, body) in [("ZeroPlay/README.txt", &b"read me"[..]), (INSIDE, &b"the program"[..])] {
            let mut header = tar::Header::new_gnu();
            header.set_size(body.len() as u64);
            header.set_mode(0o755);
            header.set_cksum();
            builder.append_data(&mut header, path, body).unwrap();
        }
        let package = builder.into_inner().unwrap().finish().unwrap();
        assert_eq!(unpack(&package).unwrap(), b"the program");
    }
}
