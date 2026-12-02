//! What the server keeps between restarts: profiles, who is signed in on
//! which device, and the server's settings. One JSON file in the data folder,
//! written whole (to a temporary file first, so a crash never leaves half).

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

use anyhow::{bail, Context, Result};
use argon2::password_hash::{rand_core::OsRng, PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::Argon2;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Profile {
    pub id: String,
    pub name: String,
    /// The profile picture's colour ("#34d399").
    pub color: String,
    /// Argon2 hash of the PIN, when the profile has one.
    #[serde(default)]
    pub pin: Option<String>,
    /// May change the server's settings and other profiles.
    #[serde(default)]
    pub admin: bool,
    /// May open the console's own home screen (not only start games).
    #[serde(default = "yes")]
    pub xbox_home: bool,
    /// Store ids of games this profile may not start.
    #[serde(default)]
    pub blocked: Vec<String>,
    /// The controller setup (buttons, combos, touchpad, gyro, sticks), as
    /// the app made it. The server only keeps it.
    #[serde(default)]
    pub pads: serde_json::Value,
}

fn yes() -> bool {
    true
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    /// The console's own remote play picture.
    Xbox,
    /// A capture card on the server.
    Capture,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Quality {
    /// 1080p, the most data.
    High,
    /// 1080p, steadier on a weaker connection.
    Standard,
    /// 720p.
    Low,
}

impl Quality {
    pub fn parse(s: &str) -> Option<Quality> {
        match s {
            "high" => Some(Quality::High),
            "standard" => Some(Quality::Standard),
            "low" => Some(Quality::Low),
            _ => None,
        }
    }

    /// Higher is more picture.
    pub fn rank(self) -> u8 {
        match self {
            Quality::High => 2,
            Quality::Standard => 1,
            Quality::Low => 0,
        }
    }

    pub fn height(self) -> u32 {
        match self {
            Quality::High | Quality::Standard => 1080,
            Quality::Low => 720,
        }
    }

    /// Video bitrate in kbit/s at 60 frames a second.
    pub fn kbps(self) -> u32 {
        match self {
            Quality::High => 20_000,
            Quality::Standard => 10_000,
            Quality::Low => 5_000,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Settings {
    pub source: Source,
    /// The capture card's device ("/dev/video0").
    #[serde(default)]
    pub capture_device: Option<String>,
    /// Sound for the capture card: None = the card's own, or an ALSA card name.
    #[serde(default)]
    pub capture_audio: Option<String>,
    pub quality: Quality,
    /// 60 or 30.
    pub fps: u32,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            source: Source::Xbox,
            capture_device: None,
            capture_audio: None,
            quality: Quality::High,
            fps: 60,
        }
    }
}

#[derive(Default, Serialize, Deserialize)]
struct Data {
    #[serde(default)]
    profiles: Vec<Profile>,
    /// Device token -> profile id.
    #[serde(default)]
    sessions: HashMap<String, String>,
    #[serde(default)]
    settings: Settings,
}

pub struct Store {
    path: PathBuf,
    data: Mutex<Data>,
}

/// What can be changed on a profile.
#[derive(Default, Deserialize)]
pub struct ProfileChanges {
    pub name: Option<String>,
    pub color: Option<String>,
    /// Some("") removes the PIN.
    pub pin: Option<String>,
    pub admin: Option<bool>,
    #[serde(rename = "xboxHome")]
    pub xbox_home: Option<bool>,
    pub blocked: Option<Vec<String>>,
}

fn hash(pin: &str) -> Result<String> {
    let salt = SaltString::generate(&mut OsRng);
    Ok(Argon2::default()
        .hash_password(pin.as_bytes(), &salt)
        .map_err(|e| anyhow::anyhow!("{e}"))?
        .to_string())
}

fn verify(pin: &str, stored: &str) -> bool {
    PasswordHash::new(stored)
        .map(|h| Argon2::default().verify_password(pin.as_bytes(), &h).is_ok())
        .unwrap_or(false)
}

fn check_pin(pin: &str) -> Result<()> {
    if !(4..=8).contains(&pin.len()) || !pin.chars().all(|c| c.is_ascii_digit()) {
        bail!("A PIN is 4 to 8 digits.");
    }
    Ok(())
}

fn clean_name(name: &str) -> Result<String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 24 {
        bail!("A name is 1 to 24 characters.");
    }
    Ok(name.to_owned())
}

fn clean_color(color: &str) -> Result<String> {
    let c = color.trim();
    if c.len() == 7 && c.starts_with('#') && c[1..].chars().all(|ch| ch.is_ascii_hexdigit()) {
        Ok(c.to_ascii_lowercase())
    } else {
        bail!("A colour looks like #34d399.")
    }
}

pub fn new_token() -> String {
    format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple())
}

impl Store {
    pub fn load(dir: &std::path::Path) -> Result<Store> {
        std::fs::create_dir_all(dir).with_context(|| format!("making {}", dir.display()))?;
        let path = dir.join("zeroplay.json");
        let data = match std::fs::read_to_string(&path) {
            Ok(text) => serde_json::from_str(&text)
                .with_context(|| format!("{} is damaged", path.display()))?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Data::default(),
            Err(e) => return Err(e).with_context(|| format!("reading {}", path.display())),
        };
        Ok(Store {
            path,
            data: Mutex::new(data),
        })
    }

    fn save(&self, data: &Data) -> Result<()> {
        let text = serde_json::to_string_pretty(data)?;
        let tmp = self.path.with_extension("json.tmp");
        std::fs::write(&tmp, text)?;
        std::fs::rename(&tmp, &self.path)?;
        Ok(())
    }

    fn change<T>(&self, f: impl FnOnce(&mut Data) -> Result<T>) -> Result<T> {
        let mut data = self.data.lock().unwrap();
        let result = f(&mut data)?;
        self.save(&data)?;
        Ok(result)
    }

    pub fn needs_setup(&self) -> bool {
        self.data.lock().unwrap().profiles.is_empty()
    }

    pub fn profiles(&self) -> Vec<Profile> {
        self.data.lock().unwrap().profiles.clone()
    }

    pub fn profile(&self, id: &str) -> Option<Profile> {
        self.data.lock().unwrap().profiles.iter().find(|p| p.id == id).cloned()
    }

    pub fn settings(&self) -> Settings {
        self.data.lock().unwrap().settings.clone()
    }

    pub fn set_settings(&self, f: impl FnOnce(&mut Settings)) -> Result<Settings> {
        self.change(|d| {
            f(&mut d.settings);
            if d.settings.fps != 30 {
                d.settings.fps = 60;
            }
            Ok(d.settings.clone())
        })
    }

    /// Makes a profile. The first one is the admin. Returns its id.
    pub fn add_profile(&self, name: &str, color: &str, pin: Option<&str>) -> Result<String> {
        let name = clean_name(name)?;
        let color = clean_color(color)?;
        let pin = match pin.filter(|p| !p.is_empty()) {
            Some(p) => {
                check_pin(p)?;
                Some(hash(p)?)
            }
            None => None,
        };
        self.change(|d| {
            if d.profiles.iter().any(|p| p.name.eq_ignore_ascii_case(&name)) {
                bail!("There is already a profile called {name}.");
            }
            let id = uuid::Uuid::new_v4().simple().to_string();
            let first = d.profiles.is_empty();
            d.profiles.push(Profile {
                id: id.clone(),
                name,
                color,
                pin,
                admin: first,
                xbox_home: true,
                blocked: Vec::new(),
                pads: serde_json::Value::Null,
            });
            Ok(id)
        })
    }

    pub fn change_profile(&self, id: &str, c: ProfileChanges) -> Result<()> {
        let name = c.name.as_deref().map(clean_name).transpose()?;
        let color = c.color.as_deref().map(clean_color).transpose()?;
        let pin = match c.pin.as_deref() {
            Some("") => Some(None),
            Some(p) => {
                check_pin(p)?;
                Some(Some(hash(p)?))
            }
            None => None,
        };
        self.change(|d| {
            let admins = d.profiles.iter().filter(|p| p.admin).count();
            let p = d
                .profiles
                .iter_mut()
                .find(|p| p.id == id)
                .context("That profile is gone.")?;
            if c.admin == Some(false) && p.admin && admins == 1 {
                bail!("There has to be at least one admin.");
            }
            if let Some(n) = name {
                p.name = n;
            }
            if let Some(c) = color {
                p.color = c;
            }
            if let Some(pin) = pin {
                p.pin = pin;
            }
            if let Some(a) = c.admin {
                p.admin = a;
            }
            if let Some(x) = c.xbox_home {
                p.xbox_home = x;
            }
            if let Some(b) = c.blocked {
                p.blocked = b;
            }
            Ok(())
        })
    }

    pub fn set_pads(&self, id: &str, pads: serde_json::Value) -> Result<()> {
        self.change(|d| {
            let p = d.profiles.iter_mut().find(|p| p.id == id).context("That profile is gone.")?;
            p.pads = pads;
            Ok(())
        })
    }

    pub fn remove_profile(&self, id: &str) -> Result<()> {
        self.change(|d| {
            let p = d.profiles.iter().find(|p| p.id == id).context("That profile is gone.")?;
            if p.admin && d.profiles.iter().filter(|p| p.admin).count() == 1 {
                bail!("The last admin can't be removed.");
            }
            d.profiles.retain(|p| p.id != id);
            d.sessions.retain(|_, pid| pid != id);
            Ok(())
        })
    }

    /// Signs a device in to a profile. Returns the device's token.
    pub fn sign_in(&self, id: &str, pin: Option<&str>) -> Result<String> {
        let profile = self.profile(id).context("That profile is gone.")?;
        if let Some(stored) = &profile.pin {
            if !pin.is_some_and(|p| verify(p, stored)) {
                bail!("Wrong PIN.");
            }
        }
        let token = new_token();
        self.change(|d| {
            d.sessions.insert(token.clone(), id.to_owned());
            Ok(())
        })?;
        Ok(token)
    }

    pub fn session(&self, token: &str) -> Option<Profile> {
        let data = self.data.lock().unwrap();
        let id = data.sessions.get(token)?;
        data.profiles.iter().find(|p| &p.id == id).cloned()
    }

    pub fn sign_out(&self, token: &str) -> Result<()> {
        self.change(|d| {
            d.sessions.remove(token);
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> (Store, PathBuf) {
        let dir = std::env::temp_dir().join(format!("zp-store-{}", uuid::Uuid::new_v4()));
        (Store::load(&dir).unwrap(), dir)
    }

    #[test]
    fn the_first_profile_is_admin_and_pins_are_checked() {
        let (s, dir) = store();
        assert!(s.needs_setup());
        let mads = s.add_profile("Mads", "#34D399", Some("1234")).unwrap();
        let emma = s.add_profile("Emma", "#f472b6", None).unwrap();
        assert!(s.profile(&mads).unwrap().admin);
        assert!(!s.profile(&emma).unwrap().admin);
        assert_eq!(s.profile(&mads).unwrap().color, "#34d399");
        assert!(s.sign_in(&mads, Some("0000")).is_err());
        let token = s.sign_in(&mads, Some("1234")).unwrap();
        assert_eq!(s.session(&token).unwrap().name, "Mads");
        assert!(s.sign_in(&emma, None).is_ok());
        // Kept across a restart.
        let again = Store::load(&dir).unwrap();
        assert_eq!(again.session(&token).unwrap().id, mads);
        assert!(again.remove_profile(&mads).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn bad_names_pins_and_colours_are_refused() {
        let (s, dir) = store();
        assert!(s.add_profile("  ", "#34d399", None).is_err());
        assert!(s.add_profile("A", "green", None).is_err());
        assert!(s.add_profile("A", "#34d399", Some("12a4")).is_err());
        s.add_profile("A", "#34d399", None).unwrap();
        assert!(s.add_profile("a", "#34d399", None).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }
}
