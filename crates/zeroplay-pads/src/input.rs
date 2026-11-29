//! One Xbox controller's state, and the rumble that goes back to it.

use serde::{Deserialize, Serialize};

/// Xbox buttons as bits, in the order the Remote Play input report uses.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Buttons(pub u16);

impl Buttons {
    pub const NEXUS: u16 = 2;
    pub const MENU: u16 = 4;
    pub const VIEW: u16 = 8;
    pub const A: u16 = 16;
    pub const B: u16 = 32;
    pub const X: u16 = 64;
    pub const Y: u16 = 128;
    pub const DPAD_UP: u16 = 256;
    pub const DPAD_DOWN: u16 = 512;
    pub const DPAD_LEFT: u16 = 1024;
    pub const DPAD_RIGHT: u16 = 2048;
    pub const LB: u16 = 4096;
    pub const RB: u16 = 8192;
    pub const LS: u16 = 16384;
    pub const RS: u16 = 32768;

    pub fn set(&mut self, bit: u16, on: bool) {
        if on { self.0 |= bit } else { self.0 &= !bit }
    }
    pub fn has(&self, bit: u16) -> bool {
        self.0 & bit != 0
    }
}

/// One Xbox controller state. Sticks are -1.0..1.0 with up = positive Y; triggers 0.0..1.0.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
pub struct GamepadFrame {
    /// Xbox player slot, 0..3.
    pub index: u8,
    pub buttons: Buttons,
    pub left_x: f32,
    pub left_y: f32,
    pub right_x: f32,
    pub right_y: f32,
    pub left_trigger: f32,
    pub right_trigger: f32,
}

/// Rumble for the controller in one slot.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Vibration {
    pub index: u8,
    /// 0.0..1.0
    pub left_motor: f32,
    pub right_motor: f32,
    pub left_trigger: f32,
    pub right_trigger: f32,
    pub duration_ms: u16,
    pub delay_ms: u16,
    pub repeat: u8,
}
