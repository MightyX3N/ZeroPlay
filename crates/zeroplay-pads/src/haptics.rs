//! Touchpad haptics for the Steam Controller (2026), like Steam plays them: a click when a
//! touchpad is pressed down and small ticks while the finger moves. Without these, pressing a
//! touchpad feels the same as touching it.
//!
//! SDL's driver for this controller (SDL_hidapi_steam_triton.c) only sends rumble, so this
//! opens the same HID device and sends the trackpad haptics itself, the same way
//! SteamlessController (MIT) does it on this controller:
//! - haptic command output report `[0x82, side (0 left, 1 right), command (1 tick, 2 click), gain dB]`
//! - for a click, also a haptic pulse feature report (command 0x8F: pad, 5000 µs on, 0 off,
//!   1 repeat, +40 dB, high priority), which is what makes a press feel like a real click.

use crate::keybinds::Haptic;
use sdl3::gamepad::Gamepad;
use std::ffi::CString;
use std::time::{Duration, Instant};

const REPORT_HAPTIC_COMMAND: u8 = 0x82;
const CMD_TICK: u8 = 1;
const CMD_CLICK: u8 = 2;
const FEATURE_REPORT_ID: u8 = 0x01;
const FEATURE_TRIGGER_HAPTIC_PULSE: u8 = 0x8F;
const CLICK_PULSE_US: u16 = 5000;
const CLICK_PULSE_GAIN_DB: i16 = 40;

/// The output report for one haptic effect. Touchpad 1 = left (side 0), touchpad 2 = right (side 1).
pub fn report(h: Haptic) -> [u8; 4] {
    let (pad, cmd, gain) = match h {
        Haptic::Tick { pad, gain_db } => (pad, CMD_TICK, gain_db),
        Haptic::Click { pad, gain_db } => (pad, CMD_CLICK, gain_db),
    };
    [REPORT_HAPTIC_COMMAND, pad.min(1), cmd, gain.clamp(-48, 12) as u8]
}

/// The 64-byte feature report with the extra pulse played with a click. Weaker when the
/// strength setting is turned down.
pub fn click_pulse(pad: u8, gain_db: i8) -> [u8; 64] {
    let mut b = [0u8; 64];
    b[0] = FEATURE_REPORT_ID;
    b[1] = FEATURE_TRIGGER_HAPTIC_PULSE;
    b[2] = 10;
    b[3] = pad.min(1);
    b[4..6].copy_from_slice(&CLICK_PULSE_US.to_le_bytes());
    b[6..8].copy_from_slice(&0u16.to_le_bytes());
    b[8..10].copy_from_slice(&1u16.to_le_bytes());
    // gain_db here is the whole click gain (+9 at the default strength); move the pulse with it.
    let g = (CLICK_PULSE_GAIN_DB + (gain_db as i16 - 9)).clamp(0, 50);
    b[10..12].copy_from_slice(&g.to_le_bytes());
    b[12] = 1; // high priority
    b
}

pub struct Haptics {
    dev: *mut sdl3::sys::hidapi::SDL_hid_device,
    last: [Instant; 2],
    failed: u32,
}

// The device handle is only used from the controller thread.
unsafe impl Send for Haptics {}

impl Haptics {
    /// Opens the controller's HID device for writing, next to SDL's own handle.
    pub fn open(pad: &Gamepad) -> Option<Haptics> {
        let path = pad.path()?;
        let c = CString::new(path.clone()).ok()?;
        unsafe {
            sdl3::sys::hidapi::SDL_hid_init();
            let dev = sdl3::sys::hidapi::SDL_hid_open_path(c.as_ptr());
            if dev.is_null() {
                log::warn!("touchpad haptics: could not open {path}: {}", sdl3::get_error());
                return None;
            }
            let start = Instant::now() - Duration::from_secs(1);
            Some(Haptics { dev, last: [start, start], failed: 0 })
        }
    }

    pub fn play(&mut self, h: Haptic) {
        let (pad, click) = match h {
            Haptic::Tick { pad, .. } => (pad as usize, false),
            Haptic::Click { pad, .. } => (pad as usize, true),
        };
        // Ticks no faster than every 15 ms per side, so fast swipes don't turn into a buzz.
        if !click && self.last[pad.min(1)].elapsed() < Duration::from_millis(15) {
            return;
        }
        self.last[pad.min(1)] = Instant::now();
        let r = report(h);
        let mut rc = unsafe { sdl3::sys::hidapi::SDL_hid_write(self.dev, r.as_ptr(), r.len()) };
        if let Haptic::Click { pad, gain_db } = h {
            let f = click_pulse(pad, gain_db);
            let rc2 = unsafe { sdl3::sys::hidapi::SDL_hid_send_feature_report(self.dev, f.as_ptr(), f.len()) };
            rc = rc.min(rc2);
        }
        if rc < 0 {
            self.failed += 1;
            if self.failed == 1 || self.failed % 100 == 0 {
                log::warn!("touchpad haptics: write failed ({} times): {}", self.failed, sdl3::get_error());
            }
        }
    }
}

impl Drop for Haptics {
    fn drop(&mut self) {
        unsafe {
            sdl3::sys::hidapi::SDL_hid_close(self.dev);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_match_steamlesscontroller() {
        // Left click at default strength: SteamlessController's [0x82, 0x00, 2, +9].
        assert_eq!(report(Haptic::Click { pad: 0, gain_db: 9 }), [0x82, 0, 2, 9]);
        assert_eq!(report(Haptic::Tick { pad: 1, gain_db: -6 }), [0x82, 1, 1, 0xfa]);
        assert_eq!(report(Haptic::Click { pad: 1, gain_db: 40 }), [0x82, 1, 2, 12]);
        let f = click_pulse(1, 9);
        assert_eq!(&f[..13], &[0x01, 0x8F, 10, 1, 0x88, 0x13, 0, 0, 1, 0, 40, 0, 1]);
        assert_eq!(f.len(), 64);
    }
}
