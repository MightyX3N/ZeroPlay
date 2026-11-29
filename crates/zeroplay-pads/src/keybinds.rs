//! Keybinds: what each control on the controller does on the Xbox.
//!
//! A [`Profile`] maps every input (buttons, stick-top touch, grip touch, touchpad clicks and
//! touches, paddles) to an Xbox button, sets what each touchpad does (stick, D-pad, buttons),
//! and sets up gyro (what it moves, and when it is on). [`Mapper`] turns the raw controller state
//! into an Xbox frame using a profile, and says when to play touchpad haptics.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use crate::input::{Buttons, GamepadFrame};

/// Xbox controller outputs a control can be bound to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, PartialOrd, Ord, Hash)]
pub enum XboxButton {
    A, B, X, Y, LeftBumper, RightBumper, LeftTrigger, RightTrigger, View, Menu, Xbox,
    LeftStick, RightStick, DPadUp, DPadDown, DPadLeft, DPadRight, Nothing,
}

impl XboxButton {
    pub fn bit(self) -> Option<u16> {
        Some(match self {
            Self::A => Buttons::A,
            Self::B => Buttons::B,
            Self::X => Buttons::X,
            Self::Y => Buttons::Y,
            Self::LeftBumper => Buttons::LB,
            Self::RightBumper => Buttons::RB,
            Self::View => Buttons::VIEW,
            Self::Menu => Buttons::MENU,
            Self::Xbox => Buttons::NEXUS,
            Self::LeftStick => Buttons::LS,
            Self::RightStick => Buttons::RS,
            Self::DPadUp => Buttons::DPAD_UP,
            Self::DPadDown => Buttons::DPAD_DOWN,
            Self::DPadLeft => Buttons::DPAD_LEFT,
            Self::DPadRight => Buttons::DPAD_RIGHT,
            _ => return None,
        })
    }
    fn press(self, f: &mut GamepadFrame) {
        match self {
            Self::LeftTrigger => f.left_trigger = 1.0,
            Self::RightTrigger => f.right_trigger = 1.0,
            Self::Nothing => {}
            other => f.buttons.set(other.bit().unwrap_or(0), true),
        }
    }
}

/// Everything on a controller that can be pressed or touched. Buttons are named by position, so a
/// PlayStation Cross, a Switch B and a Steam Controller A are all `South`.
/// Touchpad 1 is the left (Steam) or only (PlayStation) touchpad; touchpad 2 the right one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, PartialOrd, Ord, Hash)]
#[serde(rename_all = "kebab-case")]
pub enum Input {
    South, East, West, North, Back, Guide, Start, LeftStick, RightStick, LeftShoulder, RightShoulder,
    DPadUp, DPadDown, DPadLeft, DPadRight, Misc1,
    LeftPaddle1, RightPaddle1, LeftPaddle2, RightPaddle2,
    Touchpad1Click, Touchpad2Click, Touchpad1Touch, Touchpad2Touch,
    LeftStickTouch, RightStickTouch, LeftGripTouch, RightGripTouch,
    LeftTriggerPull, RightTriggerPull,
}

impl Input {
    pub const ALL: [Input; 30] = [
        Self::South, Self::East, Self::West, Self::North, Self::Back, Self::Guide, Self::Start, Self::LeftStick,
        Self::RightStick, Self::LeftShoulder, Self::RightShoulder, Self::DPadUp, Self::DPadDown, Self::DPadLeft,
        Self::DPadRight, Self::Misc1, Self::LeftPaddle1, Self::RightPaddle1, Self::LeftPaddle2, Self::RightPaddle2,
        Self::Touchpad1Click, Self::Touchpad2Click, Self::Touchpad1Touch, Self::Touchpad2Touch, Self::LeftStickTouch,
        Self::RightStickTouch, Self::LeftGripTouch, Self::RightGripTouch, Self::LeftTriggerPull, Self::RightTriggerPull,
    ];
    fn bit(self) -> u64 {
        1u64 << (self as u32)
    }
    /// What this input does by default.
    pub fn default_binding(self) -> XboxButton {
        match self {
            Self::South => XboxButton::A,
            Self::East => XboxButton::B,
            Self::West => XboxButton::X,
            Self::North => XboxButton::Y,
            Self::Back => XboxButton::View,
            Self::Guide => XboxButton::Xbox,
            Self::Start => XboxButton::Menu,
            Self::LeftStick => XboxButton::LeftStick,
            Self::RightStick => XboxButton::RightStick,
            Self::LeftShoulder => XboxButton::LeftBumper,
            Self::RightShoulder => XboxButton::RightBumper,
            Self::DPadUp => XboxButton::DPadUp,
            Self::DPadDown => XboxButton::DPadDown,
            Self::DPadLeft => XboxButton::DPadLeft,
            Self::DPadRight => XboxButton::DPadRight,
            _ => XboxButton::Nothing,
        }
    }
}

/// Set of pressed inputs.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct InputSet(pub u64);
impl InputSet {
    pub fn set(&mut self, i: Input, on: bool) {
        if on { self.0 |= i.bit() } else { self.0 &= !i.bit() }
    }
    pub fn has(&self, i: Input) -> bool {
        self.0 & i.bit() != 0
    }
    pub fn list(&self) -> Vec<Input> {
        Input::ALL.iter().copied().filter(|i| self.has(*i)).collect()
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
pub struct Touch {
    /// 0..1, left to right.
    pub x: f32,
    /// 0..1, top to bottom.
    pub y: f32,
}

/// Raw controller state, read from SDL.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct RawState {
    pub pressed: InputSet,
    /// Sticks -1..1, up positive. Triggers 0..1.
    pub left_x: f32,
    pub left_y: f32,
    pub right_x: f32,
    pub right_y: f32,
    pub left_trigger: f32,
    pub right_trigger: f32,
    /// Finger on touchpad 1 / 2.
    pub touch: [Option<Touch>; 2],
    /// Gyro in rad/s: [pitch, yaw, roll] (SDL axes).
    pub gyro: Option<[f32; 3]>,
    /// Seconds since the previous state.
    pub dt: f32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Stick {
    Left,
    Right,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum TouchpadMode {
    /// Touchpad does nothing (its click can still be bound in the buttons list).
    Off,
    /// Finger position is the stick position (centre = stick at rest).
    StickPosition,
    /// Swiping moves the stick, like a camera control (the faster the swipe, the further).
    StickSwipe,
    /// Up / down / left / right areas are the D-pad.
    DPad,
    /// Up / down / left / right areas are four buttons of your choice.
    FourButtons,
    /// Left and right halves are two buttons of your choice.
    TwoButtons,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct TouchpadConfig {
    pub mode: TouchpadMode,
    pub stick: Stick,
    /// Stick modes: how strongly the touchpad moves the stick.
    pub sensitivity: f32,
    /// D-pad and button modes: only when the touchpad is pressed down, not just touched.
    pub require_click: bool,
    pub up: XboxButton,
    pub down: XboxButton,
    pub left: XboxButton,
    pub right: XboxButton,
    /// Ticks while moving and a click when pressed, like Steam (Steam Controller).
    pub haptics: bool,
    /// Stick modes: lifts small movements past the game's own stick dead zone (0..0.6).
    pub anti_deadzone: f32,
}

impl Default for TouchpadConfig {
    fn default() -> Self {
        Self {
            mode: TouchpadMode::Off,
            stick: Stick::Right,
            sensitivity: 1.0,
            require_click: true,
            up: XboxButton::DPadUp,
            down: XboxButton::DPadDown,
            left: XboxButton::DPadLeft,
            right: XboxButton::DPadRight,
            haptics: true,
            anti_deadzone: 0.4,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum GyroOutput {
    Off,
    LeftStick,
    RightStick,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case", tag = "when", content = "input")]
pub enum GyroActivation {
    Always,
    /// On while this input is held (e.g. thumb resting on the right stick).
    WhileHeld(Input),
    /// Off while this input is held.
    OffWhileHeld(Input),
    /// Pressing this input turns gyro on and off.
    Toggle(Input),
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct GyroConfig {
    pub output: GyroOutput,
    pub activation: GyroActivation,
    /// Stick deflection per rad/s of turning.
    pub sensitivity: f32,
    pub invert_x: bool,
    pub invert_y: bool,
    /// Jumps over the game's own stick dead zone, 0..0.5 (small gyro movements still register).
    pub anti_deadzone: f32,
}

impl Default for GyroConfig {
    fn default() -> Self {
        Self {
            output: GyroOutput::Off,
            activation: GyroActivation::WhileHeld(Input::RightStickTouch),
            sensitivity: 0.5,
            invert_x: false,
            invert_y: false,
            anti_deadzone: 0.15,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Profile {
    pub name: String,
    /// Bindings that differ from the default ([`Input::default_binding`]).
    pub buttons: BTreeMap<Input, XboxButton>,
    pub touchpads: [TouchpadConfig; 2],
    pub gyro: GyroConfig,
    /// Stick dead zone, 0..0.5.
    pub deadzone: f32,
    pub invert_left_y: bool,
    pub invert_right_y: bool,
    pub swap_sticks: bool,
    /// Touchpad haptic strength in dB (-12..6).
    pub haptic_gain_db: i8,
}

impl Default for Profile {
    fn default() -> Self {
        Self {
            name: "Default".into(),
            buttons: BTreeMap::new(),
            touchpads: [TouchpadConfig::default(), TouchpadConfig::default()],
            gyro: GyroConfig::default(),
            deadzone: 0.1,
            invert_left_y: false,
            invert_right_y: false,
            swap_sticks: false,
            haptic_gain_db: 0,
        }
    }
}

impl Profile {
    /// Starting point for a Steam Controller: left touchpad is a D-pad when pressed, right
    /// touchpad swipes the camera (right stick), with haptics. Clicks do nothing by default.
    pub fn steam_controller() -> Self {
        let mut p = Profile { name: "Steam Controller".into(), ..Default::default() };
        p.touchpads[0].mode = TouchpadMode::DPad;
        p.touchpads[1].mode = TouchpadMode::StickSwipe;
        p.touchpads[1].stick = Stick::Right;
        p
    }

    /// Starting point for PlayStation controllers: touchpad click = View, like Xbox apps do.
    pub fn playstation() -> Self {
        let mut p = Profile { name: "PlayStation".into(), ..Default::default() };
        p.buttons.insert(Input::Touchpad1Click, XboxButton::View);
        p
    }

    pub fn binding(&self, i: Input) -> XboxButton {
        self.buttons.get(&i).copied().unwrap_or_else(|| i.default_binding())
    }

    /// Clamps values that came from a file into their ranges and drops bindings equal to the default.
    pub fn sanitize(&mut self) {
        self.deadzone = self.deadzone.clamp(0.0, 0.5);
        self.gyro.sensitivity = self.gyro.sensitivity.clamp(0.05, 5.0);
        self.gyro.anti_deadzone = self.gyro.anti_deadzone.clamp(0.0, 0.5);
        self.haptic_gain_db = self.haptic_gain_db.clamp(-12, 6);
        for t in self.touchpads.iter_mut() {
            t.sensitivity = t.sensitivity.clamp(0.1, 5.0);
            t.anti_deadzone = t.anti_deadzone.clamp(0.0, 0.6);
        }
        self.buttons.retain(|i, x| *x != i.default_binding());
    }
}

/// A haptic effect to play on a touchpad (0 = touchpad 1, 1 = touchpad 2).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Haptic {
    Tick { pad: u8, gain_db: i8 },
    Click { pad: u8, gain_db: i8 },
}

/// Turns raw controller state into Xbox frames. Keeps the state that needs memory:
/// gyro toggle, swipe speed and haptic distance.
#[derive(Debug, Default, Clone)]
pub struct Mapper {
    gyro_toggled: bool,
    prev_pressed: InputSet,
    prev_touch: [Option<Touch>; 2],
    swipe: [(f32, f32); 2],
    swipe_target: [(f32, f32); 2],
    swipe_from: [Option<Touch>; 2],
    since_move: [f32; 2],
    tick_anchor: [Option<Touch>; 2],
    dir: [Option<usize>; 2],
    pub gyro_active: bool,
}

/// Finger travel (in touchpad widths) between movement ticks.
const TICK_DISTANCE: f32 = 0.07;
/// Haptic strengths in dB on top of the profile's strength. The click matches SteamlessController's
/// trackpad click (+9 dB click command plus a 5 ms pulse); ticks are kept light.
pub const CLICK_DB: i8 = 9;
const RELEASE_DB: i8 = -6;
const MOVE_TICK_DB: i8 = -10;
const AREA_TICK_DB: i8 = -4;
/// Camera swipe, as DS4Windows' "mouse-like joystick" touchpad mode: the stick is pushed fully
/// when the finger moves at about one touchpad width per second (8 touchpad units per 4 ms report
/// on a 1920-wide DualShock 4 touchpad), and stops when the finger stops.
const SWIPE_FULL_SPEED: f32 = 1.0;
/// Movement smaller than this (touchpad widths) is sensor jitter, not a swipe.
const SWIPE_JITTER: f32 = 0.004;
/// No new position for this long = the finger stopped.
const SWIPE_STILL_SECS: f32 = 0.04;
/// Below this share of full speed the stick ramps up from 0 to the dead zone fix instead of
/// jumping to it (like Steam's Enhance Small Movement Precision below 100).
const SWIPE_RAMP: f32 = 0.06;
/// Stick position: centre zone and the distance from the centre that is full stick (0..1).
const POSITION_CENTRE: f32 = 0.08;
const POSITION_FULL: f32 = 0.85;

fn apply_deadzone(x: f32, y: f32, dz: f32) -> (f32, f32) {
    let m = (x * x + y * y).sqrt();
    if m < dz || m == 0.0 {
        (0.0, 0.0)
    } else {
        // Rescale so movement starts at the edge of the dead zone. Not limited to a circle:
        // like a real Xbox stick, the corners still reach full on both axes.
        let s = ((m - dz) / (1.0 - dz)) / m;
        ((x * s).clamp(-1.0, 1.0), (y * s).clamp(-1.0, 1.0))
    }
}

fn anti_deadzone(v: f32, adz: f32) -> f32 {
    if v.abs() < 1e-4 { 0.0 } else { v.signum() * (adz + (1.0 - adz) * v.abs().min(1.0)) }
}

fn add_stick(f: &mut GamepadFrame, stick: Stick, x: f32, y: f32) {
    match stick {
        Stick::Left => {
            f.left_x = (f.left_x + x).clamp(-1.0, 1.0);
            f.left_y = (f.left_y + y).clamp(-1.0, 1.0);
        }
        Stick::Right => {
            f.right_x = (f.right_x + x).clamp(-1.0, 1.0);
            f.right_y = (f.right_y + y).clamp(-1.0, 1.0);
        }
    }
}

/// Which of up/down/left/right (0..3) a touch point is in, or None near the centre. Staying in
/// the current area until the finger is clearly in another one.
fn direction(t: Touch, current: Option<usize>) -> Option<usize> {
    let (dx, dy) = (t.x - 0.5, 0.5 - t.y);
    let r = (dx * dx + dy * dy).sqrt();
    let centre = if current.is_some() { 0.16 } else { 0.2 };
    if r < centre {
        return None;
    }
    let raw = if dy.abs() > dx.abs() { if dy > 0.0 { 0 } else { 1 } } else if dx < 0.0 { 2 } else { 3 };
    match current {
        Some(c) if c != raw && (dy.abs() - dx.abs()).abs() < 0.06 => Some(c),
        _ => Some(raw),
    }
}

/// A stick output of length `out` (0..1) in the direction of (dx, dy), lifted past the game's dead
/// zone by `adz`. Like a real stick, corners still reach full on both axes.
fn radial_out(dx: f32, dy: f32, out: f32, adz: f32) -> (f32, f32) {
    let m = (dx * dx + dy * dy).sqrt();
    if out <= 1e-4 || m <= 1e-6 {
        return (0.0, 0.0);
    }
    let len = adz + (1.0 - adz) * out.min(1.0);
    // Stretch towards the square so diagonals reach full like on an Xbox stick.
    let (ux, uy) = (dx / m, dy / m);
    let stretch = 1.0 / ux.abs().max(uy.abs()).max(1e-6);
    let k = (len * stretch.min(1.0 + (stretch - 1.0) * len)).max(len);
    ((ux * k).clamp(-1.0, 1.0), (uy * k).clamp(-1.0, 1.0))
}

impl Mapper {
    /// Inputs pressed in the last mapped state (touch and full trigger pulls included).
    pub fn pressed(&self) -> InputSet {
        self.prev_pressed
    }

    /// Camera swipe, as Steam's "As Joystick" trackpad behaviour: the speed of the finger becomes
    /// the stick, so the camera follows the finger and stops as soon as the finger stops or lifts.
    /// Slow movements start at the game dead zone fix (Steam's "Minimum Joystick Output") but very
    /// slow ones ramp up to it smoothly (Steam's "Enhance Small Movement Precision"), so aiming
    /// doesn't jump.
    fn swipe(&mut self, pad: usize, touch: Option<Touch>, dt: f32, cfg: &TouchpadConfig) -> (f32, f32) {
        let full = SWIPE_FULL_SPEED / cfg.sensitivity.max(0.05);
        let Some(t) = touch else {
            self.swipe[pad] = (0.0, 0.0);
            self.swipe_target[pad] = (0.0, 0.0);
            self.swipe_from[pad] = None;
            return (0.0, 0.0);
        };
        self.since_move[pad] += dt;
        match self.swipe_from[pad] {
            None => {
                self.swipe_from[pad] = Some(t);
                self.since_move[pad] = 0.0;
            }
            Some(from) => {
                let (ddx, ddy) = (t.x - from.x, from.y - t.y);
                if (ddx * ddx + ddy * ddy).sqrt() >= SWIPE_JITTER {
                    let secs = self.since_move[pad].max(0.002);
                    self.swipe_target[pad] = (ddx / secs, ddy / secs);
                    self.swipe_from[pad] = Some(t);
                    self.since_move[pad] = 0.0;
                } else if self.since_move[pad] > SWIPE_STILL_SECS {
                    self.swipe_target[pad] = (0.0, 0.0);
                }
            }
        }
        // Smooth a little between touch reports.
        let a = 1.0 - (-dt / 0.010).exp();
        let (tx, ty) = self.swipe_target[pad];
        let s = &mut self.swipe[pad];
        s.0 += (tx - s.0) * a;
        s.1 += (ty - s.1) * a;
        let (sx, sy) = self.swipe[pad];
        let r = ((sx * sx + sy * sy).sqrt() / full).min(1.0);
        if r < 0.01 {
            return (0.0, 0.0);
        }
        let adz = cfg.anti_deadzone;
        let len = if r < SWIPE_RAMP { adz * r / SWIPE_RAMP } else { adz + (1.0 - adz) * (r - SWIPE_RAMP) / (1.0 - SWIPE_RAMP) };
        radial_out(sx, sy, len, 0.0)
    }

    pub fn map(&mut self, raw: &RawState, p: &Profile, haptics_supported: bool) -> (GamepadFrame, Vec<Haptic>) {
        let mut f = GamepadFrame::default();
        let mut haptics = Vec::new();

        // Sticks and triggers.
        let (lx, ly) = apply_deadzone(raw.left_x, raw.left_y, p.deadzone);
        let (rx, ry) = apply_deadzone(raw.right_x, raw.right_y, p.deadzone);
        f.left_x = lx;
        f.left_y = if p.invert_left_y { -ly } else { ly };
        f.right_x = rx;
        f.right_y = if p.invert_right_y { -ry } else { ry };
        if p.swap_sticks {
            std::mem::swap(&mut f.left_x, &mut f.right_x);
            std::mem::swap(&mut f.left_y, &mut f.right_y);
        }
        f.left_trigger = raw.left_trigger;
        f.right_trigger = raw.right_trigger;

        // Buttons and other bindable inputs.
        let mut pressed = raw.pressed;
        pressed.set(Input::LeftTriggerPull, raw.left_trigger > 0.95);
        pressed.set(Input::RightTriggerPull, raw.right_trigger > 0.95);
        pressed.set(Input::Touchpad1Touch, raw.touch[0].is_some());
        pressed.set(Input::Touchpad2Touch, raw.touch[1].is_some());
        for i in pressed.list() {
            p.binding(i).press(&mut f);
        }

        // Touchpads.
        for pad in 0..2 {
            let cfg = &p.touchpads[pad];
            let click_input = if pad == 0 { Input::Touchpad1Click } else { Input::Touchpad2Click };
            let clicked = pressed.has(click_input);
            let was_clicked = self.prev_pressed.has(click_input);
            let touch = raw.touch[pad];
            let pad_u8 = pad as u8;
            let gain = p.haptic_gain_db;

            // Which area the finger is in (D-pad / button modes), with a little hysteresis so a
            // finger resting on a border doesn't flip between two directions.
            let dir = touch.and_then(|t| direction(t, self.dir[pad]));
            let dir_changed = dir.is_some() && self.dir[pad].is_some() && dir != self.dir[pad];
            self.dir[pad] = dir;

            // Haptics, like Steam: a strong click when the touchpad is pressed down and a light one
            // when let go; ticks while the finger travels in stick modes and when it slides into
            // another area in D-pad / button modes. Measured from the last tick's spot, so a
            // finger held still (with the sensor's small jitter) never ticks.
            if haptics_supported && cfg.haptics {
                if clicked && !was_clicked {
                    haptics.push(Haptic::Click { pad: pad_u8, gain_db: gain.saturating_add(CLICK_DB) });
                } else if !clicked && was_clicked {
                    haptics.push(Haptic::Tick { pad: pad_u8, gain_db: gain.saturating_add(RELEASE_DB) });
                }
                match touch {
                    Some(t) => {
                        let anchor = *self.tick_anchor[pad].get_or_insert(t);
                        if matches!(cfg.mode, TouchpadMode::StickPosition | TouchpadMode::StickSwipe) {
                            if ((t.x - anchor.x).powi(2) + (t.y - anchor.y).powi(2)).sqrt() >= TICK_DISTANCE {
                                self.tick_anchor[pad] = Some(t);
                                haptics.push(Haptic::Tick { pad: pad_u8, gain_db: gain.saturating_add(MOVE_TICK_DB) });
                            }
                        }
                        if dir_changed && matches!(cfg.mode, TouchpadMode::DPad | TouchpadMode::FourButtons) {
                            haptics.push(Haptic::Tick { pad: pad_u8, gain_db: gain.saturating_add(AREA_TICK_DB) });
                        }
                    }
                    None => self.tick_anchor[pad] = None,
                }
            }

            match cfg.mode {
                TouchpadMode::Off => {}
                TouchpadMode::StickPosition => {
                    if let Some(t) = touch {
                        // Centre of the touchpad = stick at rest. A small centre zone keeps a resting
                        // thumb still, the stick reaches full a bit before the edge (edges are hard
                        // to reach), and the game dead zone fix makes small movements count.
                        let (dx, dy) = ((t.x - 0.5) * 2.0, (0.5 - t.y) * 2.0);
                        let m = (dx * dx + dy * dy).sqrt();
                        let out = if m < POSITION_CENTRE {
                            0.0
                        } else {
                            ((m - POSITION_CENTRE) / (POSITION_FULL - POSITION_CENTRE) * cfg.sensitivity).min(1.0)
                        };
                        let (x, y) = radial_out(dx, dy, out, cfg.anti_deadzone);
                        add_stick(&mut f, cfg.stick, x, y);
                    }
                }
                TouchpadMode::StickSwipe => {
                    let (x, y) = self.swipe(pad, touch, raw.dt, cfg);
                    add_stick(&mut f, cfg.stick, x, y);
                }
                TouchpadMode::DPad | TouchpadMode::FourButtons => {
                    if let Some(d) = dir {
                        if !cfg.require_click || clicked {
                            let b = if cfg.mode == TouchpadMode::DPad {
                                [XboxButton::DPadUp, XboxButton::DPadDown, XboxButton::DPadLeft, XboxButton::DPadRight][d]
                            } else {
                                [cfg.up, cfg.down, cfg.left, cfg.right][d]
                            };
                            b.press(&mut f);
                        }
                    }
                }
                TouchpadMode::TwoButtons => {
                    if let Some(t) = touch {
                        if !cfg.require_click || clicked {
                            if t.x < 0.5 { cfg.left.press(&mut f) } else { cfg.right.press(&mut f) }
                        }
                    }
                }
            }
            self.prev_touch[pad] = touch;
        }

        // Gyro.
        let on = match p.gyro.activation {
            GyroActivation::Always => true,
            GyroActivation::WhileHeld(i) => pressed.has(i),
            GyroActivation::OffWhileHeld(i) => !pressed.has(i),
            GyroActivation::Toggle(i) => {
                if pressed.has(i) && !self.prev_pressed.has(i) {
                    self.gyro_toggled = !self.gyro_toggled;
                }
                self.gyro_toggled
            }
        };
        self.gyro_active = on && p.gyro.output != GyroOutput::Off && raw.gyro.is_some();
        if self.gyro_active {
            let g = raw.gyro.unwrap_or_default();
            // Turning right (yaw, negative in SDL) → stick right; tilting the front up (pitch) → stick up.
            let mut x = -g[1] * p.gyro.sensitivity;
            let mut y = g[0] * p.gyro.sensitivity;
            if p.gyro.invert_x { x = -x }
            if p.gyro.invert_y { y = -y }
            // Ignore sensor noise when holding still.
            if (g[0] * g[0] + g[1] * g[1]).sqrt() < 0.02 {
                x = 0.0;
                y = 0.0;
            }
            let x = anti_deadzone(x.clamp(-1.0, 1.0), p.gyro.anti_deadzone);
            let y = anti_deadzone(y.clamp(-1.0, 1.0), p.gyro.anti_deadzone);
            let stick = if p.gyro.output == GyroOutput::LeftStick { Stick::Left } else { Stick::Right };
            add_stick(&mut f, stick, x, y);
        }

        self.prev_pressed = pressed;
        (f, haptics)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn raw() -> RawState {
        RawState { dt: 0.004, ..Default::default() }
    }

    #[test]
    fn default_bindings_by_position() {
        let p = Profile::default();
        let mut m = Mapper::default();
        let mut r = raw();
        r.pressed.set(Input::South, true);
        r.pressed.set(Input::Start, true);
        let (f, _) = m.map(&r, &p, false);
        assert!(f.buttons.has(Buttons::A) && f.buttons.has(Buttons::MENU));
        assert_eq!(p.binding(Input::LeftPaddle1), XboxButton::Nothing);
    }

    #[test]
    fn any_input_can_be_rebound_including_touch() {
        let mut p = Profile::default();
        p.buttons.insert(Input::LeftStickTouch, XboxButton::Y);
        p.buttons.insert(Input::LeftPaddle1, XboxButton::RightTrigger);
        p.buttons.insert(Input::South, XboxButton::Nothing);
        let mut m = Mapper::default();
        let mut r = raw();
        r.pressed.set(Input::LeftStickTouch, true);
        r.pressed.set(Input::LeftPaddle1, true);
        r.pressed.set(Input::South, true);
        let (f, _) = m.map(&r, &p, false);
        assert!(f.buttons.has(Buttons::Y));
        assert!(!f.buttons.has(Buttons::A), "unbound button does nothing");
        assert_eq!(f.right_trigger, 1.0);
    }

    #[test]
    fn gyro_while_holding_right_stick_touch() {
        let mut p = Profile::default();
        p.gyro.output = GyroOutput::RightStick;
        p.gyro.activation = GyroActivation::WhileHeld(Input::RightStickTouch);
        p.gyro.anti_deadzone = 0.0;
        let mut m = Mapper::default();
        let mut r = raw();
        r.gyro = Some([0.0, -1.0, 0.0]); // turning right at 1 rad/s
        let (f, _) = m.map(&r, &p, false);
        assert_eq!(f.right_x, 0.0, "off without the thumb on the stick");
        r.pressed.set(Input::RightStickTouch, true);
        let (f, _) = m.map(&r, &p, false);
        assert!((f.right_x - 0.5).abs() < 1e-5, "{}", f.right_x);
        assert!(m.gyro_active);
    }

    #[test]
    fn gyro_toggle_with_any_button_and_always() {
        let mut p = Profile::default();
        p.gyro.output = GyroOutput::LeftStick;
        p.gyro.activation = GyroActivation::Toggle(Input::RightPaddle1);
        let mut m = Mapper::default();
        let mut r = raw();
        r.gyro = Some([1.0, 0.0, 0.0]);
        assert_eq!(m.map(&r, &p, false).0.left_y, 0.0);
        r.pressed.set(Input::RightPaddle1, true);
        assert!(m.map(&r, &p, false).0.left_y > 0.4); // pressed → on
        r.pressed.set(Input::RightPaddle1, false);
        assert!(m.map(&r, &p, false).0.left_y > 0.4); // stays on after release
        r.pressed.set(Input::RightPaddle1, true);
        assert_eq!(m.map(&r, &p, false).0.left_y, 0.0); // pressed again → off
        p.gyro.activation = GyroActivation::Always;
        assert!(m.map(&r, &p, false).0.left_y > 0.4);
        p.gyro.activation = GyroActivation::OffWhileHeld(Input::RightPaddle1);
        assert_eq!(m.map(&r, &p, false).0.left_y, 0.0);
    }

    #[test]
    fn gyro_anti_deadzone_lifts_small_movement() {
        let mut p = Profile::default();
        p.gyro.output = GyroOutput::RightStick;
        p.gyro.activation = GyroActivation::Always;
        p.gyro.anti_deadzone = 0.2;
        let mut m = Mapper::default();
        let mut r = raw();
        r.gyro = Some([0.0, -0.1, 0.0]);
        let (f, _) = m.map(&r, &p, false);
        assert!(f.right_x > 0.2, "small turn must get past the game's dead zone: {}", f.right_x);
        r.gyro = Some([0.0, 0.005, 0.0]);
        assert_eq!(m.map(&r, &p, false).0.right_x, 0.0, "noise while still is ignored");
    }

    #[test]
    fn touchpad_dpad_needs_click_and_ticks_between_directions() {
        let mut p = Profile::default();
        p.touchpads[0].mode = TouchpadMode::DPad;
        let mut m = Mapper::default();
        let mut r = raw();
        r.touch[0] = Some(Touch { x: 0.5, y: 0.05 });
        let (f, h) = m.map(&r, &p, true);
        assert!(!f.buttons.has(Buttons::DPAD_UP), "touch alone does nothing when a click is required");
        assert!(h.is_empty());
        r.pressed.set(Input::Touchpad1Click, true);
        let (f, h) = m.map(&r, &p, true);
        assert!(f.buttons.has(Buttons::DPAD_UP));
        assert_eq!(h, vec![Haptic::Click { pad: 0, gain_db: CLICK_DB }], "a strong click is felt when pressing down");
        r.touch[0] = Some(Touch { x: 0.95, y: 0.5 });
        let (f, h) = m.map(&r, &p, true);
        assert!(f.buttons.has(Buttons::DPAD_RIGHT));
        assert!(matches!(h[..], [Haptic::Tick { pad: 0, .. }]), "a tick when sliding to another direction");
        r.pressed.set(Input::Touchpad1Click, false);
        assert!(matches!(m.map(&r, &p, true).1[..], [Haptic::Tick { pad: 0, .. }]), "a light click when letting go");
        // No haptics when the profile turns them off, or the controller has none.
        p.touchpads[0].haptics = false;
        r.pressed.set(Input::Touchpad1Click, true);
        assert!(m.map(&r, &p, true).1.is_empty());
        p.touchpads[0].haptics = true;
        r.pressed.set(Input::Touchpad1Click, false);
        m.map(&r, &p, false);
        r.pressed.set(Input::Touchpad1Click, true);
        assert!(m.map(&r, &p, false).1.is_empty());
    }

    /// A thumb held still still wobbles a little on the sensor: no ticks, no movement.
    #[test]
    fn resting_finger_does_not_buzz_or_move() {
        let mut p = Profile::default();
        let mut r = raw();
        for mode in [TouchpadMode::StickSwipe, TouchpadMode::StickPosition, TouchpadMode::DPad] {
            p.touchpads[1].mode = mode;
            let mut m = Mapper::default();
            let mut haptics = 0;
            let mut max_x = 0.0f32;
            for i in 0..500 {
                // Sensor jitter (±0.15 % of the pad, 100 raw units) around a spot on the diagonal
                // border between "up" and "right".
                let j = if i % 2 == 0 { 0.0015 } else { -0.0015 };
                r.touch[1] = Some(Touch { x: 0.75 + j, y: 0.25 - j * 0.5 });
                let (f, h) = m.map(&r, &p, true);
                haptics += h.len();
                if i > 10 && mode == TouchpadMode::StickSwipe {
                    max_x = max_x.max(f.right_x.abs());
                }
            }
            assert_eq!(haptics, 0, "{mode:?}: resting finger must not vibrate");
            assert_eq!(max_x, 0.0, "{mode:?}: resting finger must not turn the camera");
        }
    }

    #[test]
    fn touchpad_swipe_moves_stick_and_stops_on_lift() {
        let mut p = Profile::default();
        p.touchpads[1].mode = TouchpadMode::StickSwipe;
        p.touchpads[1].stick = Stick::Right;
        let mut m = Mapper::default();
        let mut r = raw();
        // A normal swipe, half a touchpad width per second: the camera turns at more than half speed.
        let mut ticks = 0;
        let mut x = 0.2;
        for i in 0..100 {
            x += 0.5 * r.dt;
            r.touch[1] = Some(Touch { x, y: 0.5 });
            let (f, h) = m.map(&r, &p, true);
            ticks += h.len();
            if i > 10 {
                assert!(f.right_x > 0.6, "swiping right turns right: {}", f.right_x);
                assert!(f.right_y.abs() < 0.05);
            }
        }
        assert!(ticks >= 2, "ticks while swiping, like Steam");
        // A slow swipe still turns (past the game's dead zone).
        for _ in 0..50 {
            x -= 0.15 * r.dt;
            r.touch[1] = Some(Touch { x, y: 0.5 });
            m.map(&r, &p, true);
        }
        let slow = m.map(&r, &p, true).0.right_x;
        assert!(slow < -0.4, "slow swipe still moves: {slow}");
        // Finger stays down but stops moving → stick returns to centre quickly.
        for _ in 0..15 {
            m.map(&r, &p, true);
        }
        assert_eq!(m.map(&r, &p, true).0.right_x, 0.0, "holding still stops turning");
        // Touch reports only every 8 ms while we read every 2 ms: a steady turn, no dropouts.
        r.dt = 0.002;
        let mut min_after_start = 1.0f32;
        for i in 0..80 {
            if i % 4 == 0 {
                x += 0.006;
                r.touch[1] = Some(Touch { x, y: 0.5 });
            }
            let rx = m.map(&r, &p, true).0.right_x;
            if i > 20 {
                min_after_start = min_after_start.min(rx);
            }
        }
        assert!(min_after_start > 0.6, "no dropouts between touch reports: {min_after_start}");
        r.touch[1] = None;
        assert_eq!(m.map(&r, &p, true).0.right_x, 0.0, "lifting the finger stops at once");
    }

    #[test]
    fn quick_swipe_stops_when_finger_lifts_and_very_slow_ramps() {
        let mut p = Profile::default();
        p.touchpads[1].mode = TouchpadMode::StickSwipe;
        let mut m = Mapper::default();
        let mut r = raw();
        let mut x = 0.1;
        for _ in 0..25 {
            x += 1.5 * r.dt; // a quick flick: full stick while moving
            r.touch[1] = Some(Touch { x, y: 0.5 });
            assert!(m.map(&r, &p, false).0.right_x >= 0.0);
        }
        assert!(m.map(&r, &p, false).0.right_x > 0.95);
        r.touch[1] = None;
        assert_eq!(m.map(&r, &p, false).0.right_x, 0.0, "no rolling on after lifting");
        // Very slow movement (just above jitter) gives a small output, not a jump to 40 %.
        let mut m = Mapper::default();
        r.dt = 0.004;
        let mut outs = vec![];
        for i in 0..400 {
            if i % 25 == 0 {
                x += 0.0045; // about 0.045 pad widths per second
            }
            r.touch[1] = Some(Touch { x, y: 0.5 });
            outs.push(m.map(&r, &p, false).0.right_x);
        }
        let max = outs.iter().cloned().fold(0.0f32, f32::max);
        assert!(max > 0.05 && max < 0.38, "very slow aim ramps smoothly: {max}");
    }

    #[test]
    fn touchpad_position_and_two_buttons() {
        let mut p = Profile::default();
        p.touchpads[0].mode = TouchpadMode::StickPosition;
        p.touchpads[0].stick = Stick::Left;
        let mut m = Mapper::default();
        let mut r = raw();
        r.touch[0] = Some(Touch { x: 0.5, y: 0.5 });
        assert_eq!(m.map(&r, &p, false).0.left_x, 0.0, "centre is rest");
        // A little right of centre already moves past the game's dead zone (no edge needed).
        r.touch[0] = Some(Touch { x: 0.6, y: 0.5 });
        let small = m.map(&r, &p, false).0.left_x;
        assert!(small > 0.4 && small < 0.6, "small move counts: {small}");
        r.touch[0] = Some(Touch { x: 0.95, y: 0.5 });
        assert!(m.map(&r, &p, false).0.left_x > 0.99, "full before the very edge");
        r.touch[0] = Some(Touch { x: 1.0, y: 0.0 });
        let (f, _) = m.map(&r, &p, false);
        assert!(f.left_x > 0.99 && f.left_y > 0.99, "corner reaches full on both axes: {} {}", f.left_x, f.left_y);
        p.touchpads[0].mode = TouchpadMode::TwoButtons;
        p.touchpads[0].require_click = false;
        p.touchpads[0].left = XboxButton::View;
        p.touchpads[0].right = XboxButton::Menu;
        r.touch[0] = Some(Touch { x: 0.2, y: 0.5 });
        assert!(m.map(&r, &p, false).0.buttons.has(Buttons::VIEW));
        r.touch[0] = Some(Touch { x: 0.8, y: 0.5 });
        assert!(m.map(&r, &p, false).0.buttons.has(Buttons::MENU));
    }

    #[test]
    fn sticks_deadzone_invert_swap() {
        let mut p = Profile::default();
        let mut m = Mapper::default();
        let mut r = raw();
        r.left_x = 0.05;
        assert_eq!(m.map(&r, &p, false).0.left_x, 0.0);
        r.left_x = 1.0;
        r.left_y = 1.0;
        let (f, _) = m.map(&r, &p, false);
        assert_eq!((f.left_x, f.left_y), (1.0, 1.0), "corners reach full");
        p.invert_left_y = true;
        p.swap_sticks = true;
        let (f, _) = m.map(&r, &p, false);
        assert_eq!((f.right_x, f.right_y, f.left_x), (1.0, -1.0, 0.0));
    }

    #[test]
    fn profile_json_round_trip_and_defaults() {
        let p = Profile::steam_controller();
        let s = serde_json::to_string(&p).unwrap();
        let back: Profile = serde_json::from_str(&s).unwrap();
        assert_eq!(back, p);
        // Old or partial files still load.
        let partial: Profile = serde_json::from_str(r#"{"name":"Old","deadzone":0.2}"#).unwrap();
        assert_eq!(partial.binding(Input::South), XboxButton::A);
        assert_eq!(Profile::playstation().binding(Input::Touchpad1Click), XboxButton::View);
        assert_eq!(Profile::steam_controller().binding(Input::Touchpad1Click), XboxButton::Nothing);
        let g: GyroConfig = serde_json::from_str(r#"{"output":"right-stick","activation":{"when":"toggle","input":"right-paddle1"}}"#).unwrap();
        assert_eq!(g.activation, GyroActivation::Toggle(Input::RightPaddle1));
    }
}
