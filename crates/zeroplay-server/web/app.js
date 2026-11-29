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

// ── Controllers read by the app ─────────────────────────────────────────────
// The Windows and Linux app reads controllers itself (a browser cannot see a
// Steam Controller without Steam) and sends each one here as an Xbox
// controller. They are then used in place of the browser's own list.

let host = { app: false }; // what the app around the server offers; nothing in a browser
let nativePads = null; // slot → controller, once the app reads controllers
let nativeSocket = null;
// The Xbox button bits the app sends, in the order of a browser's "standard" controller.
const NATIVE_BITS = [16, 32, 64, 128, 4096, 8192, 0, 0, 8, 4, 16384, 32768, 256, 512, 1024, 2048, 2];
function nativeButtons(frame) {
  const bits = frame ? frame.buttons : 0;
  const list = NATIVE_BITS.map((bit) => { const on = !!(bits & bit); return { pressed: on, touched: on, value: on ? 1 : 0 }; });
  const trigger = (v) => ({ pressed: v > 0.5, touched: v > 0, value: v });
  list[6] = trigger(frame ? frame.left_trigger : 0);
  list[7] = trigger(frame ? frame.right_trigger : 0);
  return list;
}
function nativePad(slot, info) {
  return {
    index: slot, id: info.name, kind: info.kind, mapping: "standard", connected: true, native: true,
    buttons: nativeButtons(null), axes: [0, 0, 0, 0],
    vibrationActuator: { playEffect(_type, e) {
      if (nativeSocket && nativeSocket.readyState === 1) nativeSocket.send(JSON.stringify({ t: "rumble", slot, strong: e.strongMagnitude || 0, weak: e.weakMagnitude || 0, ms: e.duration || 0 }));
      return Promise.resolve();
    } },
  };
}
function onNativePads(message) {
  if (message.type === "list") {
    const next = new Map();
    for (const info of message.pads) {
      if (info.slot === null || info.slot === undefined || info.ignored) continue;
      const old = nativePads && nativePads.get(info.slot);
      const pad = nativePad(info.slot, info);
      if (old && old.id === pad.id) { pad.buttons = old.buttons; pad.axes = old.axes; }
      next.set(info.slot, pad);
    }
    nativePads = next;
    if (typeof draw === "function") draw();
  } else if (message.type === "frame" && nativePads) {
    const pad = nativePads.get(message.slot);
    if (!pad) return;
    const f = message.frame;
    pad.buttons = nativeButtons(f);
    // A browser's sticks have down as the positive direction.
    pad.axes = f ? [f.left_x, -f.left_y, f.right_x, -f.right_y] : [0, 0, 0, 0];
  }
}
function connectNativePads() {
  const socket = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/host/pads`);
  nativeSocket = socket;
  socket.onmessage = (event) => { try { onNativePads(JSON.parse(event.data)); } catch { /* not for us */ } };
  // Without the app's reader, the browser's own controllers are used again.
  socket.onclose = () => { nativePads = null; if (host.pads) setTimeout(connectNativePads, 2000); };
}
async function askHost() {
  try {
    const before = host.update && host.update.state;
    host = await (await fetch("/api/host")).json();
    if (host.pads && !nativeSocket) connectNativePads();
    const now = host.update && host.update.state;
    if (now === "ready" && before && before !== "ready") toast(`ZeroPlay ${host.update.version} is ready. It starts next time, or restart now under Settings, About.`, true);
    if (now !== before && typeof draw === "function") draw();
  } catch { /* an older server: no app around it */ }
}
async function restartApp() {
  if (!(await confirmAsk("Restart ZeroPlay?", `ZeroPlay closes and opens again as version ${host.update.version}. A game that is running keeps running on the console.`, "Restart"))) return;
  try { await fetch("/api/host/restart", { method: "POST" }); } catch { /* it is closing */ }
}
askHost();
setInterval(askHost, 20000);

function readPads() {
  if (nativePads) {
    // The app hears controllers even behind another window; the page only acts when it is in front.
    if (document.hasFocus()) return [...nativePads.values()];
    return [...nativePads.values()].map((pad) => ({ ...pad, buttons: nativeButtons(null), axes: [0, 0, 0, 0] }));
  }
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
  if (pressed(local, bits, 0xffff) && bits) inputUsed("big");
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
  if (wantsMenu) { inputUsed("big"); openMenu(); return; }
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

// ── The screens ──────────────────────────────────────────────────────────────
// Every place is drawn into #view from the newest status, in one of two
// designs that show the same places and the same data:
//   big screen: tabs along the top (LB / RB), one row, list or grid a screen,
//               for a controller or a TV remote;
//   desktop:    a game list down the side and a page per game, for a mouse,
//               keys and touch (also on a phone).
// A controller button switches to big screen, the mouse or a finger to
// desktop; Settings › Look and themes can lock one.

const PLACES = ["home", "library", "players", "controls", "settings"];
const PLACE_NAMES = { home: "Home", library: "Library", players: "Players", controls: "Controls", settings: "Settings" };
const V = { place: "home", pages: [], q: "", game: null, focus: null, libShow: 0, libSort: 0, ctl: null, wizard: 0 };
const page = () => V.pages[V.pages.length - 1] || null;
const view = $("view");
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
let H = []; // what the buttons of the page now showing do
let HK = {}; // what X, Y and ≡ do on it
const on = (fn) => `data-h="${H.push(fn) - 1}"`;
let lastLaunched = null; // { game, at }
let watchSince = 0;

// ── Which design ─────────────────────────────────────────────────────────────

const SIZES = [[0.9, "Small"], [1, "Normal"], [1.1, "Large"], [1.2, "Larger"]];
const theme = { bg: "dark", accent: "#3DF5A7", art: true, follow: false, size: 1, design: "auto", ...loadJson("zp-theme", {}) };
const prefersLight = window.matchMedia("(prefers-color-scheme: light)");
// With no mouse and no touch screen (a TV box), start on big screen.
let autoDesign = window.matchMedia("(any-pointer: fine)").matches || window.matchMedia("(any-pointer: coarse)").matches ? "desk" : "big";
const design = () => (theme.design === "big" || theme.design === "desk" ? theme.design : autoDesign);
function inputUsed(kind) {
  if (autoDesign === kind) return;
  autoDesign = kind;
  if (theme.design !== "auto") return;
  applyTheme();
  draw(true);
}
let moved = 0;
window.addEventListener("pointerdown", (e) => { if (e.pointerType !== "") inputUsed("desk"); }, true);
window.addEventListener("mousemove", (e) => { moved += Math.abs(e.movementX || 0) + Math.abs(e.movementY || 0); if (moved > 60) { moved = 0; if (!document.pointerLockElement) inputUsed("desk"); } }, true);

function applyTheme() {
  const root = document.documentElement;
  if (!["dark", "light", "black", "midnight"].includes(theme.bg)) theme.bg = "dark";
  if (!/^#[0-9a-f]{6}$/i.test(theme.accent)) theme.accent = "#3DF5A7";
  if (!SIZES.find((s) => s[0] === theme.size)) theme.size = 1;
  if (!["auto", "big", "desk"].includes(theme.design)) theme.design = "auto";
  root.dataset.bg = theme.follow ? (prefersLight.matches ? "light" : "dark") : theme.bg;
  root.dataset.design = design();
  root.style.setProperty("--accent", theme.accent);
  root.style.setProperty("--scale", String(theme.size));
  // Dark or white text on the accent, whichever reads better.
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(theme.accent.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  root.style.setProperty("--on-accent", 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.3 ? "#17181c" : "#ffffff");
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = getComputedStyle(root).getPropertyValue("--bg").trim() || "#17181c";
  try { localStorage.setItem("zp-theme", JSON.stringify(theme)); } catch {}
}
const setTheme = (change) => { Object.assign(theme, change); applyTheme(); draw(true); };
prefersLight.addEventListener("change", applyTheme);

// ── Questions ────────────────────────────────────────────────────────────────
// A question, or a short list of choices. Gives back the chosen value, or null.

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
    if (input) { $("dialog-input").placeholder = input.placeholder || ""; $("dialog-input").value = input.value || ""; }
    show($("dialog-colors"), !!colors);
    $("dialog-colors").replaceChildren(...(colors || []).map((c) => {
      const b = el("button", { type: "button", className: c.toLowerCase() === theme.accent.toLowerCase() ? "active" : "" });
      b.style.background = c;
      b.setAttribute("aria-label", c);
      b.onclick = () => closeDialog(c);
      return b;
    }));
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
  if (!$("dialog-input").classList.contains("hidden") && value === "ok") value = $("dialog-input").value;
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
// One of a list: gives back the chosen value, or undefined.
async function pick(title, choices, now, text) {
  const v = await ask({ title, text, options: [...choices.map(([value, label, note]) => ({ label, note: note || (value === now ? "Now" : ""), value: { v: value } })), { label: "Cancel", value: null }] });
  return v ? v.v : undefined;
}
const notYet = (what) => toast(`${what} is not available yet.`, true);

// ── The games ────────────────────────────────────────────────────────────────

const gamesOf = (s, consoleId) => ((s.games || {})[consoleId]) || [];
function hueOf(text) {
  let h = 0;
  for (const c of String(text)) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}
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
// Every game on every console once, the running one first, then by when this
// profile last started it through ZeroPlay, then in the console's own order.
function entries() {
  const s = status;
  const mine = new Map((s.recent || []).map((r) => [r.game, r.at * 1000]));
  const seen = new Map();
  for (const c of s.consoles || []) {
    for (const g of gamesOf(s, c.id)) {
      const old = seen.get(g.id);
      if (!old || (c.id === selected && old.console !== selected)) seen.set(g.id, { g, console: c.id, at: mine.get(g.id) || 0, running: isRunning(g, c.id) });
    }
  }
  const all = [...seen.values()];
  return all.map((e, i) => [e, i]).sort((a, b) => (b[0].running - a[0].running) || (b[0].at - a[0].at) || (a[1] - b[1])).map((x) => x[0]);
}
const isRunning = (g, consoleId) => status.stream.state === "live" && status.stream.title === g.name && status.stream.consoleId === consoleId;
const artOf = (g) => g.square || g.image || g.hero || "";
const heroOf = (g) => g.hero || g.image || g.square || "";
const myName = () => (status.you && status.you.profile && status.you.profile.name) || "";
const initial = (name) => (name || "?").trim().charAt(0).toUpperCase() || "?";
const consoleNow = () => (status.consoles || []).find((c) => c.id === selected) || null;
const consoleById = (id) => (status.consoles || []).find((c) => c.id === id) || null;
const dotOf = (c) => (c && c.power === "On" ? "on" : c && c.power === "ConnectedStandby" ? "standby" : "");
function playingText() {
  const names = status.players.map((p) => p.name);
  if (!names.length) return "Running now";
  return `${names.length > 1 ? names.slice(0, -1).join(", ") + " and " : ""}${names[names.length - 1]} playing`;
}
function subOf(e) { return e.running ? "Running now" : (ago(e.at) || "Installed"); }
function coverImg(g, cls) {
  const art = artOf(g);
  return art ? `<img class="${cls || "cover"}" src="${esc(art)}" alt="" loading="lazy">` : `<span class="${cls || "cover"} none" style="--hue: ${hueOf(g.name)}">${esc(g.name)}</span>`;
}

function launchGame(g, consoleId) {
  const target = consoleId || selected;
  if (!status || !target) return;
  selected = target;
  wantWatch = true;
  lastLaunched = { game: g, at: Date.now() };
  send({ t: "launch", console: target, game: g.id });
  if (status.stream.state === "live") onStatus(status);
}
function play() {
  if (!status || !selected) return;
  wantWatch = true;
  if (status.stream.state === "live") onStatus(status);
  else send({ t: "start", id: selected });
}
const wakeConsole = (id) => { send({ t: "wake", id: id || selected }); toast("Asked the console to wake up.", true); };
const refresh = () => { send({ t: "refresh" }); toast("Looking for consoles and games…", true); };
async function logOut() {
  await fetch("/api/logout", { method: "POST" }).catch(() => {});
  if (ws) ws.close();
}
function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen().catch(() => {});
}
async function closeGame() {
  if (status.stream.state !== "live") return toast("No game is running through ZeroPlay.", true);
  if (await confirmAsk("Close the game?", "This ends the stream for everyone. Closing the game on the Xbox itself is not available yet, so it keeps running there.", "End the stream", true)) {
    if (typeof closeMenu === "function" && menuOpen) closeMenu();
    wantWatch = false;
    send({ t: "stop" });
  }
}
async function pickConsole() {
  const consoles = status.consoles || [];
  if (!consoles.length) return toast(status.consoleError || "No consoles found. Turn on remote features on your Xbox.", true);
  const options = consoles.map((c) => ({ label: c.name, note: powerText(c.power) + (c.id === selected ? " · showing" : ""), value: c.id }));
  const now = consoleNow();
  if (now && now.power !== "On") options.push({ label: `Wake ${now.name}`, value: "wake" });
  options.push({ label: "Look for consoles and games again", value: "refresh" }, { label: "Close", value: null });
  const v = await ask({ title: "Console", options });
  if (v === "wake") wakeConsole();
  else if (v === "refresh") refresh();
  else if (v) { selected = v; draw(true); }
}
async function options() {
  const list = [{ label: "Choose console", value: "console" }, { label: "Look for consoles and games again", value: "refresh" }];
  if (document.fullscreenEnabled) list.push({ label: document.fullscreenElement ? "Leave full screen" : "Full screen", value: "full" });
  list.push({ label: "Log out", value: "logout" }, { label: "Close", value: null });
  const v = await ask({ title: "Options", options: list });
  if (v === "console") pickConsole();
  else if (v === "refresh") refresh();
  else if (v === "full") toggleFullscreen();
  else if (v === "logout") logOut();
}
async function search() {
  const text = await ask({ title: "Search", input: { placeholder: "Name of a game", value: V.q }, options: [{ label: "Search", value: "ok" }, { label: "Show everything", value: "clear" }, { label: "Cancel", value: null }] });
  if (text === null) return;
  V.q = text === "clear" ? "" : text;
  go("library");
}
async function switchTo(p) {
  const me = status.you && status.you.profile;
  if (me && p.id === me.id) return;
  if (await confirmAsk(`Switch to ${p.name}?`, `${me ? me.name : "You"} will be logged out on this device, and ${p.name} logs in.`, `Log in as ${p.name}`)) logOut();
}
function addProfile() {
  if (!status.admin) return toast("Only an admin can add a profile.", true);
  if (V.place === "settings" && page() === "people") open("people-form");
  else go("settings", ["people", "people-form"]);
  setTimeout(() => $("add-name").focus(), 50);
}

// ── Going places ─────────────────────────────────────────────────────────────

function go(place, pages) {
  V.place = place;
  V.pages = pages || [];
  V.game = null;
  draw(true);
  focusFirst();
}
const cameFrom = []; // the row each opened page was opened from, so Back lands on it again
function open(pageName, arg) {
  cameFrom[V.pages.length] = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.key : null;
  V.pages.push(pageName);
  if (arg !== undefined) V.arg = arg;
  draw(true);
  focusFirst();
}
function back() {
  if (V.pages.length) { const left = V.pages.pop(); if (left === "people-form") editing = null; draw(true); focusKey(cameFrom[V.pages.length] || left) || focusKey(left) || focusFirst(); return true; }
  if (V.game) { const id = V.game; V.game = null; draw(true); focusKey("g:" + id) || focusFirst(); return true; }
  if (V.place !== "home" && design() === "big") { go("home"); return true; }
  return false;
}
const focusKey = (key) => { const e = [...view.querySelectorAll("[data-key]")].find((x) => x.dataset.key === key); if (e) { focusEl(e); return true; } return false; };
function focusFirst() {
  if (design() !== "big") return;
  const e = view.querySelector("[data-first]") || firstFocus(view);
  if (e) focusEl(e);
}

// ── What the settings pages hold (the same for both designs) ─────────────────
// A row: { k, l (name), v (value), fn (choosing it), sw (an on/off switch), go (opens a page), danger, adj }.

const onOff = (v) => (v ? "On" : "Off");
function consoleRows(c) {
  const s = status;
  const cap = s.capture;
  const me = s.you && s.you.profile;
  const mayHome = !me || me.xboxHome;
  const live = s.stream.state === "live";
  const liveHere = live && s.stream.consoleId === c.id;
  const rows = [{ k: "status", l: "Status", v: `${liveHere ? "Streaming" : powerText(c.power)}${c.remotePlay ? "" : " · remote features are off"}`, go: true, fn: async () => {
    const options = [];
    if (c.id !== selected) options.push({ label: "Show this console on Home", value: "use" });
    if (c.power !== "On" && !liveHere) options.push({ label: `Wake ${c.name}`, value: "wake" });
    if (live) options.push({ label: "End the stream for everyone", value: "stop", danger: true });
    options.push({ label: "Look for consoles and games again", value: "refresh" }, { label: "Close", value: null });
    const v = await ask({ title: c.name, options });
    if (v === "use") { selected = c.id; draw(true); } else if (v === "wake") wakeConsole(c.id); else if (v === "stop") send({ t: "stop" }); else if (v === "refresh") refresh();
  } }];
  if (cap) {
    const sendCapture = (change) => {
      const next = { device: cap.device || null, audio: cap.audioChoice || null, sharp: !!cap.sharp, ...change };
      if (!next.device) next.audio = null;
      send({ t: "adminCapture", device: next.device, audio: next.audio, sharp: next.sharp });
    };
    const device = cap.devices.find((d) => d.path === cap.device);
    rows.push({ k: "pic", l: "Picture from", v: cap.device ? `Capture card: ${device ? device.name : cap.device}` : "Xbox remote play", go: true, fn: async () => {
      const v = await pick("Picture from", [["", "Xbox remote play"], ...cap.devices.map((d) => [d.path, `Capture card: ${d.name}`, d.reachable ? "" : "not reachable yet"])], cap.device || "", cap.devices.length ? "" : "No capture card found.");
      if (v !== undefined) sendCapture({ device: v || null, audio: v ? (cap.audioChoice || "auto") : null });
    } });
    const sound = !cap.device || !cap.audioChoice ? "Xbox remote play" : cap.audioChoice === "auto" ? "The capture card" : `Sound card: ${(cap.audio.find((a) => a.id === cap.audioChoice) || { name: cap.audioChoice }).name}`;
    rows.push({ k: "snd", l: "Sound from", v: sound, go: true, fn: async () => {
      if (!cap.device) return toast("Sound comes from Xbox remote play. Choose a capture card for the picture first.", true);
      const v = await pick("Sound from", [["", "Xbox remote play"], ["auto", "The capture card"], ...cap.audio.map((a) => [a.id, `Sound card: ${a.name}`])], cap.audioChoice || "");
      if (v !== undefined) sendCapture({ audio: v || null });
    } });
    rows.push({ k: "fps", l: "Capture frame rate", v: cap.sharp ? "30 fps, sharper (up to 4K)" : "60 fps, smoother", go: true, fn: () => (cap.device ? sendCapture({ sharp: !cap.sharp }) : toast("Only used with a capture card.", true)) });
  }
  rows.push({ k: "home", l: "Open Xbox Home", v: "Installing games, updates", btn: "Open Xbox Home", fn: () => {
    if (!mayHome) return toast("Your profile may not open Xbox Home.", true);
    if (live && !liveHere) return toast(`${s.stream.consoleName} is streaming now. End that stream first.`, true);
    selected = c.id;
    play();
  } });
  rows.push({ k: "guide", l: "Open the Xbox guide", v: "Achievements, friends, parties", fn: () => {
    if (!mayHome) return toast("Your profile may not press the Xbox button.", true);
    if (!liveHere) return toast("Start a game or open Xbox Home first. In a game, hold the Xbox button for a second.", true);
    sendGuide();
    wantWatch = true;
    onStatus(status);
  } });
  if (s.admin) {
    const may = s.admin.profiles.filter((p) => p.xboxHome);
    rows.push({ k: "who", l: "Who may open Xbox Home", v: may.length === s.admin.profiles.length ? "Everyone" : may.every((p) => p.admin) ? "Admins only" : `${may.length} profiles`, go: true, fn: () => go("settings", ["people"]) });
  }
  rows.push({ k: "xb", l: "Xbox button in a game", v: "Opens the ZeroPlay menu", fn: () => toast("The Xbox button opens ZeroPlay's menu. Hold it for a second to send it on to the Xbox.", true) });
  return rows;
}
function sendGuide() {
  const local = sent.keys().next().value ?? 0;
  const tap = (buttons) => send({ t: "pad", local, buttons, lx: 0, ly: 0, rx: 0, ry: 0, lt: 0, rt: 0 });
  tap(BTN.nexus);
  setTimeout(() => tap(0), 150);
}
function serverRows() {
  const s = status;
  const p = s.playit || { state: "off" };
  const what = s.thisDevice ? "this device" : "this server";
  return [
    { k: "lan", l: `Open ${what} on the home network`, v: s.thisDevice ? "Off" : "On", sw: !s.thisDevice, fn: () => (s.thisDevice ? notYet("Opening this device on the home network") : toast("This server is open on the home network. That is how it is reached.", true)) },
    { k: "out", l: `Open ${what} to outside with playit.gg`, v: p.state === "running" ? "On" : p.state === "claiming" ? "Linking…" : "Off", sw: p.state === "running", fn: () => { remoteOpen = !remoteOpen; draw(true); } },
  ];
}
const ADDONS = [
  ["Xbox Remote Play", "Play your own Xbox. Up to 4 players, game library, wake from sleep.", true],
  ["PlayStation Remote Play", "Play your own PS4 or PS5. Linked once with a PIN from the console.", false],
  ["GeForce NOW", "Cloud games from your own GeForce NOW account. Works without a server.", false],
];
async function addonChosen(name) {
  if (name !== "Xbox Remote Play") return notYet(`The ${name} addon`);
  const options = [{ label: "Set up consoles", value: "consoles" }];
  if (status.admin) options.push({ label: "Sign out of the Microsoft account", value: "signout", danger: true });
  options.push({ label: "Close", value: null });
  const v = await ask({ title: name, text: "Built in. It uses the Microsoft account ZeroPlay is signed in with.", options });
  if (v === "consoles") go("settings", ["consoles"]);
  else if (v === "signout" && await confirmAsk("Sign out of Microsoft?", "Nobody can play through this ZeroPlay until it is signed in again.", "Sign out", true)) send({ t: "logout" });
}
const BGS = [["dark", "Dark", "#17181c", "#fff"], ["light", "Light", "#f1f2f5", "#17181c"], ["black", "Black", "#000", "#fff"], ["midnight", "Midnight", "#1b2440", "#fff"]];
const ACCENTS = [["#3DF5A7", "Mint"], ["#E5FF00", "Lime"], ["#FFC53D", "Amber"], ["#FF7A59", "Coral"], ["#FF5C8A", "Pink"], ["#B58CFF", "Violet"], ["#5B8CFF", "Blue"], ["#39D5FF", "Cyan"]];
const accentName = () => (ACCENTS.find((a) => a[0].toLowerCase() === theme.accent.toLowerCase()) || [0, theme.accent.toUpperCase()])[1];
const DESIGNS = [["auto", "Switches by itself"], ["big", "Big screen"], ["desk", "Desktop"]];
function hslHex(h, s, l) {
  const a = s * Math.min(l, 1 - l);
  const f = (n) => { const k = (n + h / 30) % 12; return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, "0"); };
  return `#${f(0)}${f(8)}${f(4)}`;
}
async function ownColour() {
  const colors = [];
  for (const l of [0.78, 0.66, 0.55, 0.44]) for (let h = 0; h < 360; h += 30) colors.push(hslHex(h, 0.92, l));
  const v = await ask({ title: "Own accent colour", colors, options: [{ label: "Cancel", value: null }] });
  if (v) setTheme({ accent: v });
}
const stepSize = (step) => { const i = Math.max(0, Math.min(SIZES.length - 1, SIZES.findIndex((s) => s[0] === theme.size) + step)); setTheme({ size: SIZES[i][0] }); };
function lookRows(short) {
  const rows = [
    { k: "bg", l: "Background", v: BGS.find((b) => b[0] === theme.bg)[1], go: true, fn: async () => { const v = await pick("Background", BGS.map((b) => [b[0], b[1]]), theme.bg); if (v) setTheme({ bg: v, follow: false }); } },
    { k: "acc", l: "Accent colour", v: accentName(), go: true, fn: async () => { const v = await pick("Accent colour", ACCENTS, theme.accent); if (v) setTheme({ accent: v }); } },
  ];
  if (!short) rows.push({ k: "own", l: "Own accent colour", v: "Pick", go: true, fn: ownColour },
    { k: "follow", l: "Follow the device", v: onOff(theme.follow), sw: theme.follow, fn: () => setTheme({ follow: !theme.follow }) },
    { k: "art", l: design() === "big" ? "Game art behind Home" : "Game art behind pages", v: onOff(theme.art), sw: theme.art, fn: () => setTheme({ art: !theme.art }) });
  rows.push({ k: "size", l: "Size of everything", v: SIZES.find((s) => s[0] === theme.size)[1], go: true, adj: stepSize, fn: async () => { const v = await pick("Size of everything", SIZES, theme.size); if (v) setTheme({ size: v }); } });
  if (!short) rows.push({ k: "design", l: "Design", v: `${design() === "big" ? "Big screen" : "Desktop"}${theme.design === "auto" ? " · switches by itself" : ""}`, go: true, fn: async () => { const v = await pick("Design", DESIGNS, theme.design, "Big screen is for a controller or a TV remote. Desktop is for a mouse, keys and touch."); if (v) setTheme({ design: v }); } });
  return rows;
}
// Only in the app: it keeps itself up to date.
function updateRows() {
  const u = host.app && host.update;
  if (!u) return [];
  if (u.state === "ready") return [{ k: "upd", l: `Version ${u.version} is ready`, v: "Restart", btn: "Restart", fn: restartApp }];
  if (u.state === "downloading") return [{ k: "upd", l: "Updates", v: `Downloading ${u.version}…`, fn: () => {} }];
  if (u.state === "failed") return [{ k: "upd", l: "Updates", v: "Could not update this time", fn: () => toast(u.error || "The update could not be fetched.") }];
  return [{ k: "upd", l: "Updates", v: "Up to date · checked when the app starts", fn: () => {} }];
}
function aboutRows() {
  return [
    { k: "ver", l: "Version", v: status.version ? `ZeroPlay ${status.version}` : "ZeroPlay", fn: () => {} },
    ...updateRows(),
    { k: "src", l: "Source and licences", v: "github.com/MightyX3N/ZeroPlay", fn: () => window.open("https://github.com/MightyX3N/ZeroPlay", "_blank", "noopener") },
    { k: "nav", l: "Moving around with a controller", v: "js-spatial-navigation · MPL 2.0", fn: () => window.open("/vendor/spatial_navigation.LICENSE.txt", "_blank", "noopener") },
  ];
}
const ABOUT_TEXT = "Play your consoles from any device, with any controller or with mouse and keyboard. ZeroPlay is not made or endorsed by Microsoft. MIT licence. The Xbox connection is a port of work by UnknownSKL (Greenlight, xbox-xcloud-player). Font: Outfit, SIL Open Font License.";
const SECTIONS = () => [
  ["people", "Profiles and access", status.admin ? `${status.admin.profiles.length} profile${status.admin.profiles.length === 1 ? "" : "s"}` : "", true],
  ["turns", "Play time and turns", status.admin ? onOff(status.admin.settings.timedPlay) : "", true],
  ["consoles", "Consoles", `${(status.consoles || []).length} console${(status.consoles || []).length === 1 ? "" : "s"}`],
  ["addons", "Addons", "1 installed"],
  ["servers", "Servers", status.thisDevice ? "This device" : "This server"],
  ["look", "Look and themes", `${BGS.find((b) => b[0] === theme.bg)[1]} · ${accentName()}`],
  ["about", "About ZeroPlay", status.version || ""],
].filter((x) => !x[3] || status.admin);
const SECTION_TEXT = {
  people: "Who can use this ZeroPlay, and what each may do.", turns: "Players who opt in take turns in control.",
  consoles: "Picture and sound source, capture card and Xbox Home for each console.", addons: "Each console or service is an addon. Its games show in the Library.",
  servers: "The app connects to its own built-in server by itself. Add your Docker server or a friend's and switch between them.", look: "Saved on this device.", about: ABOUT_TEXT,
};
function peopleRows() {
  const a = status.admin;
  const rows = [];
  for (const r of a.requests) rows.push({ k: "rq" + r.id, l: `${r.name} asks for access`, v: "Waiting", go: true, fn: async () => { const v = await ask({ title: `${r.name} asks for access`, options: [{ label: "Approve", value: 1 }, { label: "Decline", value: 2, danger: true }, { label: "Later", value: null }] }); if (v) send({ t: "adminAnswer", id: r.id, approve: v === 1 }); } });
  for (const r of a.timeRequests || []) rows.push({ k: "tq" + r.id, l: `${r.name} asks for ${r.minutes} more minutes`, v: "Waiting", go: true, fn: async () => { const v = await ask({ title: `${r.name} asks for more time`, options: [{ label: "Give time", value: 1 }, { label: "No", value: 2 }, { label: "Later", value: null }] }); if (v) send({ t: "adminAnswerTime", id: r.id, approve: v === 1 }); } });
  for (const p of a.profiles) rows.push({ k: "p" + p.id, l: p.name, v: p.admin ? "Admin" : (p.xboxHome ? "May open Xbox Home" : "Player"), go: true, person: p, fn: () => { editing = p.id; lastAdmin = ""; renderProfiles(status); open("people-form"); } });
  rows.push({ k: "add", l: "Add a profile", v: "", go: true, fn: addProfile });
  rows.push({ k: "allow", l: "Allow access requests", v: onOff(a.settings.allowRequests), sw: a.settings.allowRequests, fn: () => send({ t: "adminAllowRequests", allow: !a.settings.allowRequests }) });
  return rows;
}

// ── Controls: what they hold ─────────────────────────────────────────────────

let controlsOpen = false; // over a game
let capture = null; // { target, padId, baseline: Set, until }
const sticks = { swap: false, deadL: 8, deadR: 8, invertRY: false, deadT: 0, rumble: true, ...loadJson("zp-sticks", {}) };
const saveSticks = () => { localStorage.setItem("zp-sticks", JSON.stringify(sticks)); renderControls(); };
const padName = (id) => {
  if (id === "kbm") return "Keyboard and mouse";
  if (id === "touch") return "Touch";
  if (/dualsense/i.test(id)) return "DualSense";
  if (/dualshock|wireless controller/i.test(id)) return "PlayStation controller";
  if (/xbox|xinput/i.test(id)) return "Xbox controller";
  return id.replace(/\s*\(.*$/, "").trim().slice(0, 28) || "Controller";
};
const controlTabs = () => [...new Set(readPads().map((p) => p.id)), "kbm", "touch"];
function controlTab() { const tabs = controlTabs(); if (!tabs.includes(V.ctl)) V.ctl = tabs[0]; return V.ctl; }
const isPad = (id) => id !== "kbm" && id !== "touch";
function toggleSeparate() {
  separatePlayers = !separatePlayers;
  localStorage.setItem("zp-separate", separatePlayers ? "on" : "off");
  unplugAll();
  mergedWasActive = false;
  renderControls();
}
const stepPct = (name, step) => { sticks[name] = Math.max(0, Math.min(40, sticks[name] + step * 2)); if (name === "deadL") sticks.deadR = sticks.deadL; saveSticks(); };
const pickPct = async (name, title) => { const v = await pick(title, [0, 4, 8, 12, 16, 20, 30].map((n) => [n, `${n}%`]), sticks[name]); if (v !== undefined) { sticks[name] = v; if (name === "deadL") sticks.deadR = v; saveSticks(); } };
function stickRows(full) {
  const t = (name) => () => { sticks[name] = !sticks[name]; saveSticks(); };
  const rows = [{ k: "swap", l: "Swap the sticks", v: onOff(sticks.swap), sw: sticks.swap, fn: t("swap") },
    { k: "dead", l: "Stick dead zone", v: `${sticks.deadL}%`, go: true, adj: (s) => stepPct("deadL", s), fn: () => pickPct("deadL", "Stick dead zone") },
    { k: "inv", l: "Invert right stick up/down", v: onOff(sticks.invertRY), sw: sticks.invertRY, fn: t("invertRY") }];
  if (full) rows.push({ k: "trig", l: "Trigger dead zone", v: `${sticks.deadT}%`, go: true, adj: (s) => stepPct("deadT", s), fn: () => pickPct("deadT", "Trigger dead zone") });
  rows.push({ k: "rumble", l: "Rumble", v: onOff(sticks.rumble), sw: sticks.rumble, fn: t("rumble") });
  return rows;
}
function gyroRows() {
  const set = (change) => () => { Object.assign(gyro, change); saveGyro(); renderControls(); };
  const rows = [{ k: "gyro", l: "Gyro aiming", v: onOff(gyro.on), sw: gyro.on, fn: () => setGyro(!gyro.on) }];
  rows.push({ k: "gstick", l: "Moves", v: gyro.stick === "left" ? "Left stick" : "Right stick", go: true, fn: set({ stick: gyro.stick === "left" ? "right" : "left" }) },
    { k: "ghold", l: "Only while holding", v: gyro.hold ? "LT" : "Always on", go: true, fn: set({ hold: !gyro.hold }) },
    { k: "gsens", l: "Sensitivity", v: String(gyro.sens), go: true, adj: (s) => changeGyroSens(s), fn: async () => { const v = await pick("Gyro sensitivity", GYRO_SENS.map((n) => [n, String(n)]), gyro.sens); if (v !== undefined) { gyro.sens = v; saveGyro(); renderControls(); } } },
    { k: "ginx", l: "Invert left/right", v: onOff(gyro.invX), sw: gyro.invX, fn: set({ invX: !gyro.invX }) },
    { k: "giny", l: "Invert up/down", v: onOff(gyro.invY), sw: gyro.invY, fn: set({ invY: !gyro.invY }) });
  return rows;
}
function mouseRows() {
  const stepSens = (step) => { mouseSens = SENSITIVITIES[Math.max(0, Math.min(SENSITIVITIES.length - 1, SENSITIVITIES.indexOf(mouseSens) + step))]; localStorage.setItem("zp-mouse-sens", String(mouseSens)); renderControls(); };
  return [{ k: "msens", l: "Mouse sensitivity", v: String(mouseSens), go: true, adj: stepSens, fn: async () => { const v = await pick("Mouse sensitivity", SENSITIVITIES.map((n) => [n, String(n)]), mouseSens); if (v !== undefined) { mouseSens = v; localStorage.setItem("zp-mouse-sens", String(v)); renderControls(); } } }];
}
const KEY_ROWS = [["Left stick", "W A S D"], ["Right stick", "The mouse, or I J K L"], ["A", "Space"], ["B", "B or Backspace"], ["X", "X"], ["Y", "Y"],
  ["LB / RB", "Q / E, or the wheel"], ["LT / RT", "Z / C, or right / left click"], ["View / Menu", "Tab / Enter"], ["Stick presses", "F / G, or middle click"], ["D-pad", "Arrow keys"]];
function bindRows() {
  const id = controlTab();
  if (id === "kbm") return KEY_ROWS.map(([l, v]) => ({ k: "key" + l, l, v, kbd: true, fn: () => notYet("Changing keys") }));
  if (id === "touch") return [{ k: "touch", l: "Touch controls", v: "Not available yet", fn: () => notYet("Playing with touch controls") }];
  const pad = readPads().find((p) => p.id === id);
  const count = pad ? (pad.buttons || []).length : 0;
  return TARGETS.map((t) => {
    const found = [];
    for (let i = 0; i < Math.max(count, TARGETS.length); i++) if (targetOf(id, i) === t) found.push(physicalName(i));
    const waiting = capture && capture.target === t;
    return { k: "b" + t, l: TARGET_NAMES[t], v: waiting ? "Press a button…" : (found.join(", ") || "Not set"), kbd: true, waiting, fn: () => startCapture(t) };
  });
}
function rawPressed(pad) {
  const down = new Set();
  (pad.buttons || []).forEach((b, i) => { if (buttonDown(b)) down.add(i); });
  return down;
}
function startCapture(target) {
  const pad = readPads().find((p) => p.id === controlTab());
  if (!pad) return;
  capture = { target, padId: pad.id, baseline: rawPressed(pad), until: performance.now() + 6000 };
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
      prevButtons.set(pad.index, 0xffff); // not also a click on what is under the cursor
      renderControls();
      return;
    }
  }
}
function resetControls() {
  const id = controlTab();
  if (isPad(id)) { resetButtons(id); toast("Buttons are back to default.", true); } else toast("Nothing to reset here.", true);
  renderControls();
}
async function pickController() {
  const v = await pick("Controller", controlTabs().map((id) => [id, padName(id)]), controlTab(), "Which one these settings are for.");
  if (v !== undefined) { V.ctl = v; renderControls(); }
}
function openControls() {
  if (!$("stream").classList.contains("hidden")) {
    if (menuOpen) closeMenu();
    if (document.pointerLockElement) document.exitPointerLock();
    releaseAll();
    controlsOpen = true;
    V.ctlPages = [];
    show($("controls-over"), true);
    renderControls();
    const first = firstFocus($("controls-over"));
    if (first && design() === "big") focusEl(first);
  } else go("controls");
}
function closeControls() {
  controlsOpen = false;
  capture = null;
  show($("controls-over"), false);
}
let OH = []; // what the buttons of the Controls over a game do
function renderControls() {
  if (controlsOpen) {
    const keep = [H, HK];
    H = [];
    const html = design() === "big" ? bigControls(true) : deskControls(true);
    OH = H;
    [H, HK] = keep;
    drawInto($("controls-over"), html);
  } else if (V.place === "controls") draw();
}
const handlersOf = (e) => (e.closest("#controls-over") ? OH : H);
setInterval(() => { if ((controlsOpen || V.place === "controls") && !capture && status) renderControls(); }, 1000);
window.addEventListener("keydown", (event) => {
  if (event.code !== "Escape" || !$("dialog").classList.contains("hidden")) return;
  if (capture) { event.preventDefault(); event.stopImmediatePropagation(); capture = null; renderControls(); } else if (controlsOpen) { event.preventDefault(); event.stopImmediatePropagation(); closeControls(); }
}, true);

// ── Big screen ───────────────────────────────────────────────────────────────

const glyph = (k) => `<b class="glyph${k.length > 1 ? " wide" : ""}">${k}</b>`;
function hint(k, label, fn) {
  if (fn && k !== "A" && k !== "B") HK[k] = fn;
  const act = k === "A" ? () => activate(lastFocus) : k === "B" ? goBack : fn;
  return `<button class="hint" tabindex="-1" ${act ? on(act) : ""}>${glyph(k)}${esc(label)}</button>`;
}
function bRow(r, first) {
  const cls = "row" + (r.danger ? " danger" : "") + (r.waiting ? " waiting" : "");
  const h = on(r.fn) + (r.adj ? ` data-adj="${H.push(r.adj) - 1}"` : "");
  return `<button class="${cls}" data-key="${esc(r.k)}" ${first ? "data-first" : ""} ${r.d ? `data-d="${esc(r.d)}"` : ""} ${h}><span>${esc(r.l)}</span><span class="v">${esc(r.v || "")}${r.go ? " ›" : ""}</span></button>`;
}
const bRows = (rows) => rows.map((r, i) => bRow(r, i === 0)).join("");
function bShell(inner, hints, bg) {
  const c = consoleNow();
  const tabs = PLACES.map((p) => `<button class="b-tab${p === V.place ? " on" : ""}" tabindex="-1" ${on(() => go(p))}>${PLACE_NAMES[p]}</button>`).join("");
  return `${bg || ""}<div class="b-shell">
<div class="b-top"><div class="b-tabsrow">${glyph("LB")}<div class="b-tabs">${tabs}</div>${glyph("RB")}</div>
<div class="b-status"><span><i class="dot ${dotOf(c)}"></i>${esc(c ? c.name : "No console")}</span><b id="clock">${clockText()}</b><span class="avatar me">${esc(initial(myName()))}</span></div></div>
${inner}
<div class="hints">${hints}</div></div>`;
}
function bPage(crumb, title, desc, list, hints, extra) {
  return bShell(`<div class="b-page"><div class="b-info"><div class="crumb">${esc(crumb)}</div><h1>${esc(title)}</h1><p>${esc(desc)}</p><p class="b-desc"></p>${extra || ""}</div><div class="b-list" data-scroll="list">${list}</div></div>`, hints);
}
function bigHome() {
  const all = entries();
  const recent = all.slice(0, 7);
  if (!all.length) return bShell(emptyGames(), hint("≡", "Options", options));
  const focused = recent.find((e) => e.g.id === V.focus) || recent[0];
  const cards = recent.map((e, i) => `<button class="b-card" data-key="g:${esc(e.g.id)}" ${i === 0 ? "data-first" : ""} data-game="${esc(e.g.id)}" ${on(() => launchGame(e.g, e.console))}>${coverImg(e.g)}<span class="n">${esc(e.g.name)}</span></button>`).join("");
  const more = `<button class="b-card more" data-key="all" ${on(() => go("library"))}><span class="box"><b>All games</b><small>${all.length}</small></span><span class="n">&nbsp;</span></button>`;
  const hero = theme.art ? `<img id="b-hero" class="b-hero" src="${esc(heroOf(focused.g))}" alt=""><div class="b-fade"></div>` : "";
  return bShell(`<div class="b-home"><div class="b-now" id="b-now">${homeInfo(focused)}</div><div class="b-strip" data-scroll="strip">${cards}${more}</div></div>`,
    hint("A", focused.running ? "Continue" : "Play") + hint("X", "Close game", closeGame) + hint("Y", "Change player", () => go("players")) + hint("≡", "Options", options), hero);
}
function homeInfo(e) {
  return `${e.running ? '<span class="tag">Running now</span>' : ""}<h1>${esc(e.g.name)}</h1><p>${esc(e.running ? playingText() : (ago(e.at) ? "Played " + ago(e.at).toLowerCase() : "Installed"))} · Xbox</p>`;
}
function emptyGames() {
  const c = consoleNow();
  const note = c ? ((status.gamesNote || {})[c.id] || "") : "";
  const text = c ? (note || (c.power === "On" ? "Its list of games is on the way." : "The console has to be on or asleep (not fully shut down) for its games to show."))
    : (status.consoleError || "Turn on remote features on your Xbox (Settings › Devices & connections › Remote features).");
  return `<div class="empty"><h1>${esc(c ? `No games from ${c.name} yet` : "No console found")}</h1><p>${esc(text)}</p><div class="empty-rows">${c && c.power !== "On" ? bRow({ k: "wake", l: `Wake ${c.name}`, fn: () => wakeConsole() }, true) : ""}${bRow({ k: "look", l: "Look for consoles and games again", fn: refresh }, !c || c.power === "On")}</div></div>`;
}
function libraryList() {
  let list = entries();
  const q = V.q.trim().toLowerCase();
  if (q) list = list.filter((e) => e.g.name.toLowerCase().includes(q));
  if (V.libShow >= 2) list = [];
  if (V.libSort === 1) list = [...list].sort((a, b) => a.g.name.localeCompare(b.g.name));
  return list;
}
const SHOWS = ["everything", "installed", "not installed", "locked"];
const SORTS = ["last played", "name"];
const libEmpty = () => (V.libShow === 2 ? "Not available yet: games you own that are not installed will show here." : V.libShow === 3 ? "Not available yet: locked games will show here." : V.q.trim() ? `No game matches "${V.q.trim()}".` : "The console has to be on or asleep for its games to show.");
function tile(e, first) {
  return `<button class="tile" data-key="g:${esc(e.g.id)}" ${first ? "data-first" : ""} ${on(() => (design() === "big" ? launchGame(e.g, e.console) : openGame(e.g.id)))}>${coverImg(e.g)}<span class="n">${esc(e.g.name)}</span><span class="s">${esc(subOf(e))}</span></button>`;
}
function bigLibrary() {
  const list = libraryList();
  const total = entries().length;
  return bShell(`<div class="b-head"><h1>Library</h1><span>Xbox · ${total} game${total === 1 ? "" : "s"} · sorted by ${SORTS[V.libSort]}${V.q.trim() ? ` · "${esc(V.q.trim())}"` : ""}</span></div>
<div class="b-grid" data-scroll="grid">${list.map((e, i) => tile(e, i === 0)).join("") || `<p class="muted">${esc(libEmpty())}</p>`}</div>`,
    hint("A", "Play") + hint("X", "Console: Xbox", pickConsole) + hint("Y", "Sort", () => { V.libSort = (V.libSort + 1) % SORTS.length; draw(true); }) + hint("≡", "Search", search) + hint("B", "Back"));
}
function whoList(size) {
  const me = status.you && status.you.profile;
  const people = [...(status.people || [])].sort((a, b) => (me && a.id === me.id ? -1 : me && b.id === me.id ? 1 : 0));
  const slotOf = (name) => (status.players.find((p) => p.name === name) || {}).slot;
  return people.map((p, i) => {
    const mine = !!me && p.id === me.id;
    const slot = slotOf(p.name);
    const sub = [p.admin ? "Admin" : "", slot ? `player ${slot}` : (mine ? "" : "Not playing")].filter(Boolean).join(" · ") || "You";
    return { p, mine, sub, i };
  });
}
function bigPlayers() {
  const items = whoList().map((w) => `<button class="who${w.mine ? " me" : ""}" data-key="w${esc(w.p.id)}" ${w.i === 0 ? "data-first" : ""} ${on(() => (w.mine ? go("home") : switchTo(w.p)))}><span class="face" style="--hue: ${hueOf(w.p.name)}">${esc(initial(w.p.name))}</span><span class="n">${esc(w.p.name)}</span><span class="s">${esc(w.sub)}</span></button>`).join("");
  const guest = `<button class="who add" data-key="guest" ${on(() => notYet("Playing as a guest"))}><span class="face">+</span><span class="n">Guest</span><span class="s">Asks an admin first</span></button>`;
  return bShell(`<div class="b-whohead"><h1>Who is playing?</h1><p>Each player gets a controller slot on the Xbox.</p></div><div class="b-who">${items}${guest}</div>`,
    hint("A", "Choose") + hint("Y", "Add a profile", addProfile) + hint("B", "Back"));
}
function bigControls(over) {
  const id = controlTab();
  const pages = over ? V.ctlPages : V.pages;
  const sub = pages[pages.length - 1];
  const hints = hint("A", "Change") + hint("X", "Reset to default", resetControls) + hint("B", "Back");
  let crumb = "";
  let title = "Controls";
  let desc = "One list. A on a row opens its choices.";
  let rows;
  if (sub === "buttons") { crumb = "Controls"; title = "Buttons"; desc = capture ? `Press the button for ${TARGET_NAMES[capture.target]}… (Esc cancels)` : `${padName(id)}. A on a row, then press the button to use.`; rows = bindRows(); }
  else if (sub === "gyro") { crumb = "Controls"; title = "Gyro aiming"; desc = gyroNote || "Aim by moving the controller."; rows = gyroRows(); }
  else {
    rows = [{ k: "ctl", l: "Controller", v: padName(id), d: "Controller: pick which one these settings are for. Each controller, the keyboard and mouse, and touch keep their own.", go: true, fn: pickController },
      { k: "buttons", l: "Buttons", v: isPad(id) ? (binds[id] ? "Changed" : "Default") : "", go: true, fn: () => { pages.push("buttons"); renderControls(); focusFirstIn(over); } },
      ...stickRows(false),
      { k: "gyro", l: "Gyro aiming", v: onOff(gyro.on), go: true, fn: () => { pages.push("gyro"); renderControls(); focusFirstIn(over); } }];
    if (id === "kbm") rows.push(...mouseRows());
    rows.push({ k: "sep", l: "Each controller here is its own player", v: onOff(separatePlayers), fn: toggleSeparate });
  }
  const body = `<div class="b-page"><div class="b-info"><div class="crumb">${esc(crumb)}</div><h1>${esc(title)}</h1><p>${esc(desc)}</p></div><div class="b-list" data-scroll="list">${bRows(rows)}</div></div>`;
  return over ? `<div class="b-shell over-shell">${body}<div class="hints">${hints}</div></div>` : bShell(body, hints);
}
const focusFirstIn = (over) => { const root = over ? $("controls-over") : view; const e = root.querySelector("[data-first]"); if (e) focusEl(e); };
function bigSettings() {
  const p = page();
  const hints = hint("A", "Open") + hint("B", "Back");
  if (!p) {
    return bPage("", "Settings", `Signed in as ${myName()}${status.admin ? " · Admin" : ""}`, bRows(SECTIONS().map(([k, l, v]) => ({ k, l, v, d: `${l}: ${SECTION_TEXT[k].charAt(0).toLowerCase()}${SECTION_TEXT[k].slice(1)}`, go: true, fn: () => open(k) }))), hints);
  }
  if (p === "people-form") return bPage("Settings › Profiles and access", "Profiles", "Edit a profile, or add one at the bottom.", '<div data-slot="box-people"></div>', hints);
  if (p === "people") return bPage("Settings", "Profiles and access", SECTION_TEXT.people, bRows(peopleRows()), hints);
  if (p === "turns") return bPage("Settings", "Play time and turns", SECTION_TEXT.turns, '<div data-slot="box-turns"></div>', hints);
  if (p === "consoles") {
    const rows = (status.consoles || []).map((c) => ({ k: "c" + c.id, l: c.name, v: `${c.type || "Xbox"} · ${powerText(c.power)}`, go: true, fn: () => open("console", c.id) }));
    rows.push({ k: "addc", l: "Add a console", v: "", go: true, fn: addConsole });
    return bPage("Settings", "Consoles", status.consoleError || SECTION_TEXT.consoles, bRows(rows), hints);
  }
  if (p === "console") {
    const c = consoleById(V.arg);
    if (!c) { V.pages.pop(); return bigSettings(); }
    return bPage("Settings › Consoles", c.name, `${c.type || "Xbox"} · ${powerText(c.power)} · ${c.remotePlay ? "remote play ready" : "remote features are off"}.`, bRows(consoleRows(c)) + capNotes(), hint("A", "Change") + hint("B", "Back"));
  }
  if (p === "addons") return bPage("Settings", "Addons", SECTION_TEXT.addons, bRows([...ADDONS.map(([n, , inst]) => ({ k: n, l: n, v: inst ? "Installed" : "Not installed", go: true, fn: () => addonChosen(n) })), { k: "link", l: "Add an addon from a link", v: "", go: true, fn: () => notYet("Adding an addon from a link") }]),
    hint("A", "Open") + hint("X", "Remove", () => toast("Xbox Remote Play is built in for now and cannot be removed yet.", true)) + hint("B", "Back"));
  if (p === "servers") {
    const rows = [{ k: "this", l: status.thisDevice ? "This device" : "This server", v: "Connected", go: true, fn: () => toast("This is the server in use.", true) }, ...serverRows(), { k: "adds", l: "Add a server", v: "Found on this network, or by address", go: true, fn: () => notYet("Adding other servers") }];
    return bPage("Settings", "Servers", SECTION_TEXT.servers, bRows(rows) + (remoteOpen ? '<div data-slot="remote"></div>' : ""), hints);
  }
  if (p === "look") {
    const e = entries();
    const prev = `<div class="b-preview"><div class="eyebrow">Preview</div><div class="pc">${e.slice(0, 2).map((x, i) => coverImg(x.g, "cover" + (i ? "" : " ring"))).join("")}</div><div class="pb">Resume</div></div>`;
    return bPage("Settings", "Look and themes", SECTION_TEXT.look, bRows(lookRows()), hint("A", "Change") + hint("B", "Back"), prev);
  }
  return bPage("Settings", "About ZeroPlay", ABOUT_TEXT, bRows(aboutRows()), hints);
}
function capNotes() {
  const cap = status.capture;
  if (!cap) return "";
  const notes = [];
  if (cap.note) notes.push(cap.note);
  if (cap.active && cap.input) notes.push(`The card sends ${cap.input}. Right now: ${cap.fps ?? 0} frames a second.`);
  notes.push("The picture and sound source is shared by every console for now.");
  const help = !status.thisDevice && (cap.devices.length === 0 || cap.devices.some((d) => !d.reachable));
  return `<p class="note">${esc(notes.join(" "))}</p>${help ? '<div data-slot="cap-help"></div>' : ""}`;
}
async function addConsole() {
  const v = await ask({ title: "Add a console", text: "Xbox consoles on the signed-in Microsoft account show up by themselves once remote features are on (Settings › Devices & connections › Remote features). Other consoles come with their addon.",
    options: [{ label: "Look for consoles now", value: "refresh" }, { label: "Addons", value: "addons" }, { label: "Close", value: null }] });
  if (v === "refresh") refresh(); else if (v === "addons") go("settings", ["addons"]);
}

// Setup, the first time on a device: what to play, the look, who can connect.
function wizardSteps() {
  const s = status;
  const connect = s.thisDevice
    ? [["device", "Only this device", "Nothing is opened. The safest choice."], ["lan", "The home network", "Other devices at home can connect to this one."], ["out", "Outside the home with playit.gg", "Reach it from anywhere. Needs a free playit.gg account."]]
    : [["lan", "The home network", "Devices at home connect to this server."], ["out", "Outside the home with playit.gg", "Reach it from anywhere. Needs a free playit.gg account."]];
  if (!V.connect) V.connect = connect[0][0];
  return [
    { title: "What do you want to play?", desc: "Each console or service is an addon. You can add or remove them later in Settings.", next: "Next: the look",
      checks: ADDONS.map(([n, d, inst]) => ({ k: n, l: n, d: d.split(". ")[0] + ".", on: inst, fn: () => (inst ? toast("Xbox Remote Play is built in.", true) : notYet(`The ${n} addon`)) })) },
    { title: "Pick a look", desc: "You can change it any time in Settings.", next: "Next: who can connect", rows: lookRows(true) },
    { title: "Who can connect?", desc: s.thisDevice ? "This device always works by itself. Open it and other devices can use it as their server." : "This server is reached from other devices.", next: "Finish", radio: true,
      checks: connect.map(([k, l, d]) => ({ k, l, d, on: V.connect === k, fn: () => { if (k === "lan" && s.thisDevice) return notYet("Opening this device on the home network"); V.connect = k; draw(true); } })) },
  ];
}
function wizardNext() {
  if (V.wizard < 3) { V.wizard++; draw(true); focusFirst(); return; }
  try { localStorage.setItem("zp-welcome", "done"); } catch {}
  V.wizard = 0;
  if (V.connect === "out") { remoteOpen = true; go("settings", ["servers"]); } else go("home");
}
function wizardBack() { if (V.wizard > 1) { V.wizard--; draw(true); focusFirst(); return true; } return false; }
function bigWizard() {
  const st = wizardSteps()[V.wizard - 1];
  const dots = [1, 2, 3].map((i) => `<i class="${i === V.wizard ? "on" : ""}"></i>`).join("");
  const items = st.rows ? bRows(st.rows)
    : st.checks.map((c, i) => `<button class="row check${c.on ? " checked" : ""}" data-key="${esc(c.k)}" ${i === 0 ? "data-first" : ""} ${on(c.fn)}><i class="box"></i><span class="t"><b>${esc(c.l)}</b><small>${esc(c.d)}</small></span><span class="v">${c.on ? "Yes" : "No"}</span></button>`).join("");
  return `<div class="b-shell"><div class="b-page wizard"><div class="b-info"><div class="logo">ZeroPlay</div><div class="dots">${dots}</div><div class="crumb">Step ${V.wizard} of 3</div><h1>${esc(st.title)}</h1><p>${esc(st.desc)}</p></div>
<div class="b-list" data-scroll="list">${items}<div class="gap"></div>${bRow({ k: "next", l: st.next, v: "", go: true, fn: wizardNext })}</div></div><div class="hints">${hint("A", "Choose")}${hint("B", "Back")}</div></div>`;
}
function big() {
  if (V.wizard) return bigWizard();
  if (V.place === "library") return bigLibrary();
  if (V.place === "players") return bigPlayers();
  if (V.place === "controls") return bigControls(false);
  if (V.place === "settings") return bigSettings();
  return bigHome();
}

// ── Desktop ──────────────────────────────────────────────────────────────────

const ICON_DOWN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
const ICON_SEARCH = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>';
const dBtn = (label, fn, cls) => `<button class="btn ${cls || ""}" ${on(fn)}>${esc(label)}</button>`;
const dDrop = (label, fn, key) => `<button class="drop" ${key ? `data-key="${esc(key)}"` : ""} ${on(fn)}><span>${esc(label)}</span>${ICON_DOWN}</button>`;
const dSwitch = (isOn, fn, label) => `<button class="switch${isOn ? " on" : ""}" role="switch" aria-checked="${isOn}" aria-label="${esc(label)}" ${on(fn)}><i></i></button>`;
const dPanel = (title, body, extra) => `<section class="panel"><div class="panel-h"><span>${esc(title)}</span>${extra || ""}</div>${body}</section>`;
function dRow(r) {
  const control = r.sw !== undefined ? dSwitch(r.sw, r.fn, r.l) : r.kbd ? `<button class="kbd${r.waiting ? " waiting" : ""}" ${on(r.fn)}>${esc(r.v)}</button>` : r.go ? dDrop(r.v || "Open", r.fn) : r.btn ? dBtn(r.btn, r.fn) : `<button class="plain" ${on(r.fn)}>${esc(r.v || "")}</button>`;
  return `<div class="prow" data-key="${esc(r.k)}"><span>${esc(r.l)}</span>${control}</div>`;
}
const dRows = (rows) => rows.map(dRow).join("");
function dTop() {
  const c = consoleNow();
  const tabs = PLACES.slice(1).map((p) => `<button class="d-tab${(p === V.place || (p === "library" && V.place === "home")) ? " on" : ""}" ${on(() => go(p))}>${PLACE_NAMES[p]}</button>`).join("");
  const profile = async () => {
    const list = [{ label: "Switch player", value: "players" }];
    if (document.fullscreenEnabled) list.push({ label: document.fullscreenElement ? "Leave full screen" : "Full screen", value: "full" });
    list.push({ label: "Log out", value: "logout" }, { label: "Close", value: null });
    const v = await ask({ title: myName() || "Profile", options: list });
    if (v === "players") go("players"); else if (v === "full") toggleFullscreen(); else if (v === "logout") logOut();
  };
  return `<header class="d-top"><span class="logo">ZeroPlay</span><nav class="d-tabs">${tabs}</nav>
<div class="d-right"><button class="chip" ${on(pickConsole)}><i class="dot ${dotOf(c)}"></i><span>${esc(c ? `${c.name} · ${powerText(c.power)}` : "No console")}</span>${ICON_DOWN}</button>
<button class="chip who" ${on(profile)}><span class="avatar me">${esc(initial(myName()))}</span><span>${esc(myName())}</span>${ICON_DOWN}</button></div></header>`;
}
function dGameList() {
  const all = entries();
  const q = V.q.trim().toLowerCase();
  const list = q ? all.filter((e) => e.g.name.toLowerCase().includes(q)) : all;
  const item = (e) => `<button class="d-game${V.game === e.g.id ? " on" : ""}" data-key="l:${esc(e.g.id)}" ${on(() => openGame(e.g.id))}>${coverImg(e.g, "ico")}<span>${esc(e.g.name)}</span>${e.running ? '<i class="dot on"></i>' : ""}</button>`;
  const running = list.filter((e) => e.running);
  const rest = list.filter((e) => !e.running);
  return `<aside class="d-side"><button class="d-game home${V.game ? "" : " on"}" ${on(() => { V.game = null; draw(true); })}><span>Home</span></button>
<label class="d-search">${ICON_SEARCH}<input id="d-q" data-key="q" placeholder="Search" aria-label="Search games" value="${esc(V.q)}" autocomplete="off"></label>
${dDrop("All consoles", pickConsole)}
<div class="d-games" data-scroll="games">${running.length ? `<div class="d-group">Running</div>${running.map(item).join("")}` : ""}
<div class="d-group">Installed · ${rest.length}</div>${rest.map(item).join("")}
<div class="d-group">Not installed</div><div class="d-none">Not available yet</div></div></aside>`;
}
function openGame(id) { V.place = "library"; V.pages = []; V.game = id; draw(true); }
function deskLibrary() {
  const all = entries();
  if (!all.length) return `<div class="d-body">${dGameList()}<div class="d-main pad">${emptyGames().replace(/class="row/g, 'class="btn')}</div></div>`;
  const e = V.game && all.find((x) => x.g.id === V.game);
  if (e) return `<div class="d-body">${dGameList()}${deskGame(e)}</div>`;
  const first = all[0];
  const recent = all.slice(1, 5).map((x) => tile(x)).join("");
  const list = libraryList();
  const wide = `<button class="d-wide" data-key="g:${esc(first.g.id)}" ${on(() => openGame(first.g.id))}><img src="${esc(heroOf(first.g))}" alt=""><span class="shade"></span><span class="t"><b>${esc(first.g.name)}</b><small>${esc(first.running ? `Running now · ${status.players.length} playing` : subOf(first))}</small></span><span class="go" ${on((el, ev) => { ev.stopPropagation(); launchGame(first.g, first.console); })}>${first.running ? "Continue" : "Play"}</span></button>`;
  return `<div class="d-body">${dGameList()}<div class="d-main pad" data-scroll="main">
<div class="d-label">Recent games</div><div class="d-recent">${wide}${recent}</div>
<div class="d-labelrow"><span class="d-label">All games · ${all.length}</span><span class="tools">${dDrop(`Show: ${SHOWS[V.libShow]}`, () => { V.libShow = (V.libShow + 1) % SHOWS.length; draw(true); }, "show")}${dDrop(`Sort: ${SORTS[V.libSort]}`, () => { V.libSort = (V.libSort + 1) % SORTS.length; draw(true); }, "sort")}</span></div>
<div class="d-grid">${list.map((x) => tile(x)).join("") || `<p class="muted">${esc(libEmpty())}</p>`}</div></div></div>`;
}
function deskGame(e) {
  const c = consoleById(e.console);
  const fact = (a, b) => `<div class="fact"><small>${esc(a)}</small><span>${esc(b)}</span></div>`;
  const consoles = status.consoles || [];
  const onConsole = consoles.length > 1 ? dDrop(`On: ${c ? c.name : "?"}`, pickConsole) : `<span class="chip still"><span>On: ${esc(c ? c.name : "?")}</span></span>`;
  return `<div class="d-main" data-scroll="main"><div class="d-hero">${theme.art && heroOf(e.g) ? `<img src="${esc(heroOf(e.g))}" alt="">` : ""}<span class="shade"></span><h1>${esc(e.g.name)}</h1></div>
<div class="d-bar"><button class="playbtn" data-key="play" ${on(() => launchGame(e.g, e.console))}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4l13 8-13 8z"/></svg>${e.running ? "Continue" : "Play"}</button>
${fact("Status", e.running ? `Running · ${status.players.length} playing` : "Installed")}${fact("Last played", e.running ? "Today" : (ago(e.at) || "Not through ZeroPlay yet"))}${fact("Play time here", "Not counted yet")}
<span class="tools">${onConsole}${dBtn("Controls", () => go("controls"))}${e.running ? dBtn("Close game", closeGame) : ""}</span></div>
<div class="d-cols"><div class="grow">${dPanel("Activity", `<div class="prow"><span>Who played and when</span><span class="muted">Not available yet</span></div>`)}</div>
<div class="fixed">${dPanel("About", `<div class="prow"><span>Console</span><span class="muted">${esc(c ? (c.type || "Xbox") : "")}</span></div><div class="prow"><span>Addon</span><span class="muted">Xbox Remote Play</span></div><div class="prow"><span>Installed</span><span class="muted">Yes</span></div>`)}</div></div></div>`;
}
function deskPlayers() {
  const cards = whoList().map((w) => `<div class="pcard${w.mine ? " me" : ""}"><span class="face" style="--hue: ${hueOf(w.p.name)}">${esc(initial(w.p.name))}</span><div class="grow"><b>${esc(w.p.name)}</b><small>${esc(w.sub)}</small></div>${w.mine ? '<span class="btn accent still">This is me</span>' : dBtn("Switch to", () => switchTo(w.p))}</div>`).join("");
  return `<div class="d-main pad"><div class="d-title"><h1>Who is playing?</h1><p>Each player gets a controller slot on the Xbox. Passwords are only asked away from home.</p></div>
<div class="pgrid">${cards}<button class="pcard add" ${on(addProfile)}>+ Add a profile</button></div></div>`;
}
function deskControls(over) {
  const id = controlTab();
  const tabs = controlTabs().map((t) => `<button class="pilltab${t === id ? " on" : ""}" ${on(() => { V.ctl = t; capture = null; renderControls(); })}>${esc(padName(t))}</button>`).join("");
  const left = dPanel(id === "kbm" ? "Keys" : id === "touch" ? "Touch" : (capture ? `Press the button for ${TARGET_NAMES[capture.target]}… (Esc cancels)` : "Buttons (click one, then press the button to use)"), dRows(bindRows()));
  const soon = (l) => ({ k: l, l, v: "Not available yet", fn: () => notYet(l) });
  const right = id === "kbm"
    ? dPanel("Mouse", dRows([soon("Mouse mode"), ...mouseRows(), soon("Stop when the mouse stops")])) + dPanel("Layouts", dRows([soon("Layout"), soon("Switch layout key"), soon("Different for this game")]))
    : dPanel("Sticks and triggers", dRows(stickRows(true))) + dPanel("Gyro aiming", dRows(gyroRows()) + (gyroNote ? `<p class="note">${esc(gyroNote)}</p>` : ""));
  return `<div class="d-main pad${over ? " over-shell" : ""}" data-scroll="main"><div class="d-labelrow"><span class="tools">${tabs}</span><span class="tools">${dBtn("Each controller its own player: " + onOff(separatePlayers), toggleSeparate)}${dBtn("Reset to default", resetControls)}${over ? dBtn("Back to the game", closeControls, "accent") : ""}</span></div>
<div class="d-two"><div>${left}</div><div class="stack">${right}</div></div></div>`;
}
function deskSettings() {
  const cur = V.pages[0] || "consoles";
  const nav = SECTIONS().map(([k, l]) => `<button class="d-sec${k === cur ? " on" : ""}" ${on(() => { V.pages = [k]; draw(true); })}>${esc(l)}</button>`).join("");
  let body = "";
  const a = status.admin;
  if (cur === "people" && a) {
    if (page() === "people-form") body = dPanel("Profiles", '<div class="slotpad" data-slot="box-people"></div>', dBtn("Done", back));
    else {
      const person = (name, sub, right) => `<div class="prow person"><span class="face" style="--hue: ${hueOf(name)}">${esc(initial(name))}</span><div class="grow"><b>${esc(name)}</b><small>${esc(sub)}</small></div>${right}</div>`;
      const waiting = [...a.requests.map((r) => person(r.name, "Asks for access", dBtn("Approve", () => send({ t: "adminAnswer", id: r.id, approve: true }), "accent") + dBtn("Decline", () => send({ t: "adminAnswer", id: r.id, approve: false })))),
        ...(a.timeRequests || []).map((r) => person(r.name, `Asks for ${r.minutes} more minutes`, dBtn("Give time", () => send({ t: "adminAnswerTime", id: r.id, approve: true }), "accent") + dBtn("No", () => send({ t: "adminAnswerTime", id: r.id, approve: false }))))].join("");
      const rows = peopleRows();
      body = (waiting ? dPanel("Waiting for approval", waiting) : "") + dPanel("Profiles", rows.filter((r) => r.person).map((r) => person(r.l, r.v, dBtn("Edit", r.fn))).join(""), dBtn("Add a profile", addProfile))
        + dPanel("Access", dRows(rows.filter((r) => r.k === "allow")));
    }
  } else if (cur === "turns" && a) body = dPanel("Play time and turns", '<div class="slotpad" data-slot="box-turns"></div>');
  else if (cur === "addons") body = dPanel("Addons", ADDONS.map(([n, d, inst]) => `<div class="prow person"><i class="dot ${inst ? "on" : ""}"></i><div class="grow"><b>${esc(n)}</b><small>${esc(d)}</small></div>${inst ? dBtn("Set up consoles", () => { V.pages = ["consoles"]; draw(true); }) + dBtn("Microsoft account", () => addonChosen(n)) : dBtn("Install", () => addonChosen(n), "accent")}</div>`).join(""), dBtn("Add from a link", () => notYet("Adding an addon from a link")));
  else if (cur === "servers") {
    body = dPanel("In use", `<div class="prow person"><i class="dot on"></i><div class="grow"><b>${status.thisDevice ? "This device" : "This server"}</b><small>${status.thisDevice ? "Built into the app · starts with it" : esc(`Runs at home · ${location.host}`)}</small></div><span class="tagpill">Connected</span></div>${dRows(serverRows())}${remoteOpen ? '<div class="slotpad" data-slot="remote"></div>' : ""}`)
      + dPanel("Other servers", '<div class="prow"><span class="muted">None added</span></div>', dBtn("Add a server", () => notYet("Adding other servers"))) + `<p class="note">${esc(SECTION_TEXT.servers)}</p>`;
  } else if (cur === "look") {
    const bg = theme.follow ? "" : theme.bg;
    body = dPanel("Background", `<div class="bgs">${BGS.map(([k, n, c, t]) => `<button class="bgtile${k === bg ? " on" : ""}" style="background: ${c}; color: ${t}" ${on(() => setTheme({ bg: k, follow: false }))}>${n}</button>`).join("")}</div>`)
      + dPanel("Accent colour", `<div class="swatches">${ACCENTS.map(([c, n]) => `<button class="sw${c.toLowerCase() === theme.accent.toLowerCase() ? " on" : ""}" style="background: ${c}" aria-label="${n}" title="${n}" ${on(() => setTheme({ accent: c }))}></button>`).join("")}<i class="sep"></i>${dBtn("Own colour…", ownColour)}</div>`)
      + dPanel("More", dRows(lookRows().filter((r) => !["bg", "acc", "own"].includes(r.k)))) + `<p class="note">${esc(SECTION_TEXT.look)}</p>`;
  } else if (cur === "about") body = dPanel("About ZeroPlay", dRows(aboutRows())) + `<p class="note">${esc(ABOUT_TEXT)}</p>`;
  else {
    const consoles = status.consoles || [];
    const sel = consoleById(V.arg) || consoleNow() || consoles[0];
    const items = consoles.map((c) => `<div class="prow person${sel && c.id === sel.id ? " on" : ""}"><i class="dot ${dotOf(c)}"></i><button class="grow plainbtn" ${on(() => { V.arg = c.id; draw(true); })}><b>${esc(c.name)}</b><small>${esc(`${c.type || "Xbox"} · ${powerText(c.power)}${c.remotePlay ? " · remote play ready" : ""}`)}</small></button>${dBtn("Open Xbox Home", () => consoleRows(c).find((r) => r.k === "home").fn())}${c.power !== "On" ? dBtn("Wake", () => wakeConsole(c.id)) : ""}</div>`).join("") || `<div class="prow"><span class="muted">${esc(status.consoleError || "No consoles found.")}</span></div>`;
    body = dPanel("Consoles", items, dBtn("Add a console", addConsole)) + (sel ? dPanel(`${sel.name}: picture and sound`, dRows(consoleRows(sel).filter((r) => r.k !== "home")) + capNotes()) : "");
  }
  return `<div class="d-set"><nav class="d-secs">${nav}</nav><div class="d-panels" data-scroll="panels">${body}</div></div>`;
}
function deskWizard() {
  const st = wizardSteps()[V.wizard - 1];
  const dots = [1, 2, 3].map((i) => `<i class="${i === V.wizard ? "on" : ""}"></i>`).join("");
  let content;
  if (st.rows) {
    content = `<div class="eyebrow">Background</div><div class="bgs">${BGS.map(([k, n, c, t]) => `<button class="bgtile${k === theme.bg ? " on" : ""}" style="background: ${c}; color: ${t}" ${on(() => setTheme({ bg: k, follow: false }))}>${n}</button>`).join("")}</div>
<div class="eyebrow">Accent colour</div><div class="swatches">${ACCENTS.map(([c, n]) => `<button class="sw${c.toLowerCase() === theme.accent.toLowerCase() ? " on" : ""}" style="background: ${c}" aria-label="${n}" ${on(() => setTheme({ accent: c }))}></button>`).join("")}</div>`;
  } else content = st.checks.map((c) => `<button class="opt${c.on ? " on" : ""}${st.radio ? " radio" : ""}" ${on(c.fn)}><i class="mark"></i><span><b>${esc(c.l)}</b><small>${esc(c.d)}</small></span></button>`).join("");
  return `<div class="d-wizard"><div class="card"><div class="top"><span class="logo">ZeroPlay</span><span class="dots">${dots}</span></div><h1>${esc(st.title)}</h1><p>${esc(st.desc)}</p><div class="content">${content}</div>
<div class="foot">${V.wizard > 1 ? dBtn("Back", wizardBack) : "<span></span>"}${dBtn(V.wizard === 3 ? "Finish" : "Next", wizardNext, "accent")}</div></div></div>`;
}
function desk() {
  if (V.wizard) return deskWizard();
  const nav = `<nav class="d-bottom">${PLACES.slice(1).map((p) => `<button class="${(p === V.place || (p === "library" && V.place === "home")) ? "on" : ""}" ${on(() => go(p))}>${PLACE_NAMES[p]}</button>`).join("")}</nav>`;
  const body = V.place === "players" ? deskPlayers() : V.place === "controls" ? deskControls(false) : V.place === "settings" ? deskSettings() : deskLibrary();
  return `<div class="d-app">${dTop()}${body}${nav}</div>`;
}

// ── Drawing ──────────────────────────────────────────────────────────────────

const SLOTS = ["box-people", "box-turns", "remote", "cap-help"];
let lastHtml = "";
let lastFocus = null;
const clockText = () => { const now = new Date(); return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`; };
// Puts new markup into a box without losing the focus or the scrolling it had.
function drawInto(box, html) {
  const active = document.activeElement;
  const key = active && box.contains(active) ? active.dataset.key : null;
  const caret = key === "q" ? active.selectionStart : null;
  const scrolls = [...box.querySelectorAll("[data-scroll]")].map((e) => [e.dataset.scroll, e.scrollTop, e.scrollLeft]);
  for (const id of SLOTS) { const e = $(id); if (box.contains(e)) $("keep").append(e); }
  box.innerHTML = html;
  for (const slot of box.querySelectorAll("[data-slot]")) { const e = $(slot.dataset.slot); e.classList.remove("hidden"); slot.append(e); }
  for (const [name, top, left] of scrolls) { const e = box.querySelector(`[data-scroll="${name}"]`); if (e) { e.scrollTop = top; e.scrollLeft = left; } }
  if (key) {
    const again = [...box.querySelectorAll("[data-key]")].find((e) => e.dataset.key === key);
    const target = again && (again.matches("button, input") ? again : again.querySelector("button"));
    if (target) { target.focus({ preventScroll: true }); if (caret !== null && target.setSelectionRange) target.setSelectionRange(caret, caret); }
  }
}
function draw(force) {
  if (!status || $("home").classList.contains("hidden")) return;
  const d = design();
  const saveH = H;
  const saveHK = HK;
  H = [];
  HK = {};
  const html = d === "big" ? big() : desk();
  if (!force && html === lastHtml) { H = saveH; HK = saveHK; return; }
  lastHtml = html;
  drawInto(view, html);
  if (d === "big") ensureFocus();
}
document.addEventListener("click", (event) => {
  const e = event.target.closest && event.target.closest("[data-h]");
  if (!e) return;
  const fn = handlersOf(e)[Number(e.dataset.h)];
  if (fn) fn(e, event);
});
document.addEventListener("mousedown", (event) => { if (event.target.closest && event.target.closest(".hint, .b-tab")) event.preventDefault(); });
view.addEventListener("input", (event) => { if (event.target.id === "d-q") { V.q = event.target.value; draw(true); } });
// Home, big screen: the picture and the title follow the game that has the focus.
document.addEventListener("focusin", (event) => {
  const e = event.target;
  if (!e.matches || e.matches(".hint")) return;
  lastFocus = e;
  const descBox = e.closest(".b-page") && e.closest(".b-page").querySelector(".b-desc");
  if (descBox) descBox.textContent = e.dataset.d || "";
  if (!e.matches(".b-card")) return;
  const found = e.dataset.game && entries().find((x) => x.g.id === e.dataset.game);
  V.focus = e.dataset.game || null;
  const hero = $("b-hero");
  if (hero) hero.style.opacity = found && heroOf(found.g) ? "" : "0";
  if (hero && found && heroOf(found.g)) hero.src = heroOf(found.g);
  if (found && $("b-now")) $("b-now").innerHTML = homeInfo(found);
  const a = view.querySelector(".hints .hint");
  if (a) a.lastChild.textContent = !found ? "Open" : found.running ? "Continue" : "Play";
  if (!found && $("b-now")) $("b-now").innerHTML = `<h1>All games</h1><p>${entries().length} in the library</p>`;
});

// ── Moving around with a controller, a remote or the arrow keys ──────────────
// Where the focus goes is decided by js-spatial-navigation. Every big screen
// page is one row, one list or one grid, so it is told about a single group.

function scopeRoot() {
  if (!$("dialog").classList.contains("hidden")) return $("dialog");
  if (controlsOpen) return $("controls-over");
  if (menuOpen) return null;
  if (!$("home").classList.contains("hidden")) return view;
  for (const name of ["login", "setup", "signin", "waking", "notsetup"]) if (!$(name).classList.contains("hidden")) return $(name);
  return null;
}
const FOCUSABLE = "button, a[href], input, select, textarea";
const inScope = (e) => { const root = scopeRoot(); return !!root && root.contains(e) && !e.matches(".hint, .b-tab") && e.tabIndex !== -1 && e.getClientRects().length > 0; };
const focusables = (root) => [...root.querySelectorAll(FOCUSABLE)].filter((e) => !e.disabled && inScope(e));
const isTextField = (e) => !!e && e.matches && e.matches('input:not([type="checkbox"]):not([type="color"]):not([type="range"]), textarea');
function firstFocus(root) {
  if (!root) return null;
  const list = focusables(root);
  const touch = window.matchMedia("(pointer: coarse)").matches;
  return (touch ? list.find((e) => !isTextField(e)) : list[0]) || null;
}
function focusEl(e) {
  if (!e) return;
  e.focus({ preventScroll: true });
  e.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
}
function ensureFocus() {
  const root = scopeRoot();
  if (!root || (root === view && design() !== "big")) return;
  const active = document.activeElement;
  if (active && active !== document.body && root.contains(active) && active.getClientRects().length > 0) return;
  const first = (root === view && (lastFocus && lastFocus.isConnected && inScope(lastFocus) ? lastFocus : view.querySelector("[data-first]"))) || firstFocus(root);
  if (first) first.focus({ preventScroll: true });
}
SpatialNavigation.init();
SpatialNavigation.pause(); // it listens to nothing itself: keys and controller are passed to it from here
SpatialNavigation.set({ navigableFilter: inScope, straightOverlapThreshold: 0.3 });
SpatialNavigation.add({ id: "all", selector: FOCUSABLE });
function moveFocus(dir) {
  const root = scopeRoot();
  if (!root) return false;
  const from = document.activeElement;
  if (!from || from === document.body || !inScope(from)) { focusEl((root === view && view.querySelector("[data-first]")) || firstFocus(root)); return true; }
  if ((dir === "left" || dir === "right") && from.dataset.adj) { handlersOf(from)[Number(from.dataset.adj)](dir === "right" ? 1 : -1); return true; }
  if (!SpatialNavigation.move(dir)) return false;
  const now = document.activeElement;
  if (now && now !== from) now.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
  return true;
}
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
  if (controlsOpen) {
    if (capture) { capture = null; renderControls(); } else if (V.ctlPages.length) { V.ctlPages.pop(); renderControls(); focusFirstIn(true); } else closeControls();
    return true;
  }
  if (!$("home").classList.contains("hidden")) {
    if (V.wizard) return wizardBack();
    if (V.place === "controls" && capture) { capture = null; renderControls(); return true; }
    return back();
  }
  if (!$("waking").classList.contains("hidden")) { send({ t: "stop" }); return true; }
  return false;
}
function stepPlace(step) {
  if ($("home").classList.contains("hidden") || !$("dialog").classList.contains("hidden") || V.wizard) return;
  go(PLACES[(PLACES.indexOf(V.place) + step + PLACES.length) % PLACES.length]);
}
// X, Y and ≡: what the hint bar of the page says they do.
function pressHint(g) {
  if (controlsOpen && g === "X" && $("dialog").classList.contains("hidden")) { resetControls(); return true; }
  if (!$("dialog").classList.contains("hidden") || $("home").classList.contains("hidden")) return false;
  if (g === "LB" || g === "RB") { stepPlace(g === "LB" ? -1 : 1); return true; }
  if (HK[g]) { HK[g](); return true; }
  return false;
}
window.addEventListener("keydown", (event) => {
  const dialogOpen = !$("dialog").classList.contains("hidden");
  const inStream = !$("stream").classList.contains("hidden");
  const dir = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" }[event.key];
  if (!dialogOpen && !controlsOpen && inStream) {
    if (!menuOpen) return;
    const items = menuItems();
    const adjust = items[menuIndex] && items[menuIndex].dataset.adjust;
    if (dir === "down" || dir === "up") { event.preventDefault(); menuIndex = (menuIndex + (dir === "down" ? 1 : items.length - 1)) % items.length; renderMenu(); }
    else if (event.key === "Enter" && items[menuIndex]) { event.preventDefault(); items[menuIndex].click(); }
    else if (adjust && (dir === "left" || dir === "right")) { event.preventDefault(); if (adjust === "volume") changeVolume(dir === "right" ? 10 : -10); else stepQuality(dir === "right" ? 1 : -1); }
    return;
  }
  if (capture) return;
  const target = event.target;
  const typing = isTextField(target);
  // On desktop the arrow keys are left alone, except in a question.
  const arrows = dialogOpen || controlsOpen || design() === "big" || $("home").classList.contains("hidden");
  if (dir && arrows) {
    if (typing && (dir === "left" || dir === "right") && target.value) return;
    if (target.matches && target.matches("select") && (dir === "up" || dir === "down")) return;
    event.preventDefault();
    moveFocus(dir);
    return;
  }
  if (event.key === "Enter" && target.matches && target.matches('input[type="checkbox"]')) { event.preventDefault(); target.click(); return; }
  if (event.key === "Enter" && target === $("dialog-input")) { event.preventDefault(); closeDialog("ok"); return; }
  if (event.key === "Escape" || (event.key === "Backspace" && !typing)) { if (goBack()) event.preventDefault(); return; }
  if (typing || event.ctrlKey || event.metaKey || event.altKey || design() !== "big") return;
  const g = { PageUp: "LB", PageDown: "RB", x: "X", y: "Y", ContextMenu: "≡", m: "≡" }[event.key];
  if (g && pressHint(g)) event.preventDefault();
});
// Clicking out of the app and back keeps what was selected.
window.addEventListener("focus", () => setTimeout(ensureFocus, 0));

// ── In a game ────────────────────────────────────────────────────────────────

const QUALITY_SHORT = { max: "Max", high: "High", medium: "Medium", low: "Low" };
function stepQuality(step) {
  const allowed = allowedQualities();
  const i = allowed.indexOf(currentQuality());
  const next = allowed[Math.max(0, Math.min(allowed.length - 1, (i < 0 ? 0 : i) - step))]; // "Max" is first
  if (!next || next === currentQuality()) return;
  send({ t: "quality", quality: next });
  toast(`Picture quality: ${QUALITY_NAMES[next]}. The picture comes back in a few seconds.`, true);
}
const menuValue = (id, text) => { $(id).querySelector(".value").textContent = text; };
function controlsName() { const pad = readPads()[0]; return pad ? padName(pad.id) : "Keyboard and mouse"; }
function renderMenu() {
  if (!status) return;
  const title = status.stream.title || status.stream.consoleName || "Xbox";
  $("menu-title").textContent = title;
  $("gb-title").textContent = title;
  const game = entries().find((e) => e.running);
  $("menu-art").style.backgroundImage = game && artOf(game.g) ? `url("${artOf(game.g)}")` : "";
  show($("menu-art"), !!(game && artOf(game.g)));
  $("menu-chips").replaceChildren(...status.players.map((p) => el("span", { className: "avatar p" + p.slot, textContent: initial(p.name), title: `P${p.slot} ${p.name}` })),
    el("span", { textContent: `${status.players.length} playing${status.watching.length ? ` · ${status.watching.length} watching` : ""}` }));
  if (!watchSince) watchSince = Date.now();
  const minutes = Math.floor((Date.now() - watchSince) / 60000);
  $("menu-players").textContent = `${status.stream.consoleName || "Xbox"} · ${minutes < 1 ? "under a minute" : minutes === 1 ? "1 minute" : minutes + " minutes"}`;
  const turns = status.turns || {};
  const turnText = !turns.enabled || !turns.optedIn ? "" : turns.inControl ? (turns.secondsLeft != null ? `Your turn: ${clock(turnLeft())} left` : "Your turn (nobody waiting)") : turns.waiting ? `In line: number ${turns.waiting}` : "";
  show($("menu-turn"), !!turnText);
  $("menu-turn").textContent = turnText;
  $("menu-clock").textContent = clockText();
  menuValue("m-players", `${status.players.length} playing`);
  menuValue("m-volume", muted ? "Muted" : volume + "%");
  menuValue("m-quality", QUALITY_SHORT[currentQuality()] || currentQuality());
  menuValue("m-controls", controlsName());
  menuValue("m-record", recorder ? clock(recordSeconds()) : "Off");
  $("gb-players").textContent = `Players · ${status.players.length}`;
  $("gb-quality").textContent = `Quality: ${QUALITY_SHORT[currentQuality()] || currentQuality()}`;
  $("gb-record").textContent = recorder ? `Recording ${clock(recordSeconds())}` : "Record";
  $("gb-volume").value = muted ? 0 : volume;
  show($("stats"), statsOn && !menuOpen);
  const items = menuItems();
  if (menuIndex >= items.length) menuIndex = items.length - 1;
  items.forEach((item, i) => item.classList.toggle("active", i === menuIndex));
  if (menuOpen && items[menuIndex]) items[menuIndex].scrollIntoView({ block: "nearest" });
}
let barPinned = false;
function showBar(pin) { if (pin !== undefined) barPinned = pin; show($("gamebar"), true); renderMenu(); }
function hideBar() { barPinned = false; show($("gamebar"), false); }
// Big screen: the full menu. Desktop: the slim bar at the top.
function openMenu() {
  if (document.pointerLockElement) document.exitPointerLock();
  releaseAll();
  if (design() === "desk") { if (barPinned) hideBar(); else showBar(true); return; }
  menuOpen = true;
  menuIndex = 0;
  show($("menu"), true);
  renderMenu();
}
function closeMenu() {
  menuOpen = false;
  show($("menu"), false);
  hideBar();
  renderMenu();
}
$("stream").addEventListener("mousemove", (event) => {
  if (design() !== "desk" || menuOpen || document.pointerLockElement) return;
  if (event.clientY < 12) showBar(); else if (!barPinned && event.clientY > 90) show($("gamebar"), false);
});
$("video").addEventListener("mousedown", () => hideBar());
for (const b of document.querySelectorAll("#gamebar [data-m]")) b.onclick = () => $(b.dataset.m).click();
$("gb-full").onclick = toggleFullscreen;
$("gb-volume").oninput = () => { muted = false; volume = Number($("gb-volume").value); applyAudio(); renderMenu(); };
menuItems().forEach((item, i) => item.addEventListener("pointerenter", () => { if (menuOpen) { menuIndex = i; renderMenu(); } }));
$("m-resume").onclick = closeMenu;
$("m-players").onclick = async () => {
  const turns = status.turns || {};
  const list = [];
  if (turns.enabled) list.push({ label: "Take turns", note: turns.optedIn ? "On" : "Off", value: "turns" });
  if (turns.enabled && turns.inControl && turns.secondsLeft != null && !turns.askedForTime) list.push({ label: "Ask for more time", value: "time" });
  list.push({ label: "Each controller here is its own player", note: onOff(separatePlayers), value: "separate" }, { label: "Close", value: null });
  const names = status.players.map((p) => `P${p.slot} ${p.name}`).join(", ");
  const v = await ask({ title: "Players and turns", text: `${names || "Nobody is playing yet"}${status.watching.length ? ` · ${status.watching.length} watching` : ""}${turns.enabled ? "" : " · An admin can turn on turns in Settings."}`, options: list });
  if (v === "turns") send({ t: "turns", on: !turns.optedIn }); else if (v === "time") send({ t: "requestTime" }); else if (v === "separate") toggleSeparate();
};
$("m-volume").onclick = () => { muted = !muted; applyAudio(); renderMenu(); };
$("m-quality").onclick = async () => {
  const now = currentQuality();
  const list = allowedQualities().map((q) => ({ label: QUALITY_NAMES[q], note: q === now ? "Now" : "", value: q }));
  list.push({ label: "Show stats while playing", note: onOff(statsOn), value: "stats" });
  if (document.fullscreenEnabled) list.push({ label: document.fullscreenElement ? "Leave full screen" : "Full screen", value: "full" });
  list.push({ label: "Close", value: null });
  const v = await ask({ title: "Picture quality", text: "One setting for everyone playing. Changing it restarts the picture for a few seconds.", options: list });
  if (v === "stats") { statsOn = !statsOn; localStorage.setItem("zp-stats", statsOn ? "on" : "off"); }
  else if (v === "full") toggleFullscreen();
  else if (v && v !== now) { send({ t: "quality", quality: v }); toast(`Picture quality: ${QUALITY_NAMES[v]}. The picture comes back in a few seconds.`, true); }
  renderMenu();
};
$("m-controls").onclick = openControls;
$("m-record").onclick = () => { if (recorder) stopRecording(); else startRecording(); renderMenu(); };
$("m-home").onclick = () => { closeMenu(); wantWatch = false; stopWatching(); onStatus(status); };
$("m-end").onclick = closeGame;
// Three fingers on the picture open the menu on a touch screen.
$("stream").addEventListener("touchstart", (event) => { if (event.touches.length === 3 && !menuOpen) { event.preventDefault(); openMenu(); } }, { passive: false });
$("btn-cancel").onclick = () => send({ t: "stop" });

// ── Starting up ──────────────────────────────────────────────────────────────

// Home is drawn again whenever the server says something changed.
function renderHome() {
  if (!status) return;
  const consoles = status.consoles || [];
  if (!consoles.find((c) => c.id === selected)) {
    const liveId = status.stream.state === "live" && status.stream.consoleId;
    selected = liveId || (consoles.find((c) => c.remotePlay) || consoles[0] || {}).id || null;
  }
  document.body.classList.toggle("is-admin", !!status.admin || !status.setupDone);
  if (!V.wizard && !localStorage.getItem("zp-welcome") && status.you && status.you.profile) V.wizard = 1;
  draw();
}
function applyLayer() {}
function tick() {
  const text = clockText();
  if ($("clock")) $("clock").textContent = text;
  if (menuOpen || !$("gamebar").classList.contains("hidden")) renderMenu();
  if (!$("home").classList.contains("hidden")) draw();
}
setInterval(tick, 10000);
{
  const drawWaking = renderWaking;
  renderWaking = function (stream) {
    drawWaking(stream);
    const launched = lastLaunched && Date.now() - lastLaunched.at < 120000 ? lastLaunched.game : null;
    $("waking-bg").style.backgroundImage = launched && theme.art && heroOf(launched) ? `url("${heroOf(launched)}")` : "";
  };
}

// Opened from another app: "#session=…" hands over its sign-in; "?play=1&console=…" goes straight to the stream.
let autoPlay = false;
async function fromApp() {
  const hash = new URLSearchParams(location.hash.slice(1));
  const token = hash.get("session");
  if (token) {
    try { await fetch("/api/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) }); } catch {}
  }
  const query = new URLSearchParams(location.search);
  if (query.get("console")) selected = query.get("console");
  if (query.has("play")) autoPlay = true;
  if (token || query.has("play") || query.has("console")) history.replaceState(null, "", location.pathname);
}
applyTheme();
fromApp().finally(checkAccess);
