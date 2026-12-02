//! The Microsoft account: signing in, the consoles on it, the games on each
//! console, and what they are running. Everything here goes through the
//! zeroplay-xbox crate.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use serde::Serialize;
use zeroplay_xbox::auth::{Auth, XboxToken};
use zeroplay_xbox::consoles::{self, Console};

/// A game installed on a console.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Game {
    /// The Store id (starting a game uses it).
    pub id: String,
    pub title_id: u64,
    pub name: String,
    /// Wide art with the game's name on it, for tiles.
    pub tile: Option<String>,
    /// Portrait cover.
    pub cover: Option<String>,
    /// Wide art without text, for backgrounds.
    pub hero: Option<String>,
    pub last_played: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Login {
    pub uri: String,
    pub code: String,
}

#[derive(Default)]
struct State {
    login: Option<Login>,
    login_error: Option<String>,
    consoles: Vec<Console>,
    consoles_at: Option<Instant>,
    /// Console id -> (when read, games).
    games: HashMap<String, (Instant, Vec<Game>)>,
    games_error: HashMap<String, String>,
    /// Console family ("Scarlett", "XboxOne") -> title id in front.
    playing: Vec<consoles::Playing>,
}

pub struct Account {
    pub auth: tokio::sync::Mutex<Auth>,
    pub http: zeroplay_xbox::reqwest::Client,
    state: Mutex<State>,
    signed: std::sync::atomic::AtomicBool,
    /// Called whenever something players can see changed.
    changed: Arc<dyn Fn() + Send + Sync>,
}

impl Account {
    pub async fn load(dir: &Path, changed: Arc<dyn Fn() + Send + Sync>) -> Result<Account> {
        let auth = Auth::load(dir.join("xbox-sign-in.json")).await?;
        let http = zeroplay_xbox::reqwest::Client::builder()
            .timeout(Duration::from_secs(20))
            .build()?;
        let signed = std::sync::atomic::AtomicBool::new(auth.is_signed_in() || crate::test_mode::on());
        Ok(Account {
            signed,
            auth: tokio::sync::Mutex::new(auth),
            http,
            state: Mutex::new(State::default()),
            changed,
        })
    }

    pub fn signed_in(&self) -> bool {
        self.signed.load(std::sync::atomic::Ordering::Relaxed)
    }

    pub fn login(&self) -> (Option<Login>, Option<String>) {
        let s = self.state.lock().unwrap();
        (s.login.clone(), s.login_error.clone())
    }

    /// Starts signing in: shows a code to enter at microsoft.com/link, and
    /// waits in the background until it was entered.
    pub async fn start_sign_in(self: &Arc<Self>) -> Result<()> {
        if self.state.lock().unwrap().login.is_some() {
            return Ok(());
        }
        let code = self.auth.lock().await.start_device_code().await?;
        {
            let mut s = self.state.lock().unwrap();
            s.login = Some(Login {
                uri: code.verification_uri.clone(),
                code: code.user_code.clone(),
            });
            s.login_error = None;
        }
        (self.changed)();
        let me = self.clone();
        tokio::spawn(async move {
            let result = me.auth.lock().await.finish_device_code(&code).await;
            {
                let mut s = me.state.lock().unwrap();
                s.login = None;
                s.login_error = result.as_ref().err().map(|e| format!("{e:#}"));
            }
            (me.changed)();
            if result.is_ok() {
                me.signed.store(true, std::sync::atomic::Ordering::Relaxed);
                (me.changed)();
                me.refresh_consoles(true).await;
            }
        });
        Ok(())
    }

    pub async fn sign_out(&self) -> Result<()> {
        self.auth.lock().await.sign_out().await?;
        self.signed.store(false, std::sync::atomic::Ordering::Relaxed);
        *self.state.lock().unwrap() = State::default();
        (self.changed)();
        Ok(())
    }

    pub async fn token(&self) -> Result<XboxToken> {
        let mut auth = self.auth.lock().await;
        if !auth.is_signed_in() {
            anyhow::bail!("Sign in with a Microsoft account first.");
        }
        auth.web_token().await
    }

    pub fn consoles(&self) -> Vec<Console> {
        self.state.lock().unwrap().consoles.clone()
    }

    pub fn console(&self, id: &str) -> Option<Console> {
        self.state.lock().unwrap().consoles.iter().find(|c| c.id == id).cloned()
    }

    pub fn games(&self, console: &str) -> Vec<Game> {
        self.state
            .lock()
            .unwrap()
            .games
            .get(console)
            .map(|(_, g)| g.clone())
            .unwrap_or_default()
    }

    pub fn games_error(&self, console: &str) -> Option<String> {
        self.state.lock().unwrap().games_error.get(console).cloned()
    }

    /// The title in front on a console of this type, from Xbox Live.
    pub fn playing_on(&self, console: &Console) -> Option<consoles::Playing> {
        let family = if console.console_type.starts_with("XboxSeries") {
            "Scarlett"
        } else {
            "XboxOne"
        };
        self.state
            .lock()
            .unwrap()
            .playing
            .iter()
            .find(|p| p.device == family)
            .cloned()
    }

    /// Reads the consoles again (at most every 10 s unless `force`), then
    /// what they run, then the games of any console not read yet.
    pub async fn refresh_consoles(self: &Arc<Self>, force: bool) {
        if crate::test_mode::on() {
            {
                let mut s = self.state.lock().unwrap();
                if s.consoles.is_empty() {
                    s.consoles = crate::test_mode::consoles();
                    for c in &s.consoles.clone() {
                        s.games.insert(c.id.clone(), (Instant::now(), crate::test_mode::games()));
                    }
                }
            }
            (self.changed)();
            return;
        }
        let fresh = self
            .state
            .lock()
            .unwrap()
            .consoles_at
            .is_some_and(|at| at.elapsed() < Duration::from_secs(10));
        if fresh && !force {
            return;
        }
        let result = async {
            let token = self.token().await?;
            let list = consoles::list(&self.http, &token).await?;
            let playing = consoles::playing(&self.http, &token).await.unwrap_or_default();
            anyhow::Ok((list, playing))
        }
        .await;
        match result {
            Ok((list, playing)) => {
                let missing: Vec<String> = {
                    let mut s = self.state.lock().unwrap();
                    s.consoles = list;
                    s.playing = playing;
                    s.consoles_at = Some(Instant::now());
                    s.consoles
                        .iter()
                        .filter(|c| !s.games.contains_key(&c.id))
                        .map(|c| c.id.clone())
                        .collect()
                };
                (self.changed)();
                for id in missing {
                    let me = self.clone();
                    tokio::spawn(async move { me.refresh_games(&id, false).await });
                }
            }
            Err(error) => println!("[xbox] could not read the consoles: {error:#}"),
        }
    }

    /// Reads the games installed on a console (at most every minute unless `force`).
    pub async fn refresh_games(&self, console: &str, force: bool) {
        if crate::test_mode::on() {
            return;
        }
        let fresh = self
            .state
            .lock()
            .unwrap()
            .games
            .get(console)
            .is_some_and(|(at, _)| at.elapsed() < Duration::from_secs(60));
        if fresh && !force {
            return;
        }
        let result = self.read_games(console).await;
        {
            let mut s = self.state.lock().unwrap();
            match result {
                Ok(games) => {
                    s.games_error.remove(console);
                    s.games.insert(console.to_owned(), (Instant::now(), games));
                }
                Err(error) => {
                    println!("[xbox] could not read the games on {console}: {error:#}");
                    s.games_error.insert(console.to_owned(), format!("{error:#}"));
                }
            }
        }
        (self.changed)();
    }

    async fn read_games(&self, console: &str) -> Result<Vec<Game>> {
        let token = self.token().await?;
        let mut apps = consoles::installed_apps(&self.http, &token, console).await?;
        apps.retain(|a| a.looks_like_a_game() && a.one_store_product_id.is_some());
        // Games only listed for cloud play are not installed (unless the
        // console names no drive for anything).
        if apps.iter().any(|a| a.on_a_drive()) {
            apps.retain(|a| a.on_a_drive());
        }
        apps.sort_by(|a, b| b.last_active_time.cmp(&a.last_active_time));
        apps.dedup_by(|a, b| a.one_store_product_id == b.one_store_product_id);
        let ids: Vec<u64> = apps.iter().map(|a| a.title_id).filter(|id| *id != 0).collect();
        let covers = consoles::title_art(&self.http, &token, &ids).await.unwrap_or_default();
        let mut games: Vec<Game> = apps
            .into_iter()
            .map(|a| Game {
                id: a.one_store_product_id.unwrap_or_default(),
                title_id: a.title_id,
                name: a.name.unwrap_or_else(|| "Game".to_owned()),
                tile: None,
                cover: covers.get(&a.title_id).cloned(),
                hero: None,
                last_played: a.last_active_time,
            })
            .collect();
        let store_ids: Vec<String> = games.iter().map(|g| g.id.clone()).collect();
        if let Ok(store) = consoles::store_art(&self.http, &store_ids).await {
            for g in games.iter_mut() {
                if let Some(art) = store.get(&g.id) {
                    g.tile = art.titled.clone().or_else(|| art.hero.clone());
                    g.hero = art.hero.clone();
                    if g.cover.is_none() {
                        g.cover = art.poster.clone().or_else(|| art.square.clone());
                    }
                }
            }
        }
        Ok(games)
    }

    pub async fn wake(&self, console: &str) -> Result<()> {
        if crate::test_mode::on() {
            for c in self.state.lock().unwrap().consoles.iter_mut().filter(|c| c.id == console) {
                c.power_state = "On".to_owned();
            }
            (self.changed)();
            return Ok(());
        }
        let token = self.token().await?;
        consoles::wake(&self.http, &token, console).await
    }

    pub async fn turn_off(&self, console: &str) -> Result<()> {
        if crate::test_mode::on() {
            for c in self.state.lock().unwrap().consoles.iter_mut().filter(|c| c.id == console) {
                c.power_state = "Off".to_owned();
            }
            (self.changed)();
            return Ok(());
        }
        let token = self.token().await?;
        consoles::turn_off(&self.http, &token, console).await
    }

    pub async fn launch(&self, console: &str, game: &str) -> Result<()> {
        if crate::test_mode::on() {
            println!("[test] launch {game} on {console}");
            return Ok(());
        }
        let token = self.token().await?;
        consoles::launch(&self.http, &token, console, game)
            .await
            .context("The console did not start the game")
    }
}
