//! Controllers on this device, read with SDL3, turned into Xbox controller frames.
//!
//! SDL3 reads PlayStation, Xbox, Switch, Steam (2015 and 2026) and most other controllers
//! directly — the Steam Controller (2026) without Steam, including its two touchpads, gyro,
//! stick-top and grip touch. Controllers get Xbox player slots in the order they are connected.
//! Each controller has its own keybind [`Profile`]. Runs on its own thread; talk to it through [`Pads`].

pub mod haptics;
pub mod input;
pub mod keybinds;
mod test_pad;

use keybinds::{GyroOutput, Haptic, Input, InputSet, Mapper, Profile, RawState, Touch};
use sdl3::event::Event;
use sdl3::gamepad::{Axis, Button, Gamepad, GamepadType};
use serde::Serialize;
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};
use crate::input::{GamepadFrame, Vibration};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PadKind {
    SteamController,
    DualSense,
    DualShock4,
    Xbox,
    SwitchPro,
    Other,
}

#[derive(Debug, Clone, Serialize)]
pub struct PadInfo {
    /// SDL instance id, stable while connected.
    pub id: u32,
    pub name: String,
    pub kind: PadKind,
    /// Xbox player slot 0..3, or None when all four are taken or the pad is ignored.
    pub slot: Option<u8>,
    /// Battery percentage, if the controller reports one.
    pub battery: Option<u8>,
    pub wired: bool,
    /// Why this pad is not used (e.g. a virtual copy made by SteamlessController).
    pub ignored: Option<String>,
    pub touchpads: u16,
    /// Has a gyro that can be used.
    pub gyro: bool,
    /// Touchpad haptics (click and ticks) can be played on this controller.
    pub haptics: bool,
    /// Everything on this controller that can be bound.
    pub inputs: Vec<Input>,
    /// Name of the keybind profile in use.
    pub profile: String,
}

/// Live raw state for the keybind editor.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct RawView {
    pub pressed: Vec<Input>,
    pub touch: [Option<Touch>; 2],
    pub gyro_active: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum PadEvent {
    /// The list of controllers changed.
    List { pads: Vec<PadInfo>, steamless_running: bool, steam_running: bool },
    /// New state for one Xbox slot. `None` = unplugged.
    Frame { slot: u8, frame: Option<GamepadFrame> },
    /// Raw inputs of a controller (only while watching, for the keybind editor).
    Raw { id: u32, view: RawView },
    /// A touchpad haptic was played (only while watching).
    Haptic { id: u32, touchpad: u8, click: bool },
}

enum Command {
    Rumble(Vibration),
    SetProfile(u32, Profile),
    SetDefaultProfile(Profile),
    Watch(bool),
    TestHaptic(u32, u8, i8),
    Stop,
}

/// Handle to the controller thread.
pub struct Pads {
    cmd: mpsc::Sender<Command>,
    join: Option<thread::JoinHandle<()>>,
}

impl Pads {
    /// Starts reading controllers. Events are delivered to `on_event` from the controller thread.
    pub fn start(on_event: impl Fn(PadEvent) + Send + 'static) -> Result<Pads, String> {
        let (cmd_tx, cmd_rx) = mpsc::channel();
        let (ready_tx, ready_rx) = mpsc::channel();
        let join = thread::Builder::new()
            .name("zeroplay-pads".into())
            .spawn(move || {
                if let Err(e) = run(cmd_rx, &on_event, &ready_tx) {
                    log::error!("controller thread: {e}");
                    let _ = ready_tx.send(Err(e));
                }
            })
            .map_err(|e| e.to_string())?;
        match ready_rx.recv_timeout(Duration::from_secs(10)) {
            Ok(Ok(())) => Ok(Pads { cmd: cmd_tx, join: Some(join) }),
            Ok(Err(e)) => Err(e),
            Err(_) => Err("controller system did not start".into()),
        }
    }

    pub fn rumble(&self, v: Vibration) {
        let _ = self.cmd.send(Command::Rumble(v));
    }

    /// Profile for one controller (by [`PadInfo::id`]).
    pub fn set_profile(&self, pad_id: u32, p: Profile) {
        let _ = self.cmd.send(Command::SetProfile(pad_id, p));
    }

    /// Profile for controllers that have not been given one.
    pub fn set_default_profile(&self, p: Profile) {
        let _ = self.cmd.send(Command::SetDefaultProfile(p));
    }

    /// Send [`PadEvent::Raw`] / [`PadEvent::Haptic`] events (for the keybind editor).
    pub fn watch(&self, on: bool) {
        let _ = self.cmd.send(Command::Watch(on));
    }

    /// Plays a touchpad click so the strength can be felt while setting it.
    pub fn test_haptic(&self, pad_id: u32, touchpad: u8, gain_db: i8) {
        let _ = self.cmd.send(Command::TestHaptic(pad_id, touchpad, gain_db));
    }
}

impl Drop for Pads {
    fn drop(&mut self) {
        let _ = self.cmd.send(Command::Stop);
        if let Some(j) = self.join.take() {
            let _ = j.join();
        }
    }
}

struct Open {
    id: u32,
    pad: Gamepad,
    slot: Option<u8>,
    last: Option<GamepadFrame>,
    kind: PadKind,
    vendor: u16,
    product: u16,
    ignored: Option<String>,
    /// Steam Controller (2026): extra raw buttons for touch sensors and touchpad clicks.
    triton: bool,
    has_gyro: bool,
    gyro_on: bool,
    profile: Option<Profile>,
    mapper: Mapper,
    haptics: Option<haptics::Haptics>,
    last_read: Instant,
    last_raw: Option<RawView>,
    last_raw_sent: Instant,
}

fn kind_of(pad: &Gamepad) -> PadKind {
    let vendor = pad.vendor_id().unwrap_or(0);
    if vendor == 0x28de {
        return PadKind::SteamController;
    }
    match pad.r#type() {
        GamepadType::PS5 => PadKind::DualSense,
        GamepadType::PS4 => PadKind::DualShock4,
        GamepadType::Xbox360 | GamepadType::XboxOne => PadKind::Xbox,
        GamepadType::NintendoSwitchPro | GamepadType::NintendoSwitchJoyconPair => PadKind::SwitchPro,
        _ => PadKind::Other,
    }
}

/// The profile a controller starts with before the app gives it one.
pub fn default_profile_for(kind: PadKind) -> Profile {
    match kind {
        PadKind::SteamController => Profile::steam_controller(),
        PadKind::DualSense | PadKind::DualShock4 => Profile::playstation(),
        _ => Profile::default(),
    }
}

fn process_running(sys: &sysinfo::System, f: impl Fn(&str) -> bool) -> bool {
    sys.processes().values().any(|p| f(&p.name().to_string_lossy().to_lowercase()))
}

/// The virtual pads SteamlessController creates (ViGEm: Xbox 360 or DualShock 4).
fn looks_virtual(vendor: u16, product: u16) -> bool {
    matches!((vendor, product), (0x045e, 0x028e) | (0x054c, 0x05c4) | (0x054c, 0x09cc))
}

/// Steam's own client (not steamwebhelper etc.).
fn is_steam_process(name: &str) -> bool {
    matches!(name, "steam.exe" | "steam" | "steam_osx")
}

fn axis(v: i16) -> f32 {
    (v as f32 / 32767.0).clamp(-1.0, 1.0)
}
fn trig(v: i16) -> f32 {
    (v.max(0) as f32 / 32767.0).clamp(0.0, 1.0)
}

const STANDARD: [(Button, Input); 20] = [
    (Button::South, Input::South),
    (Button::East, Input::East),
    (Button::West, Input::West),
    (Button::North, Input::North),
    (Button::Back, Input::Back),
    (Button::Guide, Input::Guide),
    (Button::Start, Input::Start),
    (Button::LeftStick, Input::LeftStick),
    (Button::RightStick, Input::RightStick),
    (Button::LeftShoulder, Input::LeftShoulder),
    (Button::RightShoulder, Input::RightShoulder),
    (Button::DPadUp, Input::DPadUp),
    (Button::DPadDown, Input::DPadDown),
    (Button::DPadLeft, Input::DPadLeft),
    (Button::DPadRight, Input::DPadRight),
    (Button::Misc1, Input::Misc1),
    (Button::LeftPaddle1, Input::LeftPaddle1),
    (Button::RightPaddle1, Input::RightPaddle1),
    (Button::LeftPaddle2, Input::LeftPaddle2),
    (Button::RightPaddle2, Input::RightPaddle2),
];

/// Raw joystick buttons of the Steam Controller (2026), from SDL's Triton driver.
const TRITON: [(i32, Input); 11] = [
    (11, Input::Misc1),
    (12, Input::RightPaddle1),
    (13, Input::LeftPaddle1),
    (14, Input::RightPaddle2),
    (15, Input::LeftPaddle2),
    (16, Input::Touchpad2Click),
    (17, Input::Touchpad1Click),
    (18, Input::RightStickTouch),
    (19, Input::LeftStickTouch),
    (20, Input::RightGripTouch),
    (21, Input::LeftGripTouch),
];

fn joystick_button_count(pad: &Gamepad) -> i32 {
    unsafe {
        let j = sdl3::sys::gamepad::SDL_GetGamepadJoystick(pad.raw());
        if j.is_null() { 0 } else { sdl3::sys::joystick::SDL_GetNumJoystickButtons(j) }
    }
}

fn joystick_button(pad: &Gamepad, i: i32) -> bool {
    unsafe {
        let j = sdl3::sys::gamepad::SDL_GetGamepadJoystick(pad.raw());
        !j.is_null() && sdl3::sys::joystick::SDL_GetJoystickButton(j, i)
    }
}

fn touch_finger(pad: &Gamepad, touchpad: i32) -> Option<Touch> {
    let (mut down, mut x, mut y, mut p) = (false, 0f32, 0f32, 0f32);
    let ok = unsafe { sdl3::sys::gamepad::SDL_GetGamepadTouchpadFinger(pad.raw(), touchpad, 0, &mut down, &mut x, &mut y, &mut p) };
    (ok && down).then_some(Touch { x: x.clamp(0.0, 1.0), y: y.clamp(0.0, 1.0) })
}

/// Everything this controller has that can be bound.
fn inputs_of(o: &Open) -> Vec<Input> {
    let mut v: Vec<Input> = STANDARD.iter().filter(|(b, _)| o.pad.has_button(*b)).map(|(_, i)| *i).collect();
    v.extend([Input::LeftTriggerPull, Input::RightTriggerPull]);
    let tp = o.pad.touchpads_count();
    if o.triton {
        v.extend(TRITON.iter().map(|(_, i)| *i));
    } else if o.pad.has_button(Button::Touchpad) {
        v.push(Input::Touchpad1Click);
    }
    if tp >= 1 {
        v.push(Input::Touchpad1Touch);
    }
    if tp >= 2 {
        v.push(Input::Touchpad2Touch);
    }
    Input::ALL.iter().copied().filter(|i| v.contains(i)).collect()
}

fn read_raw(o: &Open, dt: f32) -> RawState {
    let pad = &o.pad;
    let mut pressed = InputSet::default();
    for (b, i) in STANDARD {
        if pad.button(b) {
            pressed.set(i, true);
        }
    }
    if o.triton {
        for (n, i) in TRITON {
            if joystick_button(pad, n) {
                pressed.set(i, true);
            }
        }
    } else if pad.button(Button::Touchpad) {
        pressed.set(Input::Touchpad1Click, true);
    }
    let tp = pad.touchpads_count().min(2) as i32;
    let mut touch = [None, None];
    for (t, slot) in touch.iter_mut().enumerate().take(tp as usize) {
        *slot = touch_finger(pad, t as i32);
    }
    let gyro = if o.gyro_on {
        let mut g = [0f32; 3];
        let ok = unsafe { sdl3::sys::gamepad::SDL_GetGamepadSensorData(pad.raw(), sdl3::sys::sensor::SDL_SENSOR_GYRO, g.as_mut_ptr(), 3) };
        ok.then_some(g)
    } else {
        None
    };
    RawState {
        pressed,
        left_x: axis(pad.axis(Axis::LeftX)),
        left_y: -axis(pad.axis(Axis::LeftY)), // SDL: down positive. Xbox: up positive.
        right_x: axis(pad.axis(Axis::RightX)),
        right_y: -axis(pad.axis(Axis::RightY)),
        left_trigger: trig(pad.axis(Axis::TriggerLeft)),
        right_trigger: trig(pad.axis(Axis::TriggerRight)),
        touch,
        gyro,
        dt,
    }
}

fn run(cmd_rx: mpsc::Receiver<Command>, on_event: &dyn Fn(PadEvent), ready: &mpsc::Sender<Result<(), String>>) -> Result<(), String> {
    // Read controllers even when the window is not focused, and use SDL's own drivers
    // (needed for the Steam Controller without Steam, touchpads, gyro, rumble).
    sdl3::hint::set("SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS", "1");
    sdl3::hint::set("SDL_JOYSTICK_HIDAPI", "1");
    sdl3::hint::set("SDL_JOYSTICK_HIDAPI_STEAM", "1");
    sdl3::hint::set("SDL_JOYSTICK_HIDAPI_PS4_RUMBLE", "1");
    sdl3::hint::set("SDL_JOYSTICK_HIDAPI_PS5_RUMBLE", "1");
    // On Android SDL's Java side was set up by the app's activity; there is no SDL_main.
    #[cfg(target_os = "android")]
    unsafe {
        sdl3::sys::main::SDL_SetMainReady();
    }
    let sdl = sdl3::init().map_err(|e| e.to_string())?;
    let gp = sdl.gamepad().map_err(|e| e.to_string())?;
    let mut events = sdl.event_pump().map_err(|e| e.to_string())?;
    let _ = ready.send(Ok(()));

    let mut open: Vec<Open> = Vec::new();
    let mut default_profile: Option<Profile> = None;
    let mut watching = false;
    let mut sys = sysinfo::System::new().map_err(|e| e.to_string())?;
    let mut proc_state = (false, false);
    let mut last_proc_check = Instant::now() - Duration::from_secs(60);
    let mut list_dirty = true;
    let mut last_battery_check = Instant::now();
    let mut test_pads = test_pad::TestPads::from_env();

    loop {
        // Commands from the app.
        while let Ok(cmd) = cmd_rx.try_recv() {
            match cmd {
                Command::Stop => return Ok(()),
                Command::SetProfile(id, mut p) => {
                    p.sanitize();
                    if let Some(o) = open.iter_mut().find(|o| o.id == id) {
                        if o.profile.as_ref().map(|x| &x.name) != Some(&p.name) {
                            list_dirty = true;
                        }
                        o.profile = Some(p);
                    }
                }
                Command::SetDefaultProfile(mut p) => {
                    p.sanitize();
                    default_profile = Some(p);
                    list_dirty = true;
                }
                Command::Watch(on) => {
                    watching = on;
                    for o in open.iter_mut() {
                        o.last_raw = None;
                    }
                }
                Command::TestHaptic(id, touchpad, gain) => {
                    if let Some(o) = open.iter_mut().find(|o| o.id == id) {
                        play(o, Haptic::Click { pad: touchpad, gain_db: gain.saturating_add(keybinds::CLICK_DB) }, watching, on_event);
                    }
                }
                Command::Rumble(v) => {
                    if let Some(o) = open.iter_mut().find(|o| o.slot == Some(v.index)) {
                        let ms = (v.duration_ms as u32).max(1);
                        let _ = o.pad.set_rumble((v.left_motor * 65535.0) as u16, (v.right_motor * 65535.0) as u16, ms);
                        if v.left_trigger > 0.0 || v.right_trigger > 0.0 {
                            let _ = o.pad.set_rumble_triggers((v.left_trigger * 65535.0) as u16, (v.right_trigger * 65535.0) as u16, ms);
                        }
                    }
                }
            }
        }

        if let Some(tp) = test_pads.as_mut() {
            tp.poll();
        }

        // Plug / unplug.
        while let Some(ev) = events.poll_event() {
            match ev {
                Event::GamepadAdded { which, .. } => {
                    let which_raw = which.raw();
                    if open.iter().any(|o| o.id == which_raw) {
                        continue;
                    }
                    match gp.open(which) {
                        Ok(pad) => {
                            let kind = kind_of(&pad);
                            let vendor = pad.vendor_id().unwrap_or(0);
                            let product = pad.product_id().unwrap_or(0);
                            let triton = kind == PadKind::SteamController && joystick_button_count(&pad) >= 22;
                            let has_gyro = unsafe { sdl3::sys::gamepad::SDL_GamepadHasSensor(pad.raw(), sdl3::sys::sensor::SDL_SENSOR_GYRO) };
                            let haptics = if triton { haptics::Haptics::open(&pad) } else { None };
                            log::info!(
                                "controller connected: {} ({kind:?}, {vendor:04x}:{product:04x}, touchpads {}, gyro {has_gyro}, touchpad haptics {})",
                                pad.name().unwrap_or_default(),
                                pad.touchpads_count(),
                                haptics.is_some()
                            );
                            open.push(Open {
                                id: which_raw,
                                pad,
                                slot: None,
                                last: None,
                                kind,
                                vendor,
                                product,
                                ignored: None,
                                triton,
                                has_gyro,
                                gyro_on: false,
                                profile: None,
                                mapper: Mapper::default(),
                                haptics,
                                last_read: Instant::now(),
                                last_raw: None,
                                last_raw_sent: Instant::now(),
                            });
                            list_dirty = true;
                        }
                        Err(e) => log::warn!("could not open controller {which}: {e}"),
                    }
                }
                Event::GamepadRemoved { which, .. } => {
                    if let Some(pos) = open.iter().position(|o| o.id == which.raw()) {
                        let o = open.remove(pos);
                        if let Some(slot) = o.slot {
                            on_event(PadEvent::Frame { slot, frame: None });
                        }
                        log::info!("controller disconnected: {which}");
                        list_dirty = true;
                    }
                }
                _ => {}
            }
        }

        if last_proc_check.elapsed() > Duration::from_secs(3) {
            sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
            let now = (
                process_running(&sys, |n| n.contains("steamlesscontroller")),
                process_running(&sys, is_steam_process),
            );
            if now != proc_state {
                proc_state = now;
                list_dirty = true;
            }
            last_proc_check = Instant::now();
        }
        let (steamless, steam) = proc_state;
        if last_battery_check.elapsed() > Duration::from_secs(30) {
            list_dirty = true;
            last_battery_check = Instant::now();
        }

        if list_dirty {
            list_dirty = false;
            // SteamlessController copies a Steam Controller into a virtual pad. When both are
            // present, use the real one and ignore the copy, so one controller = one player.
            let has_steam = open.iter().any(|o| o.kind == PadKind::SteamController);
            for o in open.iter_mut() {
                let ignore = steamless && has_steam && looks_virtual(o.vendor, o.product);
                o.ignored = ignore.then(|| "Copy made by SteamlessController — ZeroPlay uses the real Steam Controller".to_string());
                if ignore {
                    if let Some(slot) = o.slot.take() {
                        on_event(PadEvent::Frame { slot, frame: None });
                    }
                }
            }
            // Give free slots to unassigned pads, in connection order.
            for i in 0..open.len() {
                if open[i].slot.is_none() && open[i].ignored.is_none() {
                    let used: Vec<u8> = open.iter().filter_map(|o| o.slot).collect();
                    if let Some(free) = (0u8..4).find(|s| !used.contains(s)) {
                        open[i].slot = Some(free);
                        let _ = open[i].pad.set_player_index(free as u16);
                        open[i].last = None;
                    }
                }
            }
            let pads = open
                .iter()
                .map(|o| {
                    let power = o.pad.power_info();
                    let profile = o.profile.clone().or_else(|| default_profile.clone()).unwrap_or_else(|| default_profile_for(o.kind));
                    PadInfo {
                        id: o.id,
                        name: o.pad.name().unwrap_or_else(|| "Controller".into()),
                        kind: o.kind,
                        slot: o.slot,
                        battery: (power.percentage >= 0).then_some(power.percentage as u8),
                        wired: matches!(o.pad.connection_state(), Ok(sdl3::joystick::ConnectionState::Wired)),
                        ignored: o.ignored.clone(),
                        touchpads: o.pad.touchpads_count(),
                        gyro: o.has_gyro,
                        haptics: o.triton,
                        inputs: inputs_of(o),
                        profile: profile.name,
                    }
                })
                .collect();
            on_event(PadEvent::List { pads, steamless_running: steamless, steam_running: steam });
        }

        // Read state.
        gp.update();
        for o in open.iter_mut() {
            if o.slot.is_none() && !watching {
                continue;
            }
            let profile = o.profile.clone().or_else(|| default_profile.clone()).unwrap_or_else(|| default_profile_for(o.kind));
            // Gyro only runs while something uses it (saves the controller's battery).
            let want_gyro = o.has_gyro && (profile.gyro.output != GyroOutput::Off || watching);
            if want_gyro != o.gyro_on {
                o.gyro_on = unsafe { sdl3::sys::gamepad::SDL_SetGamepadSensorEnabled(o.pad.raw(), sdl3::sys::sensor::SDL_SENSOR_GYRO, want_gyro) } && want_gyro;
            }
            let dt = o.last_read.elapsed().as_secs_f32().min(0.1);
            o.last_read = Instant::now();
            let raw = read_raw(o, dt);
            let (mut f, haptics) = o.mapper.map(&raw, &profile, o.triton);
            for h in haptics {
                play(o, h, watching, on_event);
            }
            if watching {
                let view = RawView { pressed: o.mapper.pressed().list(), touch: raw.touch, gyro_active: o.mapper.gyro_active };
                if o.last_raw.as_ref() != Some(&view) && o.last_raw_sent.elapsed() > Duration::from_millis(30) {
                    o.last_raw = Some(view.clone());
                    o.last_raw_sent = Instant::now();
                    on_event(PadEvent::Raw { id: o.id, view });
                }
            }
            let Some(slot) = o.slot else { continue };
            f.index = slot;
            if o.last != Some(f) {
                o.last = Some(f);
                on_event(PadEvent::Frame { slot, frame: Some(f) });
            }
        }

        thread::sleep(Duration::from_millis(2));
    }
}

fn play(o: &mut Open, h: Haptic, watching: bool, on_event: &dyn Fn(PadEvent)) {
    if let Some(hp) = o.haptics.as_mut() {
        hp.play(h);
    }
    if watching {
        let (touchpad, click) = match h {
            Haptic::Tick { pad, .. } => (pad, false),
            Haptic::Click { pad, .. } => (pad, true),
        };
        on_event(PadEvent::Haptic { id: o.id, touchpad, click });
    }
}

#[cfg(test)]
mod tests;
