"use strict";

// ── Small helpers ────────────────────────────────────────────────────────────

const $ = (id) => document.getElementById(id);
const show = (el, on) => el.classList.toggle("hidden", !on);
const screens = ["home", "login", "setup", "notsetup", "signin", "waking", "stream"];
function showScreen(name) {
  for (const s of screens) show($(s), s === name);
  if (name !== "home" && typeof dialogResolve !== "undefined" && dialogResolve) closeDialog(null);
  // A text field on a screen that is now hidden must not keep the focus:
  // on iOS that takes the controller input away from the page.
  const active = document.activeElement;
  if (active && active !== document.body && active.closest && active.closest(".hidden")) active.blur();
  if (name !== "stream" && name !== "home" && typeof ensureFocus === "function") setTimeout(ensureFocus, 0);
}

let toastTimer = 0;
function toast(message, info) {
  const el = $("toast");
  el.textContent = message;
  el.classList.toggle("info", !!info);
  show(el, true);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => show(el, false), 6000);
}

// Xbox button bits (same as the server's).
const BTN = {
  nexus: 2, menu: 4, view: 8, a: 16, b: 32, x: 64, y: 128,
  up: 256, down: 512, left: 1024, right: 2048, lb: 4096, rb: 8192, ls: 16384, rs: 32768,
};
// Browser "standard" gamepad layout, button index → Xbox bit.
const STANDARD = [BTN.a, BTN.b, BTN.x, BTN.y, BTN.lb, BTN.rb, 0, 0, BTN.view, BTN.menu, BTN.ls, BTN.rs,
  BTN.up, BTN.down, BTN.left, BTN.right, BTN.nexus];
const KEYBOARD_LOCAL = 9;

// ── Connection to the server ────────────────────────────────────────────────

let ws = null;
let status = null;
let lastError = "";
let seenStatus = false;
let prevStreamState = "";

function send(message) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
}

// ── Getting in: the password ────────────────────────────────────────────────

let requestsOpen = false;
let requestMode = false;

async function checkAccess() {
  try {
    const response = await fetch("/api/access", { cache: "no-store" });
    const access = await response.json();
    requestsOpen = !!access.requestsOpen;
    if (access.verdict === "ok") return connect();
    if (access.verdict === "loginNeeded") {
      setRequestMode(false);
      showScreen("login");
      // No automatic focus on phones: a text field that keeps the focus after
      // logging in takes the controller input away from the page on iOS.
      if (window.matchMedia("(pointer: fine)").matches) $("login-name").focus();
    } else {
      showScreen("notsetup");
    }
  } catch {
    setTimeout(checkAccess, 2000);
  }
}

async function postForm(url, body) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (response.ok) return null;
  const answer = await response.json().catch(() => ({}));
  return answer.error || "That did not work.";
}

function setRequestMode(on) {
  requestMode = on;
  $("login-title").textContent = on ? "Request access" : "ZeroPlay";
  show($("login-intro"), on);
  $("login-submit").textContent = on ? "Send request" : "Log in";
  $("login-switch").textContent = on ? "Back to log in" : "Request access";
  show($("login-switch"), requestsOpen || on);
  $("login-password").autocomplete = on ? "new-password" : "current-password";
  show($("login-error"), false);
  show($("login-done"), false);
}

$("login-switch").onclick = () => setRequestMode(!requestMode);

$("login-form").onsubmit = async (event) => {
  event.preventDefault();
  const body = { name: $("login-name").value, password: $("login-password").value };
  const error = await postForm(requestMode ? "/api/request" : "/api/login", body);
  show($("login-error"), !!error);
  $("login-error").textContent = error || "";
  if (error) return;
  $("login-password").value = "";
  // Give the focus back to the page, or iOS keeps sending input to the
  // (now hidden) text field and the controller is never seen.
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  if (requestMode) {
    setRequestMode(false);
    show($("login-done"), true);
    $("login-done").textContent = "Request sent. You can log in once the admin approves it.";
  } else {
    checkAccess();
  }
};

$("setup-form").onsubmit = async (event) => {
  event.preventDefault();
  const password = $("setup-password").value;
  let error = password !== $("setup-again").value ? "The two passwords are not the same." : null;
  if (!error) error = await postForm("/api/setup", { name: $("setup-name").value, password });
  show($("setup-error"), !!error);
  $("setup-error").textContent = error || "";
  if (!error) $("setup-password").value = $("setup-again").value = "";
};


// ── Profiles (admins) ───────────────────────────────────────────────────────

let profilesOpen = false;
let lastAdmin = "";
let editing = null;

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
}

function renderProfiles(s) {
  const admin = s && s.admin;
  const timeRequests = (admin && admin.timeRequests) || [];
  const waitingCount = admin ? admin.requests.length + timeRequests.length : 0;
  show($("requests-badge"), waitingCount > 0);
  show($("people-badge"), waitingCount > 0);
  $("people-badge").textContent = String(waitingCount);
  $("people-badge").className = "count alert" + (waitingCount ? "" : " hidden");
  if (!admin) return;
  const key = JSON.stringify(admin) + "|" + editing;
  if (key === lastAdmin) return;
  lastAdmin = key;
  $("allow-requests").checked = admin.settings.allowRequests;
  $("timed-play").checked = admin.settings.timedPlay;
  $("turn-minutes").value = String(admin.settings.turnMinutes);
  if ($("turn-minutes").value !== String(admin.settings.turnMinutes)) {
    $("turn-minutes").append(el("option", { value: admin.settings.turnMinutes, textContent: `${admin.settings.turnMinutes} minutes` }));
    $("turn-minutes").value = String(admin.settings.turnMinutes);
  }

  show($("requests-box"), admin.requests.length + timeRequests.length > 0);
  $("requests").replaceChildren(
    ...admin.requests.map((r) => el("div", { className: "item" },
      el("div", { className: "item-head" },
        el("span", { className: "name", textContent: `${r.name} wants a profile` }),
        el("button", { className: "btn primary small", textContent: "Approve", onclick: () => send({ t: "adminAnswer", id: r.id, approve: true }) }),
        el("button", { className: "btn danger small", textContent: "Reject", onclick: () => send({ t: "adminAnswer", id: r.id, approve: false }) })))),
    ...timeRequests.map((r) => el("div", { className: "item" },
      el("div", { className: "item-head" },
        el("span", { className: "name", textContent: `${r.name} asks for ${r.minutes} more minutes` }),
        el("button", { className: "btn primary small", textContent: "Give time", onclick: () => send({ t: "adminAnswerTime", id: r.id, approve: true }) }),
        el("button", { className: "btn danger small", textContent: "No", onclick: () => send({ t: "adminAnswerTime", id: r.id, approve: false }) })))));

  const me = s.you && s.you.profile && s.you.profile.id;
  const listHadFocus = $("profile-list").contains(document.activeElement);
  $("profile-list").replaceChildren(...admin.profiles.map((p) => {
    const head = el("div", { className: "item-head" },
      el("span", { className: "name", textContent: p.name }),
      p.admin ? el("span", { className: "tag", textContent: "Admin" }) : null,
      p.id === me ? el("span", { className: "tag", textContent: "You" }) : null,
      el("button", { className: "btn secondary small", textContent: editing === p.id ? "Close" : "Edit", onclick: () => { editing = editing === p.id ? null : p.id; renderProfiles(status); } }));
    const item = el("div", { className: "item" }, head);
    if (editing === p.id) item.append(profileEditor(p, p.id === me));
    return item;
  }));
  if (listHadFocus) { const again = firstFocus($("profile-list")); if (again) again.focus({ preventScroll: true }); }
}

function profileEditor(p, isMe) {
  const name = el("input", { value: p.name, maxLength: 24, ariaLabel: "Name" });
  const password = el("input", { type: "password", placeholder: "New password (leave empty to keep)", minLength: 8, autocomplete: "new-password", ariaLabel: "New password" });
  const admin = el("input", { type: "checkbox", checked: p.admin });
  const home = el("input", { type: "checkbox", checked: p.xboxHome });
  // Games: all, or a chosen list.
  const allGames = (status && status.allGames) || [];
  const everyGame = el("input", { type: "checkbox", checked: !p.games });
  const gameBoxes = allGames.map((g) => ({ id: g.id, box: el("input", { type: "checkbox", checked: !!(p.games && p.games.includes(g.id)) }), name: g.name }));
  const gameList = el("div", { className: "game-checks" },
    ...(allGames.length
      ? gameBoxes.map((g) => el("label", { className: "check" }, g.box, g.name))
      : [el("p", { className: "muted small", textContent: "No games found yet. They show up once a console is on or in standby." })]));
  show(gameList, !everyGame.checked);
  everyGame.onchange = () => show(gameList, !everyGame.checked);
  const quality = el("select", { ariaLabel: "Highest quality" },
    ...["max", "high", "medium", "low"].map((q) => el("option", { value: q, textContent: q[0].toUpperCase() + q.slice(1), selected: p.maxQuality === q })));
  const save = el("button", { className: "btn primary small", textContent: "Save", onclick: () => {
    const changes = { name: name.value, admin: admin.checked, xboxHome: home.checked, maxQuality: quality.value,
      games: everyGame.checked ? null : gameBoxes.filter((g) => g.box.checked).map((g) => g.id) };
    if (password.value) changes.password = password.value;
    send({ t: "adminUpdate", id: p.id, changes });
    editing = null;
  } });
  const remove = el("button", { className: "btn danger small", textContent: "Delete profile", onclick: () => {
    confirmAsk(`Delete the profile "${p.name}"?`, "They are logged out everywhere. This cannot be undone.", "Delete profile", true).then((yes) => { if (yes) send({ t: "adminDelete", id: p.id }); });
  } });
  return el("div", { className: "edit" },
    el("label", { className: "field" }, "Name", name),
    el("label", { className: "field" }, "Password", password),
    el("label", { className: "check" }, admin, "Admin (manages profiles and remote access)"),
    el("label", { className: "check" }, home, "May open Xbox Home and press the Xbox button"),
    el("label", { className: "field" }, "Highest stream quality", quality),
    el("label", { className: "check full" }, everyGame, "May play every game"),
    el("div", { className: "full" }, gameList),
    el("div", { className: "item-actions full" }, save, isMe ? null : remove));
}

$("allow-requests").onchange = (event) => send({ t: "adminAllowRequests", allow: event.target.checked });
const sendTimedPlay = () => send({ t: "adminTimedPlay", enabled: $("timed-play").checked, minutes: Number($("turn-minutes").value) });
$("timed-play").onchange = sendTimedPlay;
$("turn-minutes").onchange = sendTimedPlay;
$("add-profile").onsubmit = (event) => {
  event.preventDefault();
  send({ t: "adminCreate", name: $("add-name").value, password: $("add-password").value, admin: $("add-admin").checked });
  $("add-name").value = $("add-password").value = "";
  $("add-admin").checked = false;
};

function connect() {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  ws = new WebSocket(`${proto}//${location.host}/ws`);
  ws.binaryType = "arraybuffer";
  ws.onopen = () => {
    const name = localStorage.getItem("zp-name");
    if (name) send({ t: "name", name });
  };
  ws.onmessage = (event) => {
    if (event.data instanceof ArrayBuffer) {
      if (feed) feed.push(event.data);
      return;
    }
    const message = JSON.parse(event.data);
    if (message.t === "status") onStatus(message);
    else if (message.t === "answer") onAnswer(message.sdp);
    else if (message.t === "rumble") onRumble(message);
    else if (message.t === "error") toast(message.message);
    else if (message.t === "loggedOut") ws.close();
    else if (message.t === "notice") onNotice(message);
  };
  ws.onclose = () => {
    $("console-name").textContent = "Lost the connection to the server, retrying…";
    stopWatching();
    setTimeout(checkAccess, 2000);
  };
}

// ── What the server tells us ────────────────────────────────────────────────

let selected = null;
let wantWatch = false;

let remoteOpen = false;

function renderRemote(s) {
  if (!s) return;
  const p = s.playit || { state: "off" };
  // Only an admin at home (or whoever does the first setup) links or unlinks playit.
  const home = !!(s.you && s.you.home) && (!!s.admin || !s.setupDone);
  show($("remote-off"), home && (p.state === "off" || p.state === "failed"));
  show($("remote-claiming"), p.state === "claiming");
  show($("remote-running"), p.state === "running");
  show($("remote-away"), !home);
  show($("btn-playit-disconnect"), home && p.state !== "off");
  const main = p.secure || p.web;
  show($("remote-address-box"), !!main);
  show($("remote-waiting"), p.state === "running" && !main);
  if (main) {
    $("remote-address").href = main;
    $("remote-address").textContent = main.replace(/^https?:\/\//, "");
  }
  show($("remote-secure-tip"), !!p.secure);
  show($("remote-plain"), !!(p.secure && p.web));
  if (p.secure && p.web) $("remote-plain").textContent = `Also reachable without https at ${p.web.replace(/^https?:\/\//, "")}`;
  show($("remote-reason"), !!p.reason);
  $("remote-reason").textContent = p.reason || "";
  show($("remote-note"), !!p.note);
  $("remote-note").textContent = p.note || "";
  $("btn-playit-disconnect").textContent = p.state === "claiming" ? "Cancel" : "Unlink";
  show($("remote-error"), !!p.error);
  $("remote-error").textContent = p.error || "";
  if (p.url) {
    $("remote-link").href = p.url;
    $("remote-link").textContent = p.url.replace(/^https?:\/\//, "");
  }
}

$("btn-playit-connect").onclick = () => send({ t: "playitConnect" });
$("btn-playit-disconnect").onclick = () => {
  if (status && status.playit && status.playit.state === "claiming") return send({ t: "playitDisconnect" });
  confirmAsk("Unlink playit.gg?", "ZeroPlay will no longer be reachable from outside your home.", "Unlink", true).then((yes) => { if (yes) send({ t: "playitDisconnect" }); });
};

function onStatus(s) {
  status = s;
  renderRemote(s);
  renderProfiles(s);
  $("me-name").textContent = (s.you && s.you.profile && s.you.profile.name) || "Setup";
  $("me-initial").textContent = ((s.you && s.you.profile && s.you.profile.name) || "?").trim().charAt(0).toUpperCase() || "?";
  const stream = s.stream;
  // Show a failure when it happens, not again on every page load.
  if (stream.state === "failed" && stream.error !== lastError && seenStatus) toast(stream.error);
  lastError = stream.state === "failed" ? stream.error : "";
  seenStatus = true;
  // Opened from an app to play: join the stream it started (or start it).
  if (autoPlay && s.signedIn && (s.consoles || []).length) {
    autoPlay = false;
    wantWatch = true;
    if (stream.state === "idle" || stream.state === "failed") setTimeout(play, 0);
  }

  if (!s.signedIn) {
    stopWatching();
    renderSignin(s);
    showScreen("signin");
    return;
  }
  if (!s.setupDone) {
    showScreen("setup");
    return;
  }
  if (stream.state === "starting") {
    prevStreamState = "starting";
    renderWaking(stream);
    if (!watching()) showScreen("waking");
    else {
      // Restarting under the players (for example a quality change).
      show($("reconnecting"), true);
      $("reconnect-text").textContent = stream.step === "Changing quality" ? "Changing quality…" : `${stream.step}…`;
    }
    return;
  }
  const reconnecting = stream.state === "reconnecting";
  if (reconnecting) prevStreamState = "reconnecting";
  show($("reconnecting"), reconnecting && watching());
  if (reconnecting) $("reconnect-text").textContent = `Lost the connection to the Xbox. The game was paused. Reconnecting (try ${stream.attempt} of 3)…`;
  if ((stream.state === "live" || (reconnecting && watching())) && wantWatch) {
    // The Xbox stream was started again under us (quality change or
    // reconnect): start the video connection fresh too, so nothing buffered
    // from before puts the picture and sound behind.
    if (watching() && stream.state === "live" && (prevStreamState === "starting" || prevStreamState === "reconnecting")) {
      refreshVideo();
    }
    prevStreamState = stream.state;
    if (!watching()) startWatching();
    renderMenu();
    renderTurnChip(s);
    showScreen("stream");
    return;
  }
  if (stream.state !== "live" && !reconnecting) {
    stopWatching();
    wantWatch = false;
  }
  // Nothing to draw while the page is not on screen (another tab, or minimised).
  showScreen("home");
  applyLayer();
  if (!document.hidden) renderHome(s);
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && status && !$("home").classList.contains("hidden")) renderHome(status);
});

function renderSignin(s) {
  show($("signin-start"), !s.login);
  show($("signin-code"), !!s.login);
  if (s.login) {
    $("signin-value").textContent = s.login.code;
    $("signin-link").href = s.login.uri;
    $("signin-link").textContent = s.login.uri.replace(/^https?:\/\//, "");
  }
  show($("signin-error"), !!s.loginError);
  $("signin-error").textContent = s.loginError || "";
}

const STEPS = ["Waking console", "Starting stream", "Authorizing", "Connecting"];
const STEP_NAMES = ["Waking the Xbox", "Starting the stream", "Starting the game", "Connecting your controller"];
function renderWaking(stream) {
  const launched = lastLaunched && Date.now() - lastLaunched.at < 120000 ? lastLaunched.game : null;
  $("waking-title").textContent = launched ? launched.name : stream.consoleName;
  $("waking-step").textContent = `On ${stream.consoleName}`;
  const art = launched && (launched.square || launched.image || launched.hero);
  const cover = $("waking-art");
  cover.classList.toggle("none", !art);
  cover.style.backgroundImage = art ? `url("${art}")` : "";
  cover.textContent = art ? "" : (launched ? launched.name : stream.consoleName);
  if (!art) cover.style.setProperty("--hue", hueOf(launched ? launched.name : stream.consoleName || "Xbox"));
  const now = Math.max(0, STEPS.indexOf(stream.step));
  $("waking-steps").replaceChildren(...STEPS.map((step, i) => {
    const li = document.createElement("li");
    li.textContent = STEP_NAMES[i];
    li.className = i < now ? "done" : i === now ? "now" : "";
    return li;
  }));
  $("waking-bar").style.width = `${Math.round(((now + 0.5) / STEPS.length) * 100)}%`;
}

function powerText(power) {
  if (power === "On") return "On";
  if (power === "ConnectedStandby") return "Asleep";
  if (power === "Off") return "Off";
  return power || "Unknown";
}

// ── Home ─────────────────────────────────────────────────────────────────────
// Who is here and the console at the top, the last games as cover cards, and
// the ways onward as round buttons.

const JUMP_COUNT = 10;
let gamesKey = "";
let lastLaunched = null; // { game, at }
let phoneTab = "recent";
const upright = window.matchMedia("(max-aspect-ratio: 1/1)");

function gamesOf(s, consoleId) {
  return ((s.games || {})[consoleId]) || [];
}

// A steady colour per name, for games without a cover.
function hueOf(text) {
  let h = 0;
  for (const c of String(text)) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

// "Yesterday", "3 days ago", "Last week": when something was last played.
function ago(ms) {
  if (!ms) return "";
  const days = Math.floor((Date.now() - ms) / 86400000);
  if (days < 1) return "Today";
  if (days < 2) return "Yesterday";
  if (days < 7) return `${days} days ago`;
  if (days < 14) return "Last week";
  if (days < 30) return `${Math.floor(days / 7)} weeks ago`;
  if (days < 60) return "Last month";
  if (days < 365) return `${Math.floor(days / 30)} months ago`;
  return "Over a year ago";
}

// Every game on every console once: { g, console, at } with `at` the last
// time it was played (started by this profile here, or on the console itself).
function allEntries(s) {
  const mine = new Map(((s.recent || [])).map((r) => [r.game, r.at * 1000]));
  const seen = new Map();
  for (const c of s.consoles || []) {
    for (const g of gamesOf(s, c.id)) {
      // Only what was started through ZeroPlay: the console's own "last active" time is not when a game was played.
      const at = mine.get(g.id) || 0;
      const old = seen.get(g.id);
      if (!old || (c.id === selected && old.console !== selected)) seen.set(g.id, { g, console: c.id, at: Math.max(at, old ? old.at : 0) });
    }
  }
  return [...seen.values()];
}

const consoleKind = (s, id) => "Xbox";
const runningTitle = (s) => (s.stream.state === "live" ? (s.stream.title || "") : "");

function gameCard(entry, s, inLibrary) {
  const g = entry.g;
  const running = !!runningTitle(s) && g.name === runningTitle(s) && s.stream.consoleId === entry.console;
  const card = el("button", { className: "card" });
  card.dataset.game = g.id;
  card.dataset.running = running ? "1" : "";
  card.setAttribute("aria-label", `Play ${g.name}`);
  const art = g.square || g.image || g.hero;
  const cover = el("span", { className: "cover" + (art ? "" : " none") });
  if (art) cover.style.backgroundImage = `url("${art}")`;
  else {
    cover.style.setProperty("--hue", hueOf(g.name));
    cover.textContent = g.name;
  }
  card.append(cover);
  inLibrary = inLibrary || upright.matches;
  if (running && !inLibrary) card.append(el("span", { className: "tag", textContent: "Running now" }));
  const names = s.players.map((p) => p.name);
  const playing = names.length ? `${names.length > 1 ? names.slice(0, -1).join(", ") + " and " : ""}${names[names.length - 1]} playing` : "";
  const sub = running && inLibrary ? "Running now" : running && playing ? playing : (ago(entry.at) || "Installed");
  card.append(el("span", { className: "plate" },
    el("span", { className: "title", textContent: g.name }),
    el("span", { className: "sub", textContent: sub }),
    el("span", { className: "on", textContent: consoleKind(s, entry.console) })));
  card.dataset.hero = g.hero || g.image || "";
  card.onclick = () => launchGame(g, entry.console);
  card.onfocus = () => { showBackdrop(card.dataset.hero); $("hint-a").textContent = running ? "Continue" : "Play"; };
  return card;
}

// The focused game's picture, dimmed, behind Home.
function showBackdrop(url) {
  const backdrop = $("hero-art");
  if (url && theme.art) backdrop.style.backgroundImage = `url("${url}")`;
  backdrop.classList.toggle("on", !!url && theme.art);
}

// Puts new children in place without losing the focus the player had.
function swapKeyed(box, nodes, attr) {
  const active = document.activeElement;
  const had = active && box.contains(active) ? (active.dataset[attr] || "") : null;
  box.replaceChildren(...nodes);
  if (had === null) return;
  const again = [...box.querySelectorAll("button, a, input, select")].find((c) => (c.dataset[attr] || "") === had) || box.querySelector("button");
  if (again) again.focus({ preventScroll: true });
}
const swapCards = (box, cards) => swapKeyed(box, cards, "game");

const myName = (s) => (s.you && s.you.profile && s.you.profile.name) || "";
const initial = (name) => (name || "?").trim().charAt(0).toUpperCase() || "?";

let avatarsKey = "";
function renderAvatars(s) {
  const me = s.you && s.you.profile;
  const others = (s.people || []).filter((p) => !me || p.id !== me.id);
  const key = JSON.stringify([me && me.name, others.map((p) => p.name)]);
  if (key === avatarsKey) return;
  avatarsKey = key;
  const face = (name, cls) => {
    const b = el("button", { className: "avatar" + cls, textContent: initial(name) });
    b.dataset.key = name;
    b.setAttribute("aria-label", name);
    b.onclick = () => openLayer("who");
    return b;
  };
  const add = el("button", { className: "avatar add", textContent: "+" });
  add.dataset.key = "+";
  add.setAttribute("aria-label", "Add a player");
  add.onclick = () => openLayer("who");
  swapKeyed($("avatars"), [face(me ? me.name : "Setup", " me"), ...others.slice(0, 4).map((p) => face(p.name, "")), add], "key");
}

function renderHome(s) {
  const consoles = s.consoles || [];
  if (!consoles.find((c) => c.id === selected)) {
    const liveId = s.stream.state === "live" && s.stream.consoleId;
    selected = liveId || (consoles.find((c) => c.remotePlay) || consoles[0] || {}).id || null;
  }
  const current = consoles.find((c) => c.id === selected);
  const live = s.stream.state === "live";
  document.body.classList.toggle("is-admin", !!s.admin || !s.setupDone);

  $("console-name").textContent = current ? `${current.name} · ${powerText(current.power)}` : "No console found";
  $("console-info").textContent = "";
  $("power-dot").className = "dot " + (current && current.power === "On" ? "on" : current && current.power === "ConnectedStandby" ? "standby" : "");
  $("server-name").textContent = `Server: ${s.thisDevice ? "This device" : location.hostname}`;

  renderAvatars(s);
  renderJump(s, current);
  if (layer() === "library") renderLibrary(s);
  if (layer() === "who") renderWho(s);
  renderConsoles(s);
  renderServers(s);
  renderAddons(s);
  const me = s.you && s.you.profile;
  $("settings-who").textContent = me ? `Signed in as ${me.name}${me.admin ? " · Admin" : ""}` : "";
  $("about-version").textContent = s.version ? `ZeroPlay ${s.version}` : "ZeroPlay";
  ensureFocus();
}

// "Jump back in": the last games this profile played, on any console, then a card to all of them.
function renderJump(s, current) {
  const all = allEntries(s);
  const timed = all.some((e) => e.at);
  const recent = (timed ? [...all].sort((a, b) => b.at - a.at) : all).slice(0, JUMP_COUNT);
  const tab = upright.matches ? phoneTab : "recent";
  const shown = tab === "recent" ? recent : tab === "installed" ? all : [];
  const note = current ? ((s.gamesNote || {})[current.id] || "") : "";
  const name = myName(s);
  $("games-count").textContent = `The last ${JUMP_COUNT} games ${name ? name + " " : ""}played, on any console`;
  for (const b of $("phone-tabs").children) b.classList.toggle("active", b.dataset.tab === phoneTab);
  show($("games-note"), !!note && all.length > 0);
  $("games-note").textContent = note;
  show($("game-tiles"), shown.length > 0);
  show($("no-games"), shown.length === 0);
  if (!shown.length) {
    if (tab === "missing") {
      $("empty-title").textContent = "Not available yet";
      $("empty-text").textContent = "Games you own that are not installed will show here.";
      show($("btn-wake"), false);
    } else {
      $("empty-title").textContent = current ? `No games from ${current.name} yet` : "No console found";
      $("empty-text").textContent = current
        ? (note || (current.power === "On"
          ? "Its list of games is on the way."
          : "The console has to be on or asleep (not fully shut down) for its games to show."))
        : (s.consoleError || "Turn on remote features on your Xbox (Settings › Devices & connections › Remote features). Options (≡) has Look for consoles.");
      show($("btn-wake"), !!current && current.power !== "On");
    }
    showBackdrop("");
  }
  const key = [tab, runningTitle(s), all.length,
    s.players.map((p) => p.name).join(),
    ...shown.map((e) => `${e.g.id}\u0001${e.g.name}\u0001${e.g.square || e.g.image || ""}\u0001${ago(e.at)}`)].join("\u0002");
  if (key === gamesKey) return;
  gamesKey = key;
  const cards = shown.map((e) => gameCard(e, s, false));
  if (tab === "recent" && all.length) {
    const more = el("button", { className: "card more" },
      el("span", { className: "big", textContent: "All games" }),
      el("span", { className: "muted", textContent: `${all.length} in the library` }));
    more.setAttribute("aria-label", "All games");
    more.onclick = () => openLayer("library");
    more.onfocus = () => { showBackdrop(""); $("hint-a").textContent = "Open"; };
    cards.push(more);
  }
  swapCards($("game-tiles"), cards);
}
for (const b of $("phone-tabs").children) b.onclick = () => { phoneTab = b.dataset.tab; gamesKey = ""; if (status) renderHome(status); };
upright.addEventListener("change", () => { gamesKey = ""; if (status) renderHome(status); });

// ── Library ──────────────────────────────────────────────────────────────────
// Every game, one entry per addon on the side (the list scrolls when long).

const SHOWS = ["everything", "installed", "not installed", "locked"];
const SORTS = ["last played", "name"];
let libSource = "xbox";
let libShow = 0;
let libSort = 0;
let libFilter = "";
let libKey = "";
let libSideKey = "";

function librarySources(s) {
  const n = allEntries(s).length;
  return [{ id: "all", name: "All games", count: n }, { id: "xbox", name: "Xbox", count: n, dot: true }];
}

function renderLibrary(s) {
  const sources = librarySources(s);
  if (!sources.find((x) => x.id === libSource)) libSource = "xbox";
  const sideKey = libSource + "|" + sources.map((x) => `${x.id}\u0001${x.count}`).join("\u0002");
  if (sideKey !== libSideKey) {
    libSideKey = sideKey;
    swapKeyed($("lib-sources"), sources.map((x) => {
      const item = el("button", { className: "source" + (x.id === libSource ? " active" : "") },
        x.dot ? el("span", { className: "dot plain" }) : null,
        el("span", { className: "name", textContent: x.name }),
        el("span", { className: "n", textContent: String(x.count) }));
      item.dataset.key = x.id;
      item.onclick = () => { libSource = x.id; libKey = ""; renderLibrary(status); };
      item.onfocus = () => { if (libSource !== x.id) item.onclick(); };
      return item;
    }), "key");
  }
  const source = sources.find((x) => x.id === libSource);
  let games = allEntries(s);
  const total = games.length;
  $("lib-count").textContent = `${source.id === "all" ? "All games" : source.name} · ${total} game${total === 1 ? "" : "s"} · ${total} installed`;
  $("lib-show").textContent = `Show: ${SHOWS[libShow]}`;
  $("lib-sort").textContent = `Sort: ${SORTS[libSort]}`;
  if (libShow >= 2) games = [];
  const wanted = libFilter.trim().toLowerCase();
  if (wanted) games = games.filter((e) => e.g.name.toLowerCase().includes(wanted));
  if (libSort === 1) games = [...games].sort((a, b) => a.g.name.localeCompare(b.g.name));
  else if (games.some((e) => e.at)) games = [...games].sort((a, b) => b.at - a.at);
  show($("lib-empty"), games.length === 0);
  $("lib-empty").textContent = libShow === 2 ? "Not available yet: games you own that are not installed will show here."
    : libShow === 3 ? "Not available yet: games whose subscription has ended will show here, locked."
    : wanted ? `No game matches "${libFilter.trim()}". Choose the search button again to clear it.`
    : "The console has to be on or asleep for its games to show.";
  const key = [libSource, libShow, libSort, wanted, runningTitle(s), ...games.map((e) => `${e.g.id}\u0001${e.g.name}\u0001${e.g.square || e.g.image || ""}\u0001${ago(e.at)}`)].join("\u0002");
  if (key === libKey) return;
  libKey = key;
  swapCards($("game-grid"), games.map((e) => gameCard(e, s, true)));
}

function cycleSource(step) {
  if (!status) return;
  const ids = librarySources(status).map((x) => x.id);
  libSource = ids[(ids.indexOf(libSource) + step + ids.length) % ids.length];
  libKey = "";
  renderLibrary(status);
}

async function searchGames() {
  const text = await ask({ title: "Search", input: { placeholder: "Name of a game", value: libFilter }, options: [{ label: "Search", value: "ok" }, { label: "Show everything", value: "clear" }, { label: "Cancel", value: null }] });
  if (text === null) return;
  libFilter = text === "clear" ? "" : text;
  libKey = "";
  if (layer() !== "library") openLayer("library", true);
  else if (status) renderLibrary(status);
  const first = $("game-grid").firstElementChild;
  if (first) focusEl(first);
}
$("btn-search").onclick = searchGames;
$("lib-search").onclick = searchGames;
$("lib-show").onclick = () => { libShow = (libShow + 1) % SHOWS.length; if (status) renderLibrary(status); };
$("lib-sort").onclick = () => { libSort = (libSort + 1) % SORTS.length; if (status) renderLibrary(status); };
$("lib-more").onclick = () => openSettings("addons");

// ── Consoles (in Settings) ───────────────────────────────────────────────────

let consolesKey = "";
let consoleDetail = null; // the console whose settings are open
let detailKey = "";

function consoleState(s, c) {
  if (s.stream.state === "live" && s.stream.consoleId === c.id) return "Streaming";
  return powerText(c.power) + (c.remotePlay ? "" : " · remote features are off");
}

// A row of a settings list: its name, its value, and what choosing it does.
function line(label, value, onclick, key) {
  const row = el("button", { className: "line", type: "button", onclick },
    el("span", { textContent: label }), el("span", { className: "value", textContent: value }));
  row.dataset.key = key || label;
  return row;
}
const notYet = (what) => toast(`${what} is not available yet.`, true);

function renderConsoles(s) {
  const consoles = s.consoles || [];
  if (consoleDetail && !consoles.find((c) => c.id === consoleDetail)) consoleDetail = null;
  show($("consoles-overview"), !consoleDetail);
  show($("console-detail"), !!consoleDetail);
  const key = consoles.map((c) => `${c.id}\u0001${c.name}\u0001${c.type}\u0001${consoleState(s, c)}\u0001${c.power}`).join("\u0002") + "|" + (s.consoleError || "") + "|" + (s.capture ? s.capture.device : "-");
  if (key !== consolesKey) {
    consolesKey = key;
    swapKeyed($("console-list"), consoles.length ? consoles.map((c) => {
      const row = el("button", { className: "console-row" },
        el("span", { className: "dot " + (c.power === "On" ? "on" : c.power === "ConnectedStandby" ? "standby" : "") }),
        el("span", { className: "main" }, el("b", { textContent: c.name }), el("small", { textContent: `${c.type || "Xbox"} · Xbox Remote Play` })),
        el("span", { className: "state", textContent: consoleState(s, c) + (s.capture ? ` · picture from ${s.capture.device ? "capture card" : "remote play"}` : "") }));
      row.dataset.key = c.id;
      row.onclick = () => openConsole(c.id);
      return row;
    }) : [el("p", { className: "pane-note", textContent: s.consoleError || "No consoles found on this Microsoft account. Turn on remote features on your Xbox, then choose Add a console." })], "key");
  }
  if (consoleDetail) renderConsoleDetail(s, consoles.find((c) => c.id === consoleDetail));
}

function openConsole(id) {
  consoleDetail = id;
  detailKey = "";
  if (status) renderConsoles(status);
  focusEl($("console-rows").querySelector("button"));
}
function closeConsole() {
  const id = consoleDetail;
  consoleDetail = null;
  if (status) renderConsoles(status);
  focusEl([...$("console-list").children].find((r) => r.dataset.key === id) || $("console-list").firstElementChild);
}
$("console-back").onclick = closeConsole;

function sendCapture(change) {
  const c = (status && status.capture) || {};
  const next = { device: c.device || null, audio: c.audioChoice || null, sharp: !!c.sharp, ...change };
  if (!next.device) next.audio = null;
  send({ t: "adminCapture", device: next.device, audio: next.audio, sharp: next.sharp });
}

// One press of the Xbox button, sent on to the console.
function sendGuide() {
  const local = sent.keys().next().value ?? 0;
  const tap = (buttons) => send({ t: "pad", local, buttons, lx: 0, ly: 0, rx: 0, ry: 0, lt: 0, rt: 0 });
  tap(BTN.nexus);
  setTimeout(() => tap(0), 150);
}

function renderConsoleDetail(s, c) {
  const cap = s.capture;
  const me = s.you && s.you.profile;
  const mayHome = !me || me.xboxHome;
  const live = s.stream.state === "live";
  const liveHere = live && s.stream.consoleId === c.id;
  const key = JSON.stringify([c, cap, mayHome, live, liveHere, s.admin && s.admin.profiles.map((p) => [p.admin, p.xboxHome])]);
  $("console-title").textContent = c.name;
  if (key === detailKey) return;
  detailKey = key;
  const rows = [];
  rows.push(line("Status", `${c.type || "Xbox"} · ${liveHere ? "Streaming" : powerText(c.power)} · ${c.remotePlay ? "remote play ready" : "remote features are off"}`, async () => {
    const options = [];
    if (c.id !== selected) options.push({ label: "Show this console on Home", value: "use" });
    if (c.power !== "On" && !liveHere) options.push({ label: `Wake ${c.name}`, value: "wake" });
    if (live) options.push({ label: "End the stream for everyone", value: "stop", danger: true });
    options.push({ label: "Look for consoles and games again", value: "refresh" }, { label: "Close", value: null });
    const picked = await ask({ title: c.name, options });
    if (picked === "use") chooseConsole(c.id);
    else if (picked === "wake") { send({ t: "wake", id: c.id }); toast("Asked the console to wake up.", true); }
    else if (picked === "stop") send({ t: "stop" });
    else if (picked === "refresh") { send({ t: "refresh" }); toast("Looking for consoles and games…", true); }
  }));
  if (cap) {
    const device = cap.devices.find((d) => d.path === cap.device);
    rows.push(line("Picture from", cap.device ? `Capture card: ${device ? device.name : cap.device}${cap.active && cap.input ? " · " + cap.input : ""}` : "Xbox remote play", async () => {
      const picked = await ask({ title: "Picture from", text: cap.devices.length ? "" : "No capture card found. See the note under the list.", options: [
        { label: "Xbox remote play", value: "" },
        ...cap.devices.map((d) => ({ label: `Capture card: ${d.name}`, note: d.reachable ? d.path : "not reachable yet", value: d.path })),
        { label: "Cancel", value: null }] });
      // Picking a card takes its sound too, unless chosen otherwise.
      if (picked !== null) sendCapture({ device: picked || null, audio: picked ? (cap.audioChoice || "auto") : null });
    }));
    const sound = !cap.device || !cap.audioChoice ? "Xbox remote play" : cap.audioChoice === "auto" ? "The capture card" : `Sound card: ${(cap.audio.find((a) => a.id === cap.audioChoice) || { name: cap.audioChoice }).name}`;
    rows.push(line("Sound from", sound, async () => {
      if (!cap.device) return toast("Sound comes from Xbox remote play. Choose a capture card for the picture first.", true);
      const picked = await ask({ title: "Sound from", options: [
        { label: "Xbox remote play", value: "" }, { label: "The capture card", note: "found automatically", value: "auto" },
        ...cap.audio.map((a) => ({ label: `Sound card: ${a.name}`, value: a.id })), { label: "Cancel", value: null }] });
      if (picked !== null) sendCapture({ audio: picked || null });
    }));
    rows.push(line("Capture frame rate", cap.sharp ? "30 fps, sharper (up to 4K)" : "60 fps, smoother", () => {
      if (!cap.device) return toast("Only used with a capture card.", true);
      sendCapture({ sharp: !cap.sharp });
    }));
  }
  rows.push(line("Open Xbox Home", "Installing games, updates, Xbox settings", () => {
    if (!mayHome) return toast("Your profile may not open Xbox Home.", true);
    if (live && !liveHere) return toast(`${s.stream.consoleName} is streaming now. End that stream first.`, true);
    chooseConsole(c.id);
    play();
  }));
  rows.push(line("Open the Xbox guide", "Achievements, friends and parties", () => {
    if (!mayHome) return toast("Your profile may not press the Xbox button.", true);
    if (!liveHere) return toast("Start a game or open Xbox Home first. In a game, hold the Xbox button for a second.", true);
    sendGuide();
    wantWatch = true;
    onStatus(status);
  }));
  if (s.admin) {
    const may = s.admin.profiles.filter((p) => p.xboxHome);
    const who = may.length === s.admin.profiles.length ? "Everyone" : may.every((p) => p.admin) ? "Admins only" : `${may.length} profile${may.length === 1 ? "" : "s"}`;
    rows.push(line("Who may open Xbox Home", who, () => { showSection("people"); focusEl(firstFocus($("profile-list"))); }));
  }
  rows.push(line("Xbox button in a game", "Opens the ZeroPlay menu", () => toast("The Xbox button opens ZeroPlay's menu. Hold it for a second to send it on to the Xbox.", true)));
  swapKeyed($("console-rows"), rows, "key");
  const notes = [];
  if (cap) {
    if (cap.device && !cap.active && !cap.gpu) notes.push("No graphics chip visible to ZeroPlay, so the processor encodes (uses more of it).");
    if (cap.note) notes.push(cap.note);
    if (cap.active && cap.input) notes.push(`The card sends ${cap.input}. Right now: ${cap.fps ?? 0} frames a second.`);
    notes.push("The picture and sound source is shared by every console for now.");
  }
  $("cap-note").textContent = notes.join(" ");
  show($("cap-help"), !!cap && !s.thisDevice && (cap.devices.length === 0 || cap.devices.some((d) => !d.reachable)));
}

$("btn-add-console").onclick = async () => {
  const picked = await ask({ title: "Add a console", text: "Xbox consoles on the signed-in Microsoft account show up by themselves once remote features are on (Settings › Devices & connections › Remote features). Other consoles come with their addon.",
    options: [{ label: "Look for consoles now", value: "refresh" }, { label: "Addons", value: "addons" }, { label: "Close", value: null }] });
  if (picked === "refresh") { send({ t: "refresh" }); toast("Looking for consoles and games…", true); }
  else if (picked === "addons") showSection("addons");
};

function chooseConsole(id) {
  selected = id;
  gamesKey = "";
  if (status) renderHome(status);
}

// ── Servers (in Settings) ────────────────────────────────────────────────────

let serversKey = "";
function renderServers(s) {
  const p = s.playit || { state: "off" };
  const outside = p.state === "running" ? "On" : p.state === "claiming" ? "Linking…" : "Off";
  const n = (s.consoles || []).length;
  const key = JSON.stringify([s.thisDevice, outside, n, remoteOpen]);
  show($("remote"), remoteOpen);
  if (key === serversKey) return;
  serversKey = key;
  const what = s.thisDevice ? "this device" : "this server";
  const main = el("button", { className: "console-row", type: "button", onclick: () => toast(s.thisDevice ? "This is the server built into the app. It is the one in use." : "This is the server in use.", true) },
    el("span", { className: "dot on" }),
    el("span", { className: "main" },
      el("b", { textContent: s.thisDevice ? "This device" : "This server" }),
      el("small", { textContent: s.thisDevice ? "Built into the app · starts with it" : `Runs at home · ${location.host}` })),
    el("span", { className: "tag", textContent: "Connected" }),
    el("span", { className: "state", textContent: `${n} console${n === 1 ? "" : "s"} · 1 addon` }));
  main.dataset.key = "main";
  const lan = line(`Open ${what} on the home network`, s.thisDevice ? "Off" : "On", () => {
    if (s.thisDevice) notYet("Opening this device on the home network");
    else toast("This server is open on the home network. That is how it is reached.", true);
  }, "lan");
  const out = line(`Open ${what} to outside with playit.gg`, outside, () => {
    remoteOpen = !remoteOpen;
    renderServers(status);
    if (remoteOpen) $("remote").scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, "out");
  lan.classList.add("sub");
  out.classList.add("sub");
  swapKeyed($("server-list"), [main, lan, out], "key");
}
$("btn-add-server").onclick = () => notYet("Adding other servers");

// ── Addons ───────────────────────────────────────────────────────────────────

let addonsKey = "";
function renderAddons(s) {
  const key = String(!!s.admin);
  if (key === addonsKey) return;
  addonsKey = key;
  const row = (name, about, state, on, onclick) => {
    const b = el("button", { className: "console-row", type: "button", onclick },
      el("span", { className: "dot " + (on ? "on" : "") }),
      el("span", { className: "main" }, el("b", { textContent: name }), el("small", { textContent: about })),
      el("span", { className: "state", textContent: state }));
    b.dataset.key = name;
    return b;
  };
  swapKeyed($("addon-list"), [
    row("Xbox Remote Play", "Play your own Xbox. Up to 4 players, game library, wake from sleep.", "Installed", true, async () => {
      const options = [{ label: "Set up consoles", value: "consoles" }];
      if (s.admin) options.push({ label: "Sign out of the Microsoft account", value: "signout", danger: true });
      options.push({ label: "Close", value: null });
      const picked = await ask({ title: "Xbox Remote Play", text: "Built in. It uses the Microsoft account ZeroPlay is signed in with.", options });
      if (picked === "consoles") { showSection("consoles"); focusEl(firstFocus($("console-list")) || $("btn-add-console")); }
      else if (picked === "signout" && await confirmAsk("Sign out of Microsoft?", "Nobody can play through this ZeroPlay until it is signed in again.", "Sign out", true)) send({ t: "logout" });
    }),
    row("PlayStation Remote Play", "Play your own PS4 or PS5. Linked once with a PIN from the console.", "Not available yet", false, () => notYet("The PlayStation Remote Play addon")),
    row("GeForce NOW", "Cloud games from your own GeForce NOW account. Works without a server.", "Not available yet", false, () => notYet("The GeForce NOW addon")),
  ], "key");
}
$("addon-link").onclick = () => notYet("Adding an addon from a link");

// ── Who is playing ───────────────────────────────────────────────────────────

function renderWho(s) {
  const me = s.you && s.you.profile;
  const people = [...(s.people || [])].sort((a, b) => (me && a.id === me.id ? -1 : me && b.id === me.id ? 1 : 0));
  const slotOf = (name) => (s.players.find((p) => p.name === name) || {}).slot;
  const items = people.map((p) => {
    const slot = slotOf(p.name);
    const mine = !!me && p.id === me.id;
    const sub = [p.admin ? "Admin" : "", slot ? `${p.admin ? "p" : "P"}layer ${slot}` : "", mine && !slot && !p.admin ? "You" : ""].filter(Boolean).join(" · ") || "Profile";
    const item = el("button", { className: "who-item" + (mine ? " me" : "") },
      el("span", { className: "face", textContent: initial(p.name) }),
      el("span", { className: "name", textContent: p.name }), el("span", { className: "sub", textContent: sub }));
    item.dataset.key = p.id;
    item.onclick = async () => {
      if (mine) return closeLayer();
      if (await confirmAsk(`Switch to ${p.name}?`, `${me ? me.name : "You"} will be logged out on this device, and ${p.name} logs in.`, `Log in as ${p.name}`)) {
        try { localStorage.setItem("zp-login-name", p.name); } catch {}
        logOut();
      }
    };
    return item;
  });
  const guest = el("button", { className: "who-item add" },
    el("span", { className: "face", textContent: "+" }), el("span", { className: "name", textContent: "Guest" }), el("span", { className: "sub", textContent: "Asks an admin first" }));
  guest.dataset.key = "+";
  guest.onclick = () => notYet("Playing as a guest");
  swapKeyed($("who-list"), [...items, guest], "key");
}

function addProfile() {
  if (!status || !status.admin) return toast("Only an admin can add a profile.", true);
  openSettings("people");
  focusEl($("add-name"));
}

function launchGame(g, consoleId) {
  if (!status) return;
  const target = consoleId || selected;
  if (!target) return;
  selected = target;
  wantWatch = true;
  lastLaunched = { game: g, at: Date.now() };
  send({ t: "launch", console: target, game: g.id });
  if (status.stream.state === "live") onStatus(status);
}

function playerChips(s) {
  const turns = s.turns || {};
  const chips = s.players.map((p) => {
    const chip = el("div", { className: "player" }, el("span", { className: `badge p${p.slot}`, textContent: `P${p.slot}` }),
      p.name + (p.you && turns.enabled && turns.inControl && turns.secondsLeft != null ? ` · turn ends ${clock(turnLeft())}` : ""));
    return chip;
  });
  if (s.watching.length) chips.push(el("div", { className: "player plain", textContent: `${s.watching.length} watching` }));
  return chips;
}

// ── Buttons ──────────────────────────────────────────────────────────────────

$("btn-login").onclick = () => send({ t: "login" });
const wakeConsole = () => { if (selected) { send({ t: "wake", id: selected }); toast("Asked the console to wake up.", true); } };
$("btn-wake").onclick = wakeConsole;
$("btn-cancel").onclick = () => send({ t: "stop" });
$("btn-library").onclick = () => openLayer("library");
$("btn-players").onclick = () => openLayer("who");
$("btn-recordings").onclick = () => toast("Recordings are saved to this device's downloads when you stop recording. A list of them here is not available yet.", true);
$("btn-profiles").onclick = () => openLayer("settings");

// The console at the top: pick which one Home shows.
$("btn-console").onclick = async () => {
  const consoles = (status && status.consoles) || [];
  if (!consoles.length) return toast((status && status.consoleError) || "No consoles found. Turn on remote features on your Xbox.", true);
  const picked = await ask({
    title: "Console",
    options: [...consoles.map((c) => ({ label: c.name, note: consoleState(status, c), value: c.id })), { label: "Close", value: null }],
  });
  if (picked) chooseConsole(picked);
};

async function closeGame() {
  if (!status || status.stream.state !== "live") return toast("No game is running through ZeroPlay.", true);
  const yes = await confirmAsk("Close the game?", "This ends the stream for everyone. Closing the game on the Xbox itself is not available yet, so it keeps running there.", "End the stream", true);
  if (yes) { wantWatch = false; send({ t: "stop" }); }
}

$("btn-power").onclick = async () => {
  if (!status) return;
  const current = (status.consoles || []).find((c) => c.id === selected);
  const live = status.stream.state === "live";
  const options = [];
  if (live) options.push({ label: "Join the stream", value: "join" }, { label: "End the stream for everyone", value: "stop", danger: true });
  else if (current && current.power !== "On") options.push({ label: `Wake ${current.name}`, value: "wake" });
  options.push({ label: "Log out", value: "logout" }, { label: "Close", value: null });
  const picked = await ask({ title: "Power", options });
  if (picked === "join") play();
  else if (picked === "stop") send({ t: "stop" });
  else if (picked === "wake") wakeConsole();
  else if (picked === "logout") logOut();
};

async function homeOptions() {
  const options = [{ label: "Look for consoles and games again", value: "refresh" }, { label: "Choose console", value: "console" }];
  if (document.fullscreenEnabled) options.push({ label: document.fullscreenElement ? "Leave full screen" : "Full screen", value: "full" });
  options.push({ label: "Log out", value: "logout" }, { label: "Close", value: null });
  const picked = await ask({ title: "Options", options });
  if (picked === "refresh") { send({ t: "refresh" }); toast("Looking for consoles and games…", true); }
  else if (picked === "console") $("btn-console").click();
  else if (picked === "full") toggleFullscreen();
  else if (picked === "logout") logOut();
}

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen().catch(() => {});
}

async function logOut() {
  await fetch("/api/logout", { method: "POST" }).catch(() => {});
  if (ws) ws.close();
}

function play() {
  if (!status || !selected) return;
  wantWatch = true;
  if (status.stream.state === "live") onStatus(status);
  else send({ t: "start", id: selected });
}

// The hint bar: every hint is also a button, for a mouse or a finger.
function runHint(action) {
  switch (action) {
    case "ok": case "menu-ok": {
      if (menuOpen && document.getElementById("dialog").classList.contains("hidden")) { const item = menuItems()[menuIndex]; if (item) item.click(); }
      else activate(document.activeElement);
      break;
    }
    case "back": goBack(); break;
    case "menu-back": closeMenu(); break;
    case "close-game": closeGame(); break;
    case "players": openLayer("who"); break;
    case "options": homeOptions(); break;
    case "install": notYet("Installing a game on the Xbox from here"); break;
    case "prev-section": stepSection(-1); break;
    case "next-section": stepSection(1); break;
    case "prev-source": cycleSource(-1); break;
    case "next-source": cycleSource(1); break;
    case "add-profile": addProfile(); break;
    case "reset-binds": resetControls(); break;
    case "prev-pad": stepControlsTab(-1); break;
    case "next-pad": stepControlsTab(1); break;
  }
}
document.addEventListener("mousedown", (event) => { if (event.target.closest && event.target.closest(".hint[data-hint]")) event.preventDefault(); });
document.addEventListener("click", (event) => {
  const hint = event.target.closest && event.target.closest(".hint[data-hint]");
  if (hint && hint.dataset.hint) runHint(hint.dataset.hint);
});

// A controller button that a hint on this screen names (X, Y, ≡, LB, RB).
function pressHint(glyph) {
  const root = menuOpen ? $("menu") : scopeRoot();
  if (!root || root === $("dialog")) return false;
  if (root === $("library") && (glyph === "LB" || glyph === "RB")) { cycleSource(glyph === "LB" ? -1 : 1); return true; }
  for (const hint of root.querySelectorAll(".hint[data-hint]")) {
    const g = hint.querySelector(".glyph");
    if (g && g.textContent === glyph && hint.getClientRects().length) { runHint(hint.dataset.hint); return true; }
  }
  return false;
}

// ── Video ────────────────────────────────────────────────────────────────────

let pc = null;
let lastFrames = -1;
let stalled = 0;
let lastBytes = 0;
let lastStatsAt = 0;

function watching() { return pc !== null || feed !== null; }

// Outside the home the video and sound come inside the page's own connection
// (one tunnel for everything) and the browser decodes them itself.
function useFeed() {
  return !!(status && status.you && !status.you.home) && typeof VideoDecoder !== "undefined";
}

function playStream(media) {
  const video = $("video");
  if (video.srcObject !== media) video.srcObject = media;
  applyAudio();
  video.play().catch(() => {
    video.dataset.autoplayMuted = "1";
    video.muted = true;
    video.play().catch(() => {});
    show($("tap-to-play"), true);
  });
}

let feed = null;

class Feed {
  constructor() {
    this.canvas = $("feed-canvas");
    this.ctx2d = this.canvas.getContext("2d");
    this.media = this.canvas.captureStream();
    this.frames = 0;
    this.bytes = 0;
    this.sentAt = new Map(); // decoder timestamp → [console timestamp, arrived]
    this.height = 0;
    this.codec = null;
    this.waitKey = true;
    this.video = null;
    this.audio = null;
    this.audioCtx = null;
    this.nextAudio = 0;
    if (typeof AudioDecoder !== "undefined") {
      try {
        this.audioCtx = new AudioContext({ sampleRate: 48000, latencyHint: "interactive" });
        const out = this.audioCtx.createMediaStreamDestination();
        this.audioOut = out;
        out.stream.getAudioTracks().forEach((t) => this.media.addTrack(t));
        this.audio = new AudioDecoder({ output: (data) => this.play(data), error: () => {} });
        this.audio.configure({ codec: "opus", sampleRate: 48000, numberOfChannels: 2 });
      } catch {
        this.audio = null;
      }
    }
    if (!this.audio) toast("This browser cannot play the sound from outside the home (it needs a newer version).");
    playStream(this.media);
  }

  push(buffer) {
    const bytes = new Uint8Array(buffer);
    if (bytes.length < 6) return;
    this.bytes += bytes.length;
    const kind = bytes[0];
    const key = bytes[1] === 1;
    const data = bytes.subarray(6);
    const timestamp = Math.round(performance.now() * 1000);
    if (kind === 1) {
      // How late this frame is handled compared with the earliest one: the video's
      // clock (90 kHz) against this device's. When the device cannot keep up, frames
      // wait in the connection and this grows; then skip to the next key frame.
      const sent = ((bytes[2] << 24) | (bytes[3] << 16) | (bytes[4] << 8) | bytes[5]) >>> 0;
      const offset = performance.now() - sent / 90;
      if (this.baseline == null || offset < this.baseline || offset - this.baseline > 5000) this.baseline = offset;
      if (offset - this.baseline > 250 && !this.waitKey) {
        this.waitKey = true;
        this.skipped = (this.skipped || 0) + 1;
        send({ t: "keyframe" });
      }
      if (key && this.waitKey) this.baseline = offset;
      this.sentAt.set(timestamp, [sent, performance.now()]);
      if (this.sentAt.size > 120) this.sentAt.delete(this.sentAt.keys().next().value);
      this.pushVideo(data, key, timestamp);
    }
    else if (kind === 2 && this.audio && this.audio.state === "configured") {
      try { this.audio.decode(new EncodedAudioChunk({ type: "key", timestamp, data })); } catch {}
    }
  }

  pushVideo(data, key, timestamp) {
    if (key) {
      const codec = avcCodec(data);
      // A new stream (another quality) brings new picture settings: start the
      // decoder over for them.
      const sps = spsKey(data);
      if (sps && sps !== this.sps) {
        this.sps = sps;
        this.codec = null;
      }
      if (codec && codec !== this.codec) {
        if (this.video) try { this.video.close(); } catch {}
        this.video = new VideoDecoder({
          output: (frame) => this.draw(frame),
          error: () => { this.codec = null; this.waitKey = true; send({ t: "keyframe" }); },
        });
        this.video.configure({ codec, optimizeForLatency: true });
        this.codec = codec;
      }
      this.waitKey = false;
    }
    if (this.waitKey || !this.video || this.video.state !== "configured") return;
    // Too far behind: skip to the next key frame instead of lagging.
    if (this.video.decodeQueueSize > 6) { this.waitKey = true; send({ t: "keyframe" }); return; }
    try {
      this.video.decode(new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp, data }));
    } catch {
      this.waitKey = true;
      send({ t: "keyframe" });
    }
  }

  draw(frame) {
    if (this.canvas.width !== frame.displayWidth || this.canvas.height !== frame.displayHeight) {
      this.canvas.width = frame.displayWidth;
      this.canvas.height = frame.displayHeight;
    }
    this.ctx2d.drawImage(frame, 0, 0);
    const origin = this.sentAt.get(frame.timestamp);
    if (origin) {
      this.sentAt.delete(frame.timestamp);
      reportFrame(origin[0], origin[1], performance.now());
    }
    this.height = frame.displayHeight;
    this.frames++;
    frame.close();
  }

  play(data) {
    const ctx = this.audioCtx;
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    const buffer = ctx.createBuffer(data.numberOfChannels, data.numberOfFrames, data.sampleRate);
    for (let c = 0; c < data.numberOfChannels; c++) {
      const plane = new Float32Array(data.numberOfFrames);
      data.copyTo(plane, { planeIndex: c, format: "f32-planar" });
      buffer.copyToChannel(plane, c);
    }
    data.close();
    const now = ctx.currentTime;
    // Keep the sound close behind: restart the schedule when it drifts.
    if (this.nextAudio < now + 0.02 || this.nextAudio > now + 0.25) this.nextAudio = now + 0.04;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.audioOut);
    source.start(this.nextAudio);
    this.nextAudio += buffer.duration;
  }

  close() {
    for (const decoder of [this.video, this.audio]) if (decoder) try { decoder.close(); } catch {}
    if (this.audioCtx) this.audioCtx.close().catch(() => {});
    this.media.getTracks().forEach((t) => t.stop());
  }
}

// The SPS of an Annex B frame as text, to notice when it changes.
function spsKey(data) {
  for (let i = 0; i + 4 < data.length; i++) {
    if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1 && (data[i + 3] & 0x1f) === 7) {
      let end = i + 4;
      while (end + 2 < data.length && !(data[end] === 0 && data[end + 1] === 0 && (data[end + 2] === 1 || data[end + 2] === 0))) end++;
      return Array.from(data.subarray(i + 3, Math.min(end, i + 64))).join(",");
    }
  }
  return null;
}

// "avc1.PPCCLL" from the SPS in an Annex B frame.
function avcCodec(data) {
  for (let i = 0; i + 7 < data.length; i++) {
    if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1 && (data[i + 3] & 0x1f) === 7) {
      const hex = (b) => b.toString(16).padStart(2, "0");
      return `avc1.${hex(data[i + 4])}${hex(data[i + 5])}${hex(data[i + 6])}`;
    }
  }
  return null;
}

async function startWatching() {
  if (useFeed()) {
    feed = new Feed();
    lastFrames = -1;
    stalled = 0;
    send({ t: "media" });
    return;
  }
  pc = new RTCPeerConnection();
  const mine = pc;
  const media = new MediaStream();
  pc.ontrack = (event) => {
    media.addTrack(event.track);
    playStream(media);
  };
  pc.onconnectionstatechange = () => {
    if (mine.connectionState === "failed") toast("The video connection failed. Check the media ports (ZEROPLAY_RTC_PORTS) are reachable.");
  };
  pc.addTransceiver("video", { direction: "recvonly" });
  pc.addTransceiver("audio", { direction: "recvonly" });
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  await new Promise((resolve) => {
    if (mine.iceGatheringState === "complete") return resolve();
    const timer = setTimeout(resolve, 2000);
    mine.addEventListener("icegatheringstatechange", () => {
      if (mine.iceGatheringState === "complete") { clearTimeout(timer); resolve(); }
    });
  });
  if (pc !== mine) return;
  send({ t: "offer", sdp: pc.localDescription.sdp });
  lastFrames = -1;
  stalled = 0;
}

async function onAnswer(sdp) {
  if (!pc) return;
  try {
    await pc.setRemoteDescription({ type: "answer", sdp });
  } catch (error) {
    toast(`Could not start the video: ${error.message}`);
  }
}

// A new video connection, keeping the player's place and controllers.
function refreshVideo() {
  if (recorder) stopRecording();
  if (pc) { pc.close(); pc = null; }
  if (feed) { feed.close(); feed = null; }
  startWatching();
}

// ── Frame reports ────────────────────────────────────────────────────────────
// Like the Xbox app: for every frame the screen shows, tell the console when it
// arrived and when it was shown, so it can measure the delay and adjust.

let frameReports = [];

function reportFrame(timestamp, arrived, shown) {
  if (frameReports.length < 60) frameReports.push([timestamp >>> 0, arrived, shown]);
}

setInterval(() => {
  if (!frameReports.length || !watching()) { frameReports = []; return; }
  const now = performance.now();
  send({ t: "frames", f: frameReports.map(([ts, arrived, shown]) => [ts, Math.round(now - arrived), Math.round(now - shown)]) });
  frameReports = [];
}, 50);

function watchFrames(video) {
  if (!video.requestVideoFrameCallback || video.dataset.frames) return;
  video.dataset.frames = "1";
  const onFrame = (_, meta) => {
    if (pc && meta.rtpTimestamp != null) {
      reportFrame(meta.rtpTimestamp, meta.receiveTime || meta.presentationTime, meta.expectedDisplayTime);
    }
    video.requestVideoFrameCallback(onFrame);
  };
  video.requestVideoFrameCallback(onFrame);
}
watchFrames($("video"));

function stopWatching() {
  watchSince = 0;
  stopRecording();
  if (pc || feed) {
    if (pc) pc.close();
    if (feed) feed.close();
    pc = null;
    feed = null;
    send({ t: "leave" });
  }
  $("video").srcObject = null;
  closeMenu();
  unplugAll();
}

$("btn-unmute").onclick = () => {
  const video = $("video");
  delete video.dataset.autoplayMuted;
  video.muted = muted;
  video.play().catch(() => {});
  if (feed && feed.audioCtx) feed.audioCtx.resume().catch(() => {});
  show($("tap-to-play"), false);
};

// Ask for a fresh picture if the video stops moving, and keep the stats up to date.
function showStats(height, fps, mbps) {
  const parts = [];
  if (height) parts.push(`${height}p`);
  if (fps) parts.push(`${Math.round(fps)} fps`);
  parts.push(`${mbps.toFixed(1)} Mbps`);
  $("stats").replaceChildren(...parts.map((p) => { const s = document.createElement("span"); s.textContent = p; return s; }));
  $("menu-stats").textContent = parts.join(" · ");
}

setInterval(() => {
  if (!feed) return;
  const frames = feed.frames;
  if (status && status.stream.state === "live" && frames === lastFrames) {
    stalled++;
    if (stalled >= 2) { send({ t: "keyframe" }); feed.waitKey = true; stalled = 0; }
  } else {
    stalled = 0;
  }
  const fps = lastFrames >= 0 ? frames - lastFrames : 0;
  lastFrames = frames;
  showStats(feed.height, fps, (feed.bytes * 8) / 1e6);
  feed.bytes = 0;
}, 1000);

setInterval(async () => {
  if (!pc) return;
  const report = await pc.getStats();
  report.forEach((r) => {
    if (r.type !== "inbound-rtp" || r.kind !== "video") return;
    const frames = r.framesDecoded || 0;
    if (status && status.stream.state === "live" && frames === lastFrames) {
      stalled++;
      if (stalled >= 2) { send({ t: "keyframe" }); stalled = 0; }
    } else {
      stalled = 0;
    }
    lastFrames = frames;
    const now = performance.now();
    const mbps = lastStatsAt ? ((r.bytesReceived - lastBytes) * 8) / ((now - lastStatsAt) * 1000) : 0;
    lastBytes = r.bytesReceived;
    lastStatsAt = now;
    showStats(r.frameHeight, r.framesPerSecond, mbps);
  });
}, 1000);

// ── Menu (F1, or hold View + Menu) ──────────────────────────────────────────

let menuOpen = false;
let menuIndex = 0;
// The keyboard and mouse need no switch: a key that is pressed plays, and the
// tip about the mouse only shows for a few seconds after a mouse moves over the
// picture (never on a TV, phone or tablet without one).
let mouseSeenAt = 0;
let mouseUsed = localStorage.getItem("zp-mouse-used") === "1";
const SENSITIVITIES = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4];
let mouseSens = Number(localStorage.getItem("zp-mouse-sens")) || 1;
let statsOn = localStorage.getItem("zp-stats") === "on";
const menuItems = () => [...document.querySelectorAll("#menu .menu-item")];

// Shared quality: one setting for everyone, each player limited to their
// profile's maximum. Changing it restarts the stream for a few seconds.
const QUALITIES = ["max", "high", "medium", "low"];
const QUALITY_NAMES = { max: "Max", high: "High (1080p)", medium: "Medium (720p)", low: "Low (720p)" };

function allowedQualities() {
  const q = (status && status.quality) || {};
  const limit = QUALITIES.indexOf(q.limit || "max");
  return QUALITIES.slice(Math.max(0, limit));
}

// What the stream runs at right now.
function currentQuality() {
  const q = (status && status.quality) || {};
  return q.current || q.setting || "max";
}

const QUALITY_SHORT = { max: "Max", high: "High", medium: "Medium", low: "Low" };
let watchSince = 0; // when this device joined the stream

function stepQuality(step) {
  const allowed = allowedQualities();
  // "Max" is first in the list, so right (better) is one step back.
  const i = allowed.indexOf(currentQuality());
  const pick = allowed[Math.max(0, Math.min(allowed.length - 1, (i < 0 ? 0 : i) - step))];
  if (!pick || pick === currentQuality()) return;
  send({ t: "quality", quality: pick });
  toast(`Picture quality: ${QUALITY_NAMES[pick]}. The picture comes back in a few seconds.`, true);
}

$("m-quality").onclick = async () => {
  const now = currentQuality();
  const options = allowedQualities().map((q) => ({ label: QUALITY_NAMES[q], note: q === now ? "Now" : "", value: q }));
  options.push({ label: "Show stats while playing", note: statsOn ? "On" : "Off", value: "stats" });
  if (document.fullscreenEnabled && !window.matchMedia("(display-mode: standalone)").matches) options.push({ label: document.fullscreenElement ? "Leave full screen" : "Full screen", value: "full" });
  options.push({ label: "Close", value: null });
  const picked = await ask({ title: "Picture quality", text: "One setting for everyone playing. Changing it restarts the picture for a few seconds.", options });
  if (picked === "stats") { statsOn = !statsOn; localStorage.setItem("zp-stats", statsOn ? "on" : "off"); }
  else if (picked === "full") toggleFullscreen();
  else if (picked && picked !== now) {
    send({ t: "quality", quality: picked });
    toast(`Picture quality: ${QUALITY_NAMES[picked]}. The picture comes back in a few seconds.`, true);
  }
  renderMenu();
};

const menuValue = (id, text) => { $(id).querySelector(".value").textContent = text; };

function controlsName() {
  const pad = readPads()[0];
  if (!pad) return "Keyboard and mouse";
  return padName(pad.id);
}

function renderMenu() {
  if (!status) return;
  $("menu-title").textContent = status.stream.title || status.stream.consoleName || "Xbox";
  $("menu-chips").replaceChildren(...playerChips(status));
  if (!watchSince) watchSince = Date.now();
  const minutes = Math.floor((Date.now() - watchSince) / 60000);
  $("menu-players").textContent = `${status.stream.consoleName || "Xbox"} · playing for ${minutes < 1 ? "under a minute" : minutes === 1 ? "1 minute" : minutes + " minutes"}`;
  const turns = status.turns || {};
  const turnText = !turns.enabled || !turns.optedIn ? ""
    : turns.inControl ? (turns.secondsLeft != null ? `Your turn: ${clock(turnLeft())} left` : "Your turn (nobody waiting)")
    : turns.waiting ? `In line: number ${turns.waiting}` : "";
  show($("menu-turn"), !!turnText);
  $("menu-turn").textContent = turnText;
  const n = status.players.length;
  menuValue("m-players", `${n} playing`);
  menuValue("m-volume", `◀ ${muted ? "Muted" : volume + "%"} ▶`);
  menuValue("m-quality", `◀ ${QUALITY_SHORT[currentQuality()] || currentQuality()} ▶`);
  menuValue("m-controls", controlsName());
  menuValue("m-record", recorder ? clock(recordSeconds()) : "Off");
  show($("stats"), statsOn && !menuOpen);
  const items = menuItems();
  if (menuIndex >= items.length) menuIndex = items.length - 1;
  items.forEach((el, i) => el.classList.toggle("active", i === menuIndex));
  // Keep the selected item in view when moving with a controller.
  if (menuOpen && items[menuIndex]) items[menuIndex].scrollIntoView({ block: "nearest" });
}

function openMenu() {
  if (document.pointerLockElement) document.exitPointerLock();
  menuOpen = true;
  menuIndex = 0;
  releaseAll();
  show($("menu"), true);
  renderMenu();
}

function closeMenu() {
  menuOpen = false;
  show($("menu"), false);
  renderMenu();
}

menuItems().forEach((item, i) => item.addEventListener("pointerenter", () => { if (menuOpen) { menuIndex = i; renderMenu(); } }));
$("m-resume").onclick = closeMenu;
$("m-players").onclick = async () => {
  const turns = (status && status.turns) || {};
  const options = [];
  if (turns.enabled) options.push({ label: "Take turns", note: turns.optedIn ? "On" : "Off", value: "turns" });
  if (turns.enabled && turns.inControl && turns.secondsLeft != null && !turns.askedForTime) options.push({ label: "Ask for more time", value: "time" });
  options.push({ label: "Each controller here is its own player", note: separatePlayers ? "On" : "Off", value: "separate" }, { label: "Close", value: null });
  const names = status.players.map((p) => `P${p.slot} ${p.name}`).join(", ");
  const picked = await ask({ title: "Players and turns", text: `${names || "Nobody is playing yet"}${status.watching.length ? ` · ${status.watching.length} watching` : ""}${turns.enabled ? "" : " · An admin can turn on turns in Settings."}`, options });
  if (picked === "turns") send({ t: "turns", on: !turns.optedIn });
  else if (picked === "time") send({ t: "requestTime" });
  else if (picked === "separate") toggleSeparate();
};
function toggleSeparate() {
  separatePlayers = !separatePlayers;
  localStorage.setItem("zp-separate", separatePlayers ? "on" : "off");
  unplugAll();
  mergedWasActive = false;
  controlsKey = "";
  renderControls();
}
$("m-volume").onclick = () => { muted = !muted; applyAudio(); renderMenu(); };
$("m-record").onclick = () => { if (recorder) stopRecording(); else startRecording(); renderMenu(); };
$("m-home").onclick = () => { closeMenu(); wantWatch = false; stopWatching(); onStatus(status); };
$("m-end").onclick = async () => {
  const yes = await confirmAsk("Close the game?", "This ends the stream for everyone. Closing the game on the Xbox itself is not available yet, so it keeps running there.", "End the stream", true);
  if (yes) { closeMenu(); wantWatch = false; send({ t: "stop" }); }
};
// Three fingers on the picture open the menu on a touch screen.
$("stream").addEventListener("touchstart", (event) => { if (event.touches.length === 3 && !menuOpen) { event.preventDefault(); openMenu(); } }, { passive: false });


// ── Controllers ──────────────────────────────────────────────────────────────

const sent = new Map(); // local index → { key, at }
let comboSince = 0;
let prevButtons = new Map(); // local index → bits, for menu and home navigation

// ── Reading controllers ─────────────────────────────────────────────────────
// Every controller is read with the standard layout (A B X Y, bumpers,
// triggers, View, Menu, sticks, d-pad, Xbox button), whatever layout name the
// browser reports for it: browsers often report none even for ordinary
// controllers, and ignoring the buttons then made the controller do nothing.

function buttonDown(b) {
  if (!b) return false;
  if (typeof b === "number") return b > 0.5;
  return !!b.pressed || (typeof b.value === "number" && b.value > 0.5);
}

function buttonValue(b) {
  if (!b) return 0;
  if (typeof b === "number") return Math.max(0, Math.min(1, b));
  if (typeof b.value === "number" && b.value > 0) return Math.min(1, b.value);
  return b.pressed ? 1 : 0;
}

function padState(gp) {
  let buttons = 0;
  let lt = 0;
  let rt = 0;
  const list = gp.buttons || [];
  // Each physical button does what it is bound to (by default the standard
  // layout; extra buttons such as back paddles do nothing until bound).
  for (let i = 0; i < list.length; i++) {
    const target = targetOf(gp.id, i);
    if (!target) continue;
    if (target === "lt") lt = Math.max(lt, buttonValue(list[i]));
    else if (target === "rt") rt = Math.max(rt, buttonValue(list[i]));
    else if (buttonDown(list[i])) buttons |= BTN[target] || 0;
  }
  const axes = gp.axes || [];
  const axis = (i, dead) => {
    const v = Number(axes[i]) || 0;
    return Math.abs(v) < dead / 100 ? 0 : Math.max(-1, Math.min(1, v));
  };
  const trigger = (v) => (v < sticks.deadT / 100 ? 0 : v);
  let left = [axis(0, sticks.deadL), -axis(1, sticks.deadL)];
  let right = [axis(2, sticks.deadR), -axis(3, sticks.deadR)];
  if (sticks.swap) [left, right] = [right, left];
  if (sticks.invertRY) right[1] = -right[1];
  return {
    buttons,
    lx: left[0], ly: left[1], rx: right[0], ry: right[1],
    lt: trigger(lt),
    rt: trigger(rt),
  };
}

// ── Controls: button rebinding and gyro ─────────────────────────────────────
// Saved per device (this browser), per controller model.

const TARGETS = ["a", "b", "x", "y", "lb", "rb", "lt", "rt", "view", "menu", "ls", "rs", "up", "down", "left", "right", "nexus"];
const TARGET_NAMES = {
  a: "A", b: "B", x: "X", y: "Y", lb: "LB", rb: "RB", lt: "LT", rt: "RT", view: "View", menu: "Menu",
  ls: "Left stick press", rs: "Right stick press", up: "D-pad up", down: "D-pad down", left: "D-pad left",
  right: "D-pad right", nexus: "Xbox button",
};

function loadJson(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch { return fallback; }
}

let binds = loadJson("zp-binds", {}); // controller id → { physical index: target ("" = nothing) }

function targetOf(padId, index) {
  const own = binds[padId];
  if (own && Object.prototype.hasOwnProperty.call(own, index)) return own[index];
  return TARGETS[index] || "";
}

// What a physical button is called: by the standard layout, or "Extra button".
function physicalName(index) {
  return index < TARGETS.length ? TARGET_NAMES[TARGETS[index]] : `Extra button ${index - TARGETS.length + 1}`;
}

// Puts `target` on physical button `index`. If that button had a job, the
// button that had `target` gets it (a swap), so nothing is lost; a button
// without a job (an extra button such as a back paddle) simply copies
// `target`, and the original button keeps it too.
function bindButton(padId, target, index, count) {
  const own = { ...(binds[padId] || {}) };
  const old = targetOf(padId, index);
  if (old) {
    for (let i = 0; i < Math.max(count, TARGETS.length); i++) {
      if (i !== index && targetOf(padId, i) === target) own[i] = old;
    }
  }
  own[index] = target;
  binds[padId] = own;
  localStorage.setItem("zp-binds", JSON.stringify(binds));
}

function resetButtons(padId) {
  delete binds[padId];
  localStorage.setItem("zp-binds", JSON.stringify(binds));
}

let controlsOpen = false;
let controlsTab = null; // a controller's id, "kbm" or "touch"
let controlsKey = "";
let capture = null; // { target, padId, baseline: Set, until }

// Sticks, triggers and rumble: saved on this device, for every controller.
const sticks = { swap: false, deadL: 8, deadR: 8, invertRY: false, deadT: 0, rumble: true, ...loadJson("zp-sticks", {}) };
const saveSticks = () => { localStorage.setItem("zp-sticks", JSON.stringify(sticks)); controlsKey = ""; renderControls(); };

const padName = (id) => {
  const short = id.replace(/\s*\(.*$/, "").trim();
  if (/dualsense/i.test(id)) return "DualSense";
  if (/dualshock|wireless controller/i.test(id)) return "PlayStation controller";
  if (/xbox|xinput/i.test(id)) return "Xbox controller";
  return short.slice(0, 28) || "Controller";
};

function openControls() {
  if (menuOpen) closeMenu();
  if (document.pointerLockElement) document.exitPointerLock();
  releaseAll();
  controlsOpen = true;
  controlsTab = null;
  controlsKey = "";
  controlsReturn = document.activeElement;
  show($("controls"), true);
  renderControls();
  focusEl(firstFocus($("controls-binds")) || firstFocus($("controls")));
}
let controlsReturn = null;

function closeControls() {
  controlsOpen = false;
  capture = null;
  show($("controls"), false);
  if (controlsReturn && controlsReturn.isConnected && controlsReturn.getClientRects().length) controlsReturn.focus({ preventScroll: true });
  else ensureFocus();
  controlsReturn = null;
}

function controlsTabs() {
  const ids = [...new Set(readPads().map((p) => p.id))];
  return [...ids.map((id) => ({ id, name: padName(id) })), { id: "kbm", name: "Keyboard and mouse" }, { id: "touch", name: "Touch" }];
}
function stepControlsTab(step) {
  const ids = controlsTabs().map((t) => t.id);
  controlsTab = ids[(ids.indexOf(controlsTab) + step + ids.length) % ids.length];
  controlsKey = "";
  renderControls();
}
function resetControls() {
  if (controlsTab && controlsTab !== "kbm" && controlsTab !== "touch") { resetButtons(controlsTab); toast("Buttons are back to default.", true); }
  else toast("Nothing to reset here.", true);
  controlsKey = "";
  renderControls();
}

// A row whose value steps with left and right (and with A).
function stepper(label, value, change, key) {
  const row = line(label, `◀ ${value} ▶`, () => change(1, true), key);
  row.adjust = (step) => change(step, false);
  return row;
}
const KEY_ROWS = [["Left stick", "W A S D"], ["Right stick", "The mouse, or I J K L"], ["A", "Space"], ["B", "B or Backspace"], ["X", "X"], ["Y", "Y"],
  ["LB / RB", "Q / E, or the wheel"], ["LT / RT", "Z / C, or right / left click"], ["View / Menu", "Tab / Enter"], ["Stick presses", "F / G, or middle click"], ["D-pad", "Arrow keys"]];

function renderControls() {
  if (!controlsOpen) return;
  const pads = readPads();
  const tabs = controlsTabs();
  if (!tabs.find((t) => t.id === controlsTab)) controlsTab = tabs[0].id;
  const pad = pads.find((p) => p.id === controlsTab);
  show($("capture"), !!capture);
  if (capture) $("capture").textContent = `Press the button for ${TARGET_NAMES[capture.target]}… (Esc cancels)`;
  show($("g-note"), !!gyroNote);
  $("g-note").textContent = gyroNote;
  const count = pad ? (pad.buttons || []).length : 0;
  const key = JSON.stringify([tabs, controlsTab, count, binds[controlsTab], sticks, gyro, capture && capture.target, separatePlayers, mouseSens, status && myName(status)]);
  if (key === controlsKey) return;
  controlsKey = key;

  swapKeyed($("controls-pads"), tabs.map((t) => {
    const b = el("button", { textContent: t.name, className: t.id === controlsTab ? "active" : "" });
    b.dataset.key = t.id;
    b.onclick = () => { controlsTab = t.id; controlsKey = ""; renderControls(); };
    return b;
  }), "key");

  const physicalFor = (target) => {
    const found = [];
    for (let i = 0; i < Math.max(count, TARGETS.length); i++) if (targetOf(controlsTab, i) === target) found.push(physicalName(i));
    return found.length ? found.join(", ") : "Not set";
  };
  let rows;
  if (pad) {
    rows = TARGETS.map((t) => {
      const waiting = capture && capture.target === t;
      const row = line(TARGET_NAMES[t], waiting ? "Press a button…" : physicalFor(t), () => startCapture(t), t);
      if (waiting) row.classList.add("waiting");
      return row;
    });
  } else if (controlsTab === "kbm") {
    rows = KEY_ROWS.map(([name, keys]) => line(name, keys, () => toast("Changing keys is not available yet.", true), name));
  } else {
    rows = [line("Touch controls", "Not available yet", () => notYet("Playing with touch controls"), "touch")];
  }
  swapKeyed($("controls-binds"), rows, "key");

  const pct = (name, max) => (step, wrap) => {
    let v = sticks[name] + step * 2;
    if (v > max) v = wrap ? 0 : max;
    if (v < 0) v = 0;
    sticks[name] = v;
    saveSticks();
  };
  const toggle = (name) => () => { sticks[name] = !sticks[name]; saveSticks(); };
  const onOff = (v) => (v ? "On" : "Off");
  const stickRows = [
    line("Swap the sticks", onOff(sticks.swap), toggle("swap"), "swap"),
    stepper("Left stick dead zone", `${sticks.deadL}%`, pct("deadL", 40), "deadL"),
    stepper("Right stick dead zone", `${sticks.deadR}%`, pct("deadR", 40), "deadR"),
    line("Invert right stick up/down", onOff(sticks.invertRY), toggle("invertRY"), "invertRY"),
    stepper("Trigger dead zone", `${sticks.deadT}%`, pct("deadT", 40), "deadT"),
    line("Rumble", onOff(sticks.rumble), toggle("rumble"), "rumble"),
  ];
  if (controlsTab === "kbm") {
    stickRows.push(stepper("Mouse sensitivity", String(mouseSens), (step, wrap) => {
      let i = SENSITIVITIES.indexOf(mouseSens) + step;
      if (i >= SENSITIVITIES.length) i = wrap ? 0 : SENSITIVITIES.length - 1;
      mouseSens = SENSITIVITIES[Math.max(0, i)];
      localStorage.setItem("zp-mouse-sens", String(mouseSens));
      controlsKey = "";
      renderControls();
    }, "mouse"));
  }
  swapKeyed($("controls-sticks"), stickRows, "key");

  swapKeyed($("controls-gyro"), [
    line("Gyro", onOff(gyro.on), () => setGyro(!gyro.on), "on"),
    line("Moves", gyro.stick === "left" ? "Left stick" : "Right stick", () => { gyro.stick = gyro.stick === "left" ? "right" : "left"; saveGyro(); renderControls(); }, "stick"),
    line("Only while holding", gyro.hold ? "LT" : "Always on", () => { gyro.hold = !gyro.hold; saveGyro(); renderControls(); }, "hold"),
    stepper("Sensitivity", String(gyro.sens), (step, wrap) => changeGyroSens(wrap && GYRO_SENS.indexOf(gyro.sens) >= GYRO_SENS.length - 1 ? -(GYRO_SENS.length - 1) : step), "sens"),
    line("Invert left/right", onOff(gyro.invX), () => { gyro.invX = !gyro.invX; saveGyro(); renderControls(); }, "invx"),
    line("Invert up/down", onOff(gyro.invY), () => { gyro.invY = !gyro.invY; saveGyro(); renderControls(); }, "invy"),
  ], "key");

  swapKeyed($("controls-scope"), [
    line("This profile, every device", "On this device for now", () => toast("Controls are saved on this device for now. Saving them with the profile is not available yet.", true), "profile"),
    line("Different for this game", "Not available yet", () => notYet("Different controls per game"), "game"),
    line("Each controller here is its own player", onOff(separatePlayers), toggleSeparate, "separate"),
  ], "key");
}

function rawPressed(pad) {
  const down = new Set();
  (pad.buttons || []).forEach((b, i) => { if (buttonDown(b)) down.add(i); });
  return down;
}

function startCapture(target) {
  const pad = readPads().find((p) => p.id === controlsTab);
  if (!pad) return;
  capture = { target, padId: controlsTab, baseline: rawPressed(pad), until: performance.now() + 6000 };
  renderControls();
}

// Waits for a button that was not already held when picking started.
function runCapture() {
  const pad = readPads().find((p) => p.id === capture.padId);
  if (!pad || performance.now() > capture.until) { capture = null; renderControls(); return; }
  const down = rawPressed(pad);
  for (const i of [...capture.baseline]) if (!down.has(i)) capture.baseline.delete(i);
  for (const i of down) {
    if (!capture.baseline.has(i)) {
      bindButton(capture.padId, capture.target, i, (pad.buttons || []).length);
      capture = null;
      // Do not let this press also click the item under the cursor.
      prevButtons.set(pad.index, 0xffff);
      renderControls();
      return;
    }
  }
}

$("btn-controls").onclick = openControls;
// Controllers plugged in or out while the panel is open.
setInterval(() => { if (controlsOpen && !capture) renderControls(); }, 1000);
window.addEventListener("keydown", (event) => {
  if (!controlsOpen || event.code !== "Escape") return;
  if (!$("dialog").classList.contains("hidden")) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (capture) { capture = null; renderControls(); } else closeControls();
}, true);
$("m-controls").onclick = openControls;


// Gyro: this device's motion sensor (a phone or tablet held with a clip-on
// controller) moves a stick. Controllers' own gyros are not readable by
// browsers' controller support.
let gyro = { on: false, stick: "right", sens: 1, invX: false, invY: false, hold: false, ...loadJson("zp-gyro", {}) };
let gyroNote = "";
let motion = null; // { yaw, pitch, at }
const saveGyro = () => localStorage.setItem("zp-gyro", JSON.stringify(gyro));
const GYRO_SENS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4];

window.addEventListener("devicemotion", (event) => {
  const r = event.rotationRate;
  if (!r || (r.alpha == null && r.beta == null && r.gamma == null)) return;
  const beta = r.beta || 0;
  const gamma = r.gamma || 0;
  // Turning and tilting as seen on the screen, whichever way the device is held.
  const angle = (screen.orientation && screen.orientation.angle) || window.orientation || 0;
  let yaw;
  let pitch;
  switch ((angle + 360) % 360) {
    case 90: yaw = beta; pitch = -gamma; break;
    case 270: yaw = -beta; pitch = gamma; break;
    case 180: yaw = -gamma; pitch = -beta; break;
    default: yaw = gamma; pitch = beta;
  }
  motion = { yaw, pitch, at: performance.now() };
  if (gyroNote) { gyroNote = ""; renderControls(); }
});

async function setGyro(on) {
  if (on && typeof DeviceMotionEvent !== "undefined" && typeof DeviceMotionEvent.requestPermission === "function") {
    try {
      if ((await DeviceMotionEvent.requestPermission()) !== "granted") {
        gyroNote = "Motion access was not allowed.";
        on = false;
      }
    } catch {
      gyroNote = "This browser only allows motion access on an https address.";
      on = false;
    }
  }
  gyro.on = on;
  saveGyro();
  controlsKey = "";
  if (on) {
    setTimeout(() => {
      if (gyro.on && (!motion || performance.now() - motion.at > 1500)) {
        controlsKey = ""; gyroNote = window.isSecureContext ? "No motion sensor found on this device." : "No motion data: this browser may only give it on an https address.";
        renderControls();
      }
    }, 1500);
  } else {
    gyroNote = "";
  }
  renderControls();
}

function changeGyroSens(step) {
  const i = GYRO_SENS.indexOf(gyro.sens);
  gyro.sens = GYRO_SENS[Math.max(0, Math.min(GYRO_SENS.length - 1, (i < 0 ? 3 : i) + step))];
  saveGyro();
  renderControls();
}



// The stick movement from the gyro right now ([0, 0] when off).
function gyroStick(ltHeld) {
  if (!gyro.on || !motion || performance.now() - motion.at > 250) return [0, 0];
  if (gyro.hold && !ltHeld) return [0, 0];
  const dead = (v) => (Math.abs(v) < 1.5 ? 0 : v);
  const x = (dead(motion.yaw) * gyro.sens / 120) * (gyro.invX ? 1 : -1);
  const y = (dead(motion.pitch) * gyro.sens / 120) * (gyro.invY ? -1 : 1);
  const clamp = (v) => Math.max(-1, Math.min(1, v));
  return [clamp(x), clamp(y)];
}

// Adds the gyro to a controller state's chosen stick.
function addGyro(state) {
  const [gx, gy] = gyroStick(state.lt > 0.3);
  if (!gx && !gy) return state;
  const clamp = (v) => Math.max(-1, Math.min(1, v));
  const out = { ...state };
  if (gyro.stick === "left") { out.lx = clamp(out.lx + gx); out.ly = clamp(out.ly + gy); }
  else { out.rx = clamp(out.rx + gx); out.ry = clamp(out.ry + gy); }
  return out;
}

// Controllers the page was told about, for browsers whose getGamepads() list
// stays empty or out of date.
const knownPads = new Map();
window.addEventListener("gamepadconnected", (e) => { if (e.gamepad) knownPads.set(e.gamepad.index, e.gamepad); });
window.addEventListener("gamepaddisconnected", (e) => { if (e.gamepad) knownPads.delete(e.gamepad.index); });

function readPads() {
  const pads = new Map();
  let list = [];
  try {
    list = navigator.getGamepads ? navigator.getGamepads() || [] : [];
  } catch {
    list = [];
  }
  for (const gp of list) {
    if (gp && gp.connected !== false) pads.set(gp.index, gp);
  }
  for (const [index, gp] of knownPads) {
    if (!pads.has(index) && gp.connected !== false) pads.set(index, gp);
  }
  return [...pads.values()];
}

// Buttons go out at once; stick and trigger movement at most 60 times a second,
// rounded so a resting stick's tiny wobble does not send anything.
function sendPad(local, raw) {
  const r = (v) => Math.round(v * 200) / 200;
  const state = { buttons: raw.buttons, lx: r(raw.lx), ly: r(raw.ly), rx: r(raw.rx), ry: r(raw.ry), lt: r(raw.lt), rt: r(raw.rt) };
  if (state.buttons || state.lx || state.ly || state.rx || state.ry || state.lt || state.rt) hideCountdownOnInput();
  const key = `${state.buttons},${state.lx},${state.ly},${state.rx},${state.ry},${state.lt},${state.rt}`;
  const last = sent.get(local);
  const now = performance.now();
  if (last) {
    if (last.key === key && now - last.at < 250) return;
    if (last.buttons === state.buttons && now - last.at < 16) return;
  }
  sent.set(local, { key, buttons: state.buttons, at: now });
  send({ t: "pad", local, ...state });
}

function neutral() {
  return { buttons: 0, lx: 0, ly: 0, rx: 0, ry: 0, lt: 0, rt: 0 };
}

function releaseAll() {
  for (const local of sent.keys()) sendPad(local, neutral());
}

function unplugAll() {
  for (const local of sent.keys()) send({ t: "unplug", local });
  sent.clear();
}

function pressed(local, bits, bit) {
  const before = prevButtons.get(local) || 0;
  return (bits & bit) && !(before & bit);
}

// Up, down, left and right from a controller: the d-pad or the left stick,
// repeating while held.
const navHeld = new Map(); // local index → { dir, at, repeats }
function navDirection(local, bits, state) {
  let dir = null;
  if (bits & BTN.up) dir = "up";
  else if (bits & BTN.down) dir = "down";
  else if (bits & BTN.left) dir = "left";
  else if (bits & BTN.right) dir = "right";
  else if (state && Math.abs(state.ly) > 0.6 && Math.abs(state.ly) >= Math.abs(state.lx)) dir = state.ly > 0 ? "up" : "down";
  else if (state && Math.abs(state.lx) > 0.6) dir = state.lx > 0 ? "right" : "left";
  const now = performance.now();
  const held = navHeld.get(local);
  if (!held || held.dir !== dir) {
    navHeld.set(local, { dir, at: now, repeats: 0 });
    return dir;
  }
  if (dir && now - held.at > (held.repeats ? 130 : 400)) {
    held.at = now;
    held.repeats++;
    return dir;
  }
  return null;
}

function navigate(bits, local, state) {
  const dialogOpen = !$("dialog").classList.contains("hidden");
  if (controlsOpen && capture && !dialogOpen) return;
  if (menuOpen && !dialogOpen && !controlsOpen) {
    const items = menuItems();
    const dir = navDirection(local, bits, state);
    if (dir === "down") menuIndex = (menuIndex + 1) % items.length;
    if (dir === "up") menuIndex = (menuIndex + items.length - 1) % items.length;
    if (pressed(local, bits, BTN.a)) items[menuIndex].click();
    const adjust = items[menuIndex] && items[menuIndex].dataset.adjust;
    if (adjust && (dir === "left" || dir === "right")) {
      if (adjust === "volume") changeVolume(dir === "right" ? 10 : -10);
      else stepQuality(dir === "right" ? 1 : -1);
    }
    if (pressed(local, bits, BTN.b) || pressed(local, bits, BTN.nexus)) closeMenu();
    if (menuOpen) renderMenu();
    return;
  }
  // Everywhere else the focus moves like a console's: to the nearest thing in that direction.
  const dir = navDirection(local, bits, state);
  if (dir) moveFocus(dir);
  if (pressed(local, bits, BTN.a)) activate(document.activeElement);
  if (pressed(local, bits, BTN.b)) goBack();
  if (pressed(local, bits, BTN.x)) pressHint("X");
  if (pressed(local, bits, BTN.y)) pressHint("Y");
  if (pressed(local, bits, BTN.menu)) pressHint("≡");
  if (pressed(local, bits, BTN.lb)) pressHint("LB");
  if (pressed(local, bits, BTN.rb)) pressHint("RB");
}

// One player per browser by default: every controller, the keyboard and the
// mouse are merged, so you can switch between them (or use them together).
// "Separate players" gives each controller its own console slot instead.
let separatePlayers = localStorage.getItem("zp-separate") === "on";
const MERGED_LOCAL = 0;

function combine(states) {
  const out = neutral();
  const bigger = (a, b) => (Math.hypot(b[0], b[1]) > Math.hypot(a[0], a[1]) ? b : a);
  let left = [0, 0];
  let right = [0, 0];
  for (const s of states) {
    out.buttons |= s.buttons;
    left = bigger(left, [s.lx, s.ly]);
    right = bigger(right, [s.rx, s.ry]);
    out.lt = Math.max(out.lt, s.lt);
    out.rt = Math.max(out.rt, s.rt);
  }
  [out.lx, out.ly] = left;
  [out.rx, out.ry] = right;
  return out;
}

let mergedWasActive = false;
const nexusDown = new Map(); // controller → when its Xbox button went down (-1: already sent on)

function pollPads() {
  if (capture) runCapture();
  const inStream = watching() && !$("stream").classList.contains("hidden");
  const playing = inStream && !menuOpen && !controlsOpen;
  const states = new Map(); // local index → state, for this tick
  let combo = false;
  let wantsMenu = false;
  for (const gp of readPads()) {
    const state = padState(gp);
    if ((state.buttons & BTN.view) && (state.buttons & BTN.menu)) combo = true;
    const held = state.buttons;
    if (playing) {
      // A short press of the Xbox button opens ZeroPlay's menu; held for a
      // second it goes on to the Xbox (its guide).
      const since = nexusDown.get(gp.index);
      if (held & BTN.nexus) {
        if (since === undefined) nexusDown.set(gp.index, performance.now());
        else if (since > 0 && performance.now() - since > 800) { nexusDown.set(gp.index, -1); sendGuide(); }
      } else if (since !== undefined) {
        nexusDown.delete(gp.index);
        if (since > 0) wantsMenu = true;
      }
      state.buttons &= ~BTN.nexus;
      states.set(gp.index, state);
    } else navigate(held, gp.index, state);
    prevButtons.set(gp.index, held);
  }
  if (wantsMenu) { openMenu(); return; }
  updateMouseStick();
  const kbActive = playing && (keysDown.size > 0 || mouseLocked());
  if (kbActive) states.set(KEYBOARD_LOCAL, keyboardState());

  // The gyro goes onto the first controller (or the merged one).
  if (playing && gyro.on) {
    const first = separatePlayers ? (states.keys().next().value ?? KEYBOARD_LOCAL) : null;
    if (separatePlayers) states.set(first, addGyro(states.get(first) || neutral()));
    else if (states.size || (motion && performance.now() - motion.at < 250)) {
      const merged = addGyro(states.size ? combine([...states.values()]) : neutral());
      states.clear();
      states.set(MERGED_LOCAL, merged);
    }
  }

  if (separatePlayers) {
    for (const [local, state] of states) sendPad(local, state);
    if (!kbActive && kbWasActive) sendPad(KEYBOARD_LOCAL, neutral());
    // Controllers that went away are unplugged on the console too.
    for (const local of [...sent.keys()]) {
      if (local !== KEYBOARD_LOCAL && !states.has(local) && playing) {
        send({ t: "unplug", local });
        sent.delete(local);
      }
    }
  } else if (states.size) {
    sendPad(MERGED_LOCAL, combine([...states.values()]));
    mergedWasActive = true;
  } else if (mergedWasActive) {
    sendPad(MERGED_LOCAL, neutral());
    mergedWasActive = false;
  }
  kbWasActive = kbActive;

  // Holding View + Menu for 0.8 s opens or closes the menu.
  if (combo && inStream) {
    if (!comboSince) comboSince = performance.now();
    else if (performance.now() - comboSince > 800 && comboSince !== -1) {
      comboSince = -1;
      if (menuOpen) closeMenu(); else openMenu();
    }
  } else {
    comboSince = 0;
  }
  show($("mouse-hint"), playing && !mouseLocked() && performance.now() - mouseSeenAt < 4000);
}
// Read the controllers every frame, like games do, with a timer as a backup
// for when the browser slows frames down.
let lastPoll = 0;
function pollTick() {
  const now = performance.now();
  if (now - lastPoll < 4) return;
  lastPoll = now;
  pollPads();
}
function pollFrame() {
  pollTick();
  requestAnimationFrame(pollFrame);
}
requestAnimationFrame(pollFrame);
setInterval(pollTick, 8);

// ── Keyboard as a controller (fixed layout for now) ─────────────────────────

const KEY_BUTTONS = {
  Space: BTN.a, KeyB: BTN.b, Backspace: BTN.b, KeyX: BTN.x, KeyY: BTN.y,
  KeyQ: BTN.lb, KeyE: BTN.rb, Tab: BTN.view, Enter: BTN.menu,
  KeyF: BTN.ls, KeyG: BTN.rs,
  ArrowUp: BTN.up, ArrowDown: BTN.down, ArrowLeft: BTN.left, ArrowRight: BTN.right,
};
const KEY_OTHER = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "KeyI", "KeyJ", "KeyK", "KeyL", "KeyZ", "KeyC"]);
const keysDown = new Set();

let kbWasActive = false;

function keyboardState() {
  const k = (code) => (keysDown.has(code) ? 1 : 0);
  const clamp = (v) => Math.max(-1, Math.min(1, v));
  let buttons = mouseButtons | wheelButtons();
  for (const code of keysDown) buttons |= KEY_BUTTONS[code] || 0;
  return {
    buttons,
    lx: k("KeyD") - k("KeyA"), ly: k("KeyW") - k("KeyS"),
    rx: clamp(k("KeyL") - k("KeyJ") + shapedX), ry: clamp(k("KeyI") - k("KeyK") + shapedY),
    lt: Math.max(k("KeyZ"), mouseLT), rt: Math.max(k("KeyC"), mouseRT),
  };
}

// ── Mouse as the right stick (while the pointer is captured) ────────────────
// Left click = RT, right click = LT, middle click = RS, wheel = RB / LB,
// back / forward side buttons = B / Y.

let mouseDX = 0;
let mouseDY = 0;
let stickX = 0;
let stickY = 0;
let mouseButtons = 0;
let mouseLT = 0;
let mouseRT = 0;
let wheelBit = 0;
let wheelUntil = 0;

function mouseLocked() {
  return document.pointerLockElement === $("video");
}

function wheelButtons() {
  return performance.now() < wheelUntil ? wheelBit : 0;
}

// Mouse movement is turned into stick speed. Games ignore small stick
// movements (their dead zone), so any movement starts past it.
function updateMouseStick() {
  const scale = mouseSens / 10;
  const smooth = (current, delta) => current * 0.5 + delta * scale * 0.5;
  stickX = smooth(stickX, mouseDX);
  stickY = smooth(stickY, -mouseDY);
  mouseDX = 0;
  mouseDY = 0;
  const shape = (v) => {
    const a = Math.abs(v);
    if (a < 0.01) return 0;
    return Math.sign(v) * Math.min(1, 0.2 + a * 0.8);
  };
  stickX = Math.abs(stickX) < 0.01 ? 0 : stickX;
  stickY = Math.abs(stickY) < 0.01 ? 0 : stickY;
  stickX = Math.max(-1.5, Math.min(1.5, stickX));
  stickY = Math.max(-1.5, Math.min(1.5, stickY));
  shapedX = shape(stickX);
  shapedY = shape(stickY);
}
let shapedX = 0;
let shapedY = 0;

// A real mouse moving over the picture (not a touch, and not a TV remote).
$("video").addEventListener("pointermove", (event) => {
  if (event.pointerType === "mouse" && (event.movementX || event.movementY) && !mouseLocked()) {
    mouseSeenAt = performance.now();
  }
});

$("video").addEventListener("click", (event) => {
  if (event.pointerType && event.pointerType !== "mouse") return;
  if (!menuOpen && !controlsOpen && !mouseLocked()) {
    mouseSeenAt = 0;
    if (!mouseUsed) { mouseUsed = true; localStorage.setItem("zp-mouse-used", "1"); }
    const request = $("video").requestPointerLock({ unadjustedMovement: true });
    if (request && request.catch) request.catch(() => $("video").requestPointerLock());
  }
});

document.addEventListener("pointerlockchange", () => {
  if (!mouseLocked()) {
    mouseButtons = 0;
    mouseLT = 0;
    mouseRT = 0;
    stickX = stickY = shapedX = shapedY = 0;
  }
});

document.addEventListener("mousemove", (event) => {
  if (!mouseLocked()) return;
  mouseDX += event.movementX;
  mouseDY += event.movementY;
});

const MOUSE_BUTTONS = { 1: BTN.rs, 3: BTN.b, 4: BTN.y };
function onMouseButton(event, down) {
  if (!mouseLocked()) return;
  event.preventDefault();
  if (event.button === 0) mouseRT = down ? 1 : 0;
  else if (event.button === 2) mouseLT = down ? 1 : 0;
  else if (MOUSE_BUTTONS[event.button]) {
    if (down) mouseButtons |= MOUSE_BUTTONS[event.button];
    else mouseButtons &= ~MOUSE_BUTTONS[event.button];
  }
}
document.addEventListener("mousedown", (event) => onMouseButton(event, true));
document.addEventListener("mouseup", (event) => onMouseButton(event, false));
document.addEventListener("contextmenu", (event) => { if (mouseLocked()) event.preventDefault(); });
document.addEventListener("wheel", (event) => {
  if (!mouseLocked() || !event.deltaY) return;
  wheelBit = event.deltaY < 0 ? BTN.rb : BTN.lb;
  wheelUntil = performance.now() + 120;
}, { passive: true });

window.addEventListener("keydown", (event) => {
  const inStream = !$("stream").classList.contains("hidden");
  if (!inStream) return;
  if (menuOpen && document.activeElement === $("m-volume") && (event.code === "ArrowLeft" || event.code === "ArrowRight")) {
    event.preventDefault();
    changeVolume(event.code === "ArrowRight" ? 10 : -10);
    return;
  }
  if (event.code === "F1" || event.code === "Escape") {
    event.preventDefault();
    if (menuOpen) closeMenu(); else openMenu();
    return;
  }
  if (menuOpen || controlsOpen) return;
  if (KEY_BUTTONS[event.code] !== undefined || KEY_OTHER.has(event.code)) {
    event.preventDefault();
    keysDown.add(event.code);
  }
});

window.addEventListener("keyup", (event) => {
  if (!keysDown.delete(event.code)) return;
  event.preventDefault();
});

window.addEventListener("blur", () => {
  keysDown.clear();
});

// ── Rumble ───────────────────────────────────────────────────────────────────

function onRumble(r) {
  const gp = readPads().find((p) => p.index === r.local);
  if (!gp || !gp.vibrationActuator || !r.ms || !sticks.rumble) return;
  gp.vibrationActuator.playEffect("dual-rumble", {
    duration: r.ms,
    strongMagnitude: Math.min(1, r.left),
    weakMagnitude: Math.min(1, r.right),
    leftTrigger: Math.min(1, r.leftTrigger),
    rightTrigger: Math.min(1, r.rightTrigger),
  }).catch(() => {});
}

// ── Notices, countdowns, turn clock ─────────────────────────────────────────

function clock(seconds) {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

let countdownTimer = 0;
function onNotice(message) {
  if (!message.countdown) return toast(message.text, true);
  let left = message.countdown;
  $("countdown-text").textContent = message.text;
  $("countdown-number").textContent = left;
  show($("countdown"), true);
  clearInterval(countdownTimer);
  countdownTimer = setInterval(() => {
    left -= 1;
    $("countdown-number").textContent = left;
    if (left <= 0) { clearInterval(countdownTimer); show($("countdown"), false); }
  }, 1000);
}

// Any input during an AFK countdown hides it again (the server resets too).
function hideCountdownOnInput() {
  if (!$("countdown").classList.contains("hidden") && /input/i.test($("countdown-text").textContent)) {
    clearInterval(countdownTimer);
    show($("countdown"), false);
  }
}

let turnInfoAt = 0;
let turnInfoLeft = null;
function turnLeft() {
  return turnInfoLeft == null ? null : turnInfoLeft - (performance.now() - turnInfoAt) / 1000;
}
function renderTurnChip(s) {
  const turns = (s && s.turns) || {};
  turnInfoLeft = turns.inControl && turns.secondsLeft != null ? turns.secondsLeft : null;
  turnInfoAt = performance.now();
}
setInterval(() => {
  const left = turnLeft();
  show($("turn-chip"), left != null);
  if (left != null) $("turn-chip").textContent = `Turn ${clock(left)}${status && status.turns && status.turns.askedForTime ? " (paused)" : ""}`;
  if (recorder) $("rec-time").textContent = clock(recordSeconds());
  if (menuOpen) renderMenu();
}, 1000);

// ── Audio (per device) ──────────────────────────────────────────────────────

let volume = Number(localStorage.getItem("zp-volume") ?? 100);
let muted = localStorage.getItem("zp-muted") === "on";
function applyAudio() {
  const video = $("video");
  video.volume = Math.max(0, Math.min(1, volume / 100));
  video.muted = muted || video.dataset.autoplayMuted === "1";
  localStorage.setItem("zp-volume", String(volume));
  localStorage.setItem("zp-muted", muted ? "on" : "off");
}
function changeVolume(step) {
  volume = Math.max(0, Math.min(100, volume + step));
  if (step > 0) muted = false;
  applyAudio();
  renderMenu();
}
applyAudio();

// ── Recording (on this device; the stream is not touched) ───────────────────

let recorder = null;
let recordChunks = [];
let recordStarted = 0;
let recordType = "";
function recordSeconds() {
  return recorder ? (performance.now() - recordStarted) / 1000 : 0;
}
function startRecording() {
  const stream = $("video").srcObject;
  if (!stream || typeof MediaRecorder === "undefined") return toast("This browser cannot record.");
  const types = ["video/mp4;codecs=avc1.640028,mp4a.40.2", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm"];
  recordType = types.find((t) => MediaRecorder.isTypeSupported(t)) || "";
  try {
    recorder = new MediaRecorder(stream, recordType ? { mimeType: recordType, videoBitsPerSecond: 16_000_000 } : undefined);
  } catch (error) {
    recorder = null;
    return toast(`Could not start recording: ${error.message}`);
  }
  recordChunks = [];
  recorder.ondataavailable = (event) => { if (event.data.size) recordChunks.push(event.data); };
  recorder.onstop = saveRecording;
  recorder.start(1000);
  recordStarted = performance.now();
  show($("rec-chip"), true);
  toast("Recording on this device.", true);
}
function stopRecording() {
  if (!recorder) return;
  const r = recorder;
  recorder = null;
  show($("rec-chip"), false);
  r.stop();
}
function saveRecording() {
  const type = recordType.split(";")[0] || "video/webm";
  const blob = new Blob(recordChunks, { type });
  recordChunks = [];
  const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `ZeroPlay ${stamp}.${type.includes("mp4") ? "mp4" : "webm"}`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  toast("Recording saved to this device.", true);
}

// ── App on the home screen ──────────────────────────────────────────────────

// Service workers need https (or the home network's http://localhost); on a
// plain http address the page still installs on iOS through the manifest.
if ("serviceWorker" in navigator && window.isSecureContext) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}
// iOS home-screen apps have a WebKit bug where controllers sometimes do not
// show up (most often after the app was closed with the controller still on).
// Tapping the page or turning the controller off and on brings it back, so
// say so when no controller has been seen.
const iosApp = navigator.standalone === true || (window.matchMedia("(display-mode: standalone)").matches && /iP(hone|ad|od)/.test(navigator.userAgent));
let padSeen = false;
let padHintClosed = false;
window.addEventListener("gamepadconnected", () => { padSeen = true; show($("pad-hint"), false); });
$("pad-hint-close").onclick = () => { padHintClosed = true; show($("pad-hint"), false); };
if (iosApp) {
  setInterval(() => {
    const pads = readPads();
    if (pads.length) padSeen = true;
    const onScreen = !$("home").classList.contains("hidden") || !$("stream").classList.contains("hidden");
    show($("pad-hint"), iosApp && !padSeen && !padHintClosed && onScreen && performance.now() > 4000);
  }, 1000);
}

// The clock, on Home and in the game menu.
function tick() {
  const now = new Date();
  const text = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  $("clock").textContent = text;
  $("menu-clock").textContent = text;
  if (menuOpen) renderMenu();
}
tick();
setInterval(tick, 10000);

// Opened from an app (Korie's ZeroPlay add-on): "#session=…" hands over its sign-in, so
// nobody types a password with a remote; "?play=1&console=…" goes straight to the stream.
let autoPlay = false;
async function fromApp() {
  const hash = new URLSearchParams(location.hash.slice(1));
  const token = hash.get("session");
  if (token) {
    try {
      await fetch("/api/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) });
    } catch {}
  }
  const query = new URLSearchParams(location.search);
  if (query.get("console")) selected = query.get("console");
  if (query.has("play")) autoPlay = true;
  if (token || query.has("play") || query.has("console")) history.replaceState(null, "", location.pathname);
}

fromApp().finally(checkAccess);

// ── Moving around: layers, focus, questions ─────────────────────────────────
// Library, Settings, Addons, Look and themes and Who is playing lie over Home.
// Wherever you are, the arrow keys, a TV remote and a controller move the
// focus to the nearest thing in that direction; Enter or A chooses it, Escape
// or B goes back.

const LAYERS = { library: "library", settings: "profiles", who: "who" };
const layers = []; // open layers, the top one last: { name, back }
const layer = () => (layers.length ? layers[layers.length - 1].name : null);
let settingsSection = "consoles";

function openLayer(name, keepFilter) {
  if (layer() === name) return;
  layers.push({ name, back: document.activeElement });
  profilesOpen = name === "settings";
  if (name === "settings") {
    lastAdmin = "";
    const waiting = status && status.admin && (status.admin.requests.length || (status.admin.timeRequests || []).length);
    showSection(waiting ? "people" : settingsSection);
    if (status) renderProfiles(status);
  }
  if (name === "library") {
    libKey = libSideKey = "";
    if (!keepFilter) libFilter = "";
    if (status) renderLibrary(status);
  }
  if (name === "who" && status) renderWho(status);
  applyLayer();
  const first = name === "library" ? $("game-grid").firstElementChild
    : name === "settings" ? $("settings-nav").querySelector(".side-item.active")
    : name === "who" ? $("who-list").querySelector(".me") : null;
  focusEl(first && first.getClientRects().length ? first : firstFocus(scopeRoot()));
}

function closeLayer() {
  const top = layers.pop();
  if (!top) return;
  profilesOpen = layer() === "settings";
  if (top.name === "settings") { editing = null; consoleDetail = null; }
  applyLayer();
  if (top.back && top.back.isConnected && top.back.getClientRects().length) focusEl(top.back);
  else ensureFocus();
}

function applyLayer() {
  const top = layer();
  for (const [name, id] of Object.entries(LAYERS)) show($(id), name === top);
  $("home-main").inert = !!top;
}

const sectionItems = () => [...document.querySelectorAll("#settings-nav .side-item")].filter((i) => i.getClientRects().length || !i.classList.contains("admin-only") || document.body.classList.contains("is-admin"));
function showSection(name) {
  const items = [...document.querySelectorAll("#settings-nav .side-item")];
  const wanted = items.find((i) => i.dataset.section === name);
  if (!wanted || (wanted.classList.contains("admin-only") && !document.body.classList.contains("is-admin"))) name = "consoles";
  settingsSection = name;
  if (name !== "consoles") consoleDetail = null;
  for (const item of items) item.classList.toggle("active", item.dataset.section === name);
  for (const pane of document.querySelectorAll("#profiles [data-pane]")) show(pane, pane.dataset.pane === name);
  if (status) renderConsoles(status);
}
// Opens Settings on one of its sections, from anywhere.
function openSettings(section) {
  while (layer() && layer() !== "settings") closeLayer();
  if (layer() !== "settings") openLayer("settings");
  showSection(section);
  focusEl($("settings-nav").querySelector(".side-item.active"));
}
function stepSection(step) {
  const items = sectionItems();
  const i = items.findIndex((x) => x.dataset.section === settingsSection);
  const next = items[(i + step + items.length) % items.length];
  showSection(next.dataset.section);
  focusEl(next);
}
// Moving onto a section opens it, so only one is ever marked.
for (const item of document.querySelectorAll("#settings-nav .side-item")) {
  item.onclick = () => showSection(item.dataset.section);
  item.onfocus = () => { if (settingsSection !== item.dataset.section) showSection(item.dataset.section); };
}

// What the arrows move within: the question on top, else Controls, else the open layer, else the screen showing.
function scopeRoot() {
  if (!$("dialog").classList.contains("hidden")) return $("dialog");
  if (controlsOpen) return $("controls");
  if (menuOpen) return null;
  if (!$("home").classList.contains("hidden")) return layer() ? $(LAYERS[layer()]) : $("home-main");
  for (const name of ["login", "setup", "signin", "waking", "notsetup"]) if (!$(name).classList.contains("hidden")) return $(name);
  return null;
}

const FOCUSABLE = 'button, a[href], input, select, textarea';
function focusables(root) {
  return [...root.querySelectorAll(FOCUSABLE)].filter((e) => !e.disabled && e.getClientRects().length > 0 && !e.closest("[inert]") && !e.matches(".hint[data-hint]"));
}
const isTextField = (e) => !!e && e.matches && e.matches('input:not([type="checkbox"]):not([type="color"]), textarea');

// Where the focus starts: not in a text field on a touch screen, where that
// would pop up the keyboard (and on iOS take the controller's input away).
function firstFocus(root) {
  if (!root) return null;
  // In Settings the place to start is the section that is open.
  if (root === $("profiles")) { const active = $("settings-nav").querySelector(".side-item.active"); if (active && active.getClientRects().length) return active; }
  const list = focusables(root);
  const touch = window.matchMedia("(pointer: coarse)").matches;
  return (touch ? list.find((e) => !isTextField(e)) : list[0]) || null;
}

function focusEl(e) {
  if (!e) return;
  e.focus({ preventScroll: true });
  e.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
}

// Keeps something focused, so the arrows always have a place to start from.
function ensureFocus() {
  const root = scopeRoot();
  if (!root) return;
  const active = document.activeElement;
  if (active && active !== document.body && root.contains(active) && active.getClientRects().length > 0) return;
  const card = $("game-tiles").firstElementChild;
  const first = root === $("home-main") && card && card.getClientRects().length ? card : firstFocus(root);
  if (first) first.focus({ preventScroll: true });
}

// Where the focus goes for up, down, left and right is decided by
// js-spatial-navigation (the library LG's TV framework grew from). Here it is
// only told which groups of things belong together. It listens to nothing
// itself: the keys and the controller are passed to it from this file, so
// typing in a field and playing with the arrow keys keep working.
const inScope = (e) => { const root = scopeRoot(); return !!root && root.contains(e) && !e.closest("[inert]") && !e.matches(".hint[data-hint]") && e.getClientRects().length > 0; };
SpatialNavigation.init();
SpatialNavigation.pause();
SpatialNavigation.set({ navigableFilter: inScope, straightOverlapThreshold: 0.3 });
const stay = { left: "", right: "" }; // a row: left and right never leave it
for (const [id, selector, more] of [
  ["dialog", "#dialog button, #dialog input"],
  ["home-top", "#home-main .topbar button, #home-main .jump-head button, #phone-tabs button"],
  ["home-cards", "#game-tiles .card", { enterTo: "last-focused", leaveFor: stay }],
  ["home-shortcuts", "#home-main .shortcut", { enterTo: "last-focused", defaultElement: "#btn-library", leaveFor: stay }],
  ["lib-tools", "#library .tools button"],
  ["lib-side", "#library .sources button", { enterTo: "default-element", defaultElement: "#lib-sources .active" }],
  ["lib-grid", "#game-grid .card", { enterTo: "last-focused" }],
  ["set-nav", "#settings-nav .side-item", { enterTo: "default-element", defaultElement: "#settings-nav .side-item.active" }],
  ["set-pane", "#profiles .pane button, #profiles .pane a[href], #profiles .pane input, #profiles .pane select"],
  ["who", "#who-list button"],
  ["ctl-tabs", "#controls-pads button", { enterTo: "default-element", defaultElement: "#controls-pads .active" }],
  ["ctl-buttons", "#controls-binds button", { enterTo: "last-focused" }],
  ["ctl-sticks", "#controls-sticks button", { enterTo: "last-focused" }],
  ["ctl-gyro", "#controls-gyro button, #controls-scope button", { enterTo: "last-focused" }],
  ["rest", FOCUSABLE],
]) SpatialNavigation.add({ id, selector, ...(more || {}) });

function moveFocus(dir) {
  const root = scopeRoot();
  if (!root) return false;
  const from = document.activeElement;
  if (!from || from === document.body || !inScope(from)) {
    focusEl(firstFocus(root));
    return true;
  }
  // A value that steps with left and right.
  if ((dir === "left" || dir === "right") && typeof from.adjust === "function") {
    from.adjust(dir === "right" ? 1 : -1);
    return true;
  }
  if (!SpatialNavigation.move(dir)) return false;
  const now = document.activeElement;
  if (now && now !== from) now.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
  return true;
}

// A or Enter on the focused thing. A list that cannot be opened with a
// controller steps to its next choice instead.
function activate(e) {
  if (!e || e === document.body) return;
  if (e.matches("select")) {
    if (!e.options.length) return;
    e.selectedIndex = (e.selectedIndex + 1) % e.options.length;
    e.dispatchEvent(new Event("change", { bubbles: true }));
    return;
  }
  if (isTextField(e)) return;
  e.click();
}

function goBack() {
  if (!$("dialog").classList.contains("hidden")) { closeDialog(null); return true; }
  if (controlsOpen) { if (capture) { capture = null; renderControls(); } else closeControls(); return true; }
  if (layer() === "settings" && consoleDetail && settingsSection === "consoles") { closeConsole(); return true; }
  if (layer()) { closeLayer(); return true; }
  if (!$("waking").classList.contains("hidden")) { send({ t: "stop" }); return true; }
  return false;
}

window.addEventListener("keydown", (event) => {
  const dialogOpen = !$("dialog").classList.contains("hidden");
  const inStream = !$("stream").classList.contains("hidden");
  const DIRS = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };
  const dir = DIRS[event.key];
  if (!dialogOpen && !controlsOpen && inStream) {
    if (!menuOpen) return;
    // The in-game menu.
    const items = menuItems();
    const adjust = items[menuIndex] && items[menuIndex].dataset.adjust;
    if (dir === "down" || dir === "up") {
      event.preventDefault();
      menuIndex = (menuIndex + (dir === "down" ? 1 : items.length - 1)) % items.length;
      renderMenu();
    } else if (event.key === "Enter" && items[menuIndex]) {
      event.preventDefault();
      items[menuIndex].click();
    } else if (adjust && (dir === "left" || dir === "right")) {
      event.preventDefault();
      if (adjust === "volume") changeVolume(dir === "right" ? 10 : -10);
      else stepQuality(dir === "right" ? 1 : -1);
    }
    return;
  }
  if (controlsOpen && capture) return;
  const target = event.target;
  const typing = isTextField(target);
  if (dir) {
    if (typing && (dir === "left" || dir === "right") && target.value) return;
    if (target.matches && target.matches("select") && (dir === "up" || dir === "down")) return;
    event.preventDefault();
    moveFocus(dir);
    return;
  }
  if (event.key === "Enter" && target.matches && target.matches('input[type="checkbox"]')) {
    event.preventDefault();
    target.click();
    return;
  }
  if (event.key === "Enter" && target === $("dialog-input")) {
    event.preventDefault();
    closeDialog("ok");
    return;
  }
  if (event.key === "Escape" || (event.key === "Backspace" && !typing)) {
    if (goBack()) event.preventDefault();
    return;
  }
  // The shoulder buttons and the other hint buttons, from a keyboard.
  if (typing || event.ctrlKey || event.metaKey || event.altKey) return;
  const glyph = { PageUp: "LB", PageDown: "RB", x: "X", y: "Y", ContextMenu: "≡", m: "≡" }[event.key];
  if (glyph && pressHint(glyph)) event.preventDefault();
});

// A question, or a short list of choices. Gives back the chosen value, or
// null. With `input`, the "ok" choice gives back what was typed.
let dialogResolve = null;
let dialogReturn = null;
function ask({ title, text, options, input, colors }) {
  if (dialogResolve) closeDialog(null);
  return new Promise((resolve) => {
    dialogReturn = document.activeElement;
    $("dialog-title").textContent = title;
    $("dialog-text").textContent = text || "";
    show($("dialog-text"), !!text);
    show($("dialog-input"), !!input);
    show($("dialog-colors"), !!colors);
    $("dialog-colors").replaceChildren(...(colors || []).map((c) => {
      const b = el("button", { type: "button", className: c.toLowerCase() === theme.accent.toLowerCase() ? "active" : "" });
      b.style.background = c;
      b.setAttribute("aria-label", c);
      b.onclick = () => closeDialog(c);
      return b;
    }));
    if (input) {
      $("dialog-input").placeholder = input.placeholder || "";
      $("dialog-input").value = input.value || "";
    }
    $("dialog-buttons").replaceChildren(...options.map((o) => {
      const button = el("button", { className: o.danger ? "danger" : "", type: "button" },
        el("span", { textContent: o.label }), o.note ? el("small", { textContent: o.note }) : null);
      button.onclick = () => closeDialog(o.value);
      return button;
    }));
    dialogResolve = resolve;
    show($("dialog"), true);
    const touch = window.matchMedia("(pointer: coarse)").matches;
    const first = colors ? ($("dialog-colors").querySelector(".active") || $("dialog-colors").firstElementChild)
      : input && !touch ? $("dialog-input") : $("dialog-buttons").firstElementChild;
    if (first) first.focus({ preventScroll: true });
  });
}
function closeDialog(value) {
  if (!dialogResolve) return;
  const typed = !$("dialog-input").classList.contains("hidden");
  if (typed && value === "ok") value = $("dialog-input").value;
  show($("dialog"), false);
  const resolve = dialogResolve;
  dialogResolve = null;
  if (dialogReturn && dialogReturn.isConnected && dialogReturn.getClientRects().length) dialogReturn.focus({ preventScroll: true });
  else ensureFocus();
  resolve(value);
}
$("dialog").addEventListener("click", (event) => { if (event.target === $("dialog")) closeDialog(null); });
// Yes or no. For something that cannot be undone, Cancel comes first.
function confirmAsk(title, text, yes, danger) {
  const go = { label: yes, value: true, danger: !!danger };
  const cancel = { label: "Cancel", value: false };
  return ask({ title, text, options: danger ? [cancel, go] : [go, cancel] }).then((v) => v === true);
}

// ── Look: background, accent colour and size (saved on this device) ─────────

const SIZES = [[0.9, "Small"], [1, "Normal"], [1.1, "Large"], [1.2, "Larger"]];
const theme = { bg: "dark", accent: "#3DF5A7", art: true, follow: false, size: 1, ...loadJson("zp-theme", {}) };
const prefersLight = window.matchMedia("(prefers-color-scheme: light)");

function applyTheme() {
  const root = document.documentElement;
  if (!["dark", "light", "black", "midnight"].includes(theme.bg)) theme.bg = "dark";
  if (!/^#[0-9a-f]{6}$/i.test(theme.accent)) theme.accent = "#3DF5A7";
  if (!SIZES.find((s) => s[0] === theme.size)) theme.size = 1;
  const bg = theme.follow ? (prefersLight.matches ? "light" : "dark") : theme.bg;
  root.dataset.bg = bg;
  root.style.setProperty("--accent", theme.accent);
  root.style.setProperty("--scale", String(theme.size));
  // Dark or white text on the accent, whichever reads better.
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(theme.accent.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  root.style.setProperty("--on-accent", 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.3 ? "#17181c" : "#ffffff");
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = getComputedStyle(root).getPropertyValue("--bg").trim() || "#17181c";
  for (const button of document.querySelectorAll("#theme-bgs .bg-choice")) button.classList.toggle("active", button.dataset.bg === bg);
  for (const button of document.querySelectorAll("#theme-accents .swatch")) button.classList.toggle("active", button.dataset.accent.toLowerCase() === theme.accent.toLowerCase());
  const preset = [...document.querySelectorAll("#theme-accents .swatch")].some((b) => b.dataset.accent.toLowerCase() === theme.accent.toLowerCase());
  $("theme-custom").querySelector(".value").textContent = preset ? "Pick" : theme.accent.toUpperCase();
  $("theme-follow").querySelector(".value").textContent = theme.follow ? "On" : "Off";
  $("theme-art").querySelector(".value").textContent = theme.art ? "On" : "Off";
  $("theme-size").querySelector(".value").textContent = `◀ ${SIZES.find((s) => s[0] === theme.size)[1]} ▶`;
  if (!theme.art) showBackdrop("");
  try { localStorage.setItem("zp-theme", JSON.stringify(theme)); } catch {}
}
for (const button of document.querySelectorAll("#theme-bgs .bg-choice")) button.onclick = () => { theme.bg = button.dataset.bg; theme.follow = false; applyTheme(); };
for (const button of document.querySelectorAll("#theme-accents .swatch")) button.onclick = () => { theme.accent = button.dataset.accent; applyTheme(); };
// ZeroPlay's own colour chooser, so a controller or a remote can use it too.
function hslHex(h, s, l) {
  const a = s * Math.min(l, 1 - l);
  const f = (n) => { const k = (n + h / 30) % 12; return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, "0"); };
  return `#${f(0)}${f(8)}${f(4)}`;
}
$("theme-custom").onclick = async () => {
  const colors = [];
  for (const l of [0.78, 0.66, 0.55, 0.44]) for (let h = 0; h < 360; h += 30) colors.push(hslHex(h, 0.92, l));
  const picked = await ask({ title: "Own accent colour", colors, options: [{ label: "Cancel", value: null }] });
  if (picked) { theme.accent = picked; applyTheme(); }
};
$("theme-follow").onclick = () => { theme.follow = !theme.follow; applyTheme(); };
$("theme-art").onclick = () => { theme.art = !theme.art; applyTheme(); };
function stepSize(step, wrap) {
  let i = SIZES.findIndex((s) => s[0] === theme.size) + step;
  if (i >= SIZES.length) i = wrap ? 0 : SIZES.length - 1;
  theme.size = SIZES[Math.max(0, i)][0];
  applyTheme();
}
$("theme-size").onclick = () => stepSize(1, true);
$("theme-size").adjust = (step) => stepSize(step, false);
prefersLight.addEventListener("change", applyTheme);
applyTheme();
