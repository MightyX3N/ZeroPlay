//! Test hook: with ZEROPLAY_TEST_PAD_PORT set, the controller thread accepts simple UDP commands
//! on 127.0.0.1:<port> and drives SDL virtual controllers, so end-to-end tests can "hold" a real
//! controller through the same SDL code path. Inert unless the variable is set.
//!
//! Commands: "attach <name> <vendor hex> <product hex> [buttons] [touchpads] [gyro 0|1]",
//! "button <n> <0|1>", "axis <n> <value>", "touch <pad> <0|1> <x> <y>", "gyro <x> <y> <z>", "detach".

use sdl3::sys::joystick::*;
use sdl3::sys::sensor::SDL_SENSOR_GYRO;
use std::ffi::CString;
use std::net::UdpSocket;

pub struct TestPads {
    sock: UdpSocket,
    pads: Vec<(SDL_JoystickID, *mut SDL_Joystick, CString)>,
}

impl TestPads {
    pub fn from_env() -> Option<TestPads> {
        let port: u16 = std::env::var("ZEROPLAY_TEST_PAD_PORT").ok()?.parse().ok()?;
        // Android: the emulator forwards the test's UDP port to the device's network address, not
        // its loopback. Only ever opened when a test sets ZEROPLAY_TEST_PAD_PORT.
        let host = if cfg!(target_os = "android") { "0.0.0.0" } else { "127.0.0.1" };
        let sock = UdpSocket::bind((host, port)).ok()?;
        sock.set_nonblocking(true).ok()?;
        log::warn!("test controller port open on {host}:{port}");
        Some(TestPads { sock, pads: Vec::new() })
    }

    pub fn poll(&mut self) {
        let mut buf = [0u8; 256];
        while let Ok(n) = self.sock.recv(&mut buf) {
            let msg = String::from_utf8_lossy(&buf[..n]).to_string();
            let parts: Vec<&str> = msg.split_whitespace().collect();
            unsafe {
                match parts.as_slice() {
                    ["attach", name, vid, pid, rest @ ..] => {
                        let name = CString::new(name.replace('_', " ")).unwrap_or_default();
                        let nbuttons: u16 = rest.first().and_then(|v| v.parse().ok()).unwrap_or(15);
                        let ntouch: u16 = rest.get(1).and_then(|v| v.parse().ok()).unwrap_or(0);
                        let gyro = rest.get(2) == Some(&"1");
                        let id = attach(&name, u16::from_str_radix(vid, 16).unwrap_or(0), u16::from_str_radix(pid, 16).unwrap_or(0), nbuttons, ntouch, gyro);
                        let joy = SDL_OpenJoystick(id);
                        self.pads.push((id, joy, name));
                    }
                    ["button", b, v] => {
                        if let Some((_, j, _)) = self.pads.last() {
                            SDL_SetJoystickVirtualButton(*j, b.parse().unwrap_or(0), *v == "1");
                        }
                    }
                    ["axis", a, v] => {
                        if let Some((_, j, _)) = self.pads.last() {
                            SDL_SetJoystickVirtualAxis(*j, a.parse().unwrap_or(0), v.parse().unwrap_or(0));
                        }
                    }
                    ["touch", t, down, x, y] => {
                        if let Some((_, j, _)) = self.pads.last() {
                            SDL_SetJoystickVirtualTouchpad(*j, t.parse().unwrap_or(0), 0, *down == "1", x.parse().unwrap_or(0.5), y.parse().unwrap_or(0.5), 1.0);
                        }
                    }
                    ["gyro", x, y, z] => {
                        if let Some((_, j, _)) = self.pads.last() {
                            let d = [x.parse().unwrap_or(0f32), y.parse().unwrap_or(0f32), z.parse().unwrap_or(0f32)];
                            SDL_SendJoystickVirtualSensorData(*j, SDL_SENSOR_GYRO, 0, d.as_ptr(), 3);
                        }
                    }
                    ["detach"] => {
                        if let Some((id, j, _)) = self.pads.pop() {
                            SDL_CloseJoystick(j);
                            SDL_DetachVirtualJoystick(id);
                        }
                    }
                    _ => log::warn!("test controller: unknown command {msg}"),
                }
            }
        }
    }
}

/// Attaches an SDL virtual controller. Shared with the unit tests.
pub(crate) unsafe fn attach(name: &CString, vendor: u16, product: u16, nbuttons: u16, ntouch: u16, gyro: bool) -> SDL_JoystickID {
    unsafe {
        let touchpads: Vec<SDL_VirtualJoystickTouchpadDesc> =
            (0..ntouch).map(|_| SDL_VirtualJoystickTouchpadDesc { nfingers: 1, ..Default::default() }).collect();
        let sensors = [SDL_VirtualJoystickSensorDesc { r#type: SDL_SENSOR_GYRO, rate: 250.0 }];
        let mut desc: SDL_VirtualJoystickDesc = std::mem::zeroed();
        desc.version = std::mem::size_of::<SDL_VirtualJoystickDesc>() as u32;
        desc.r#type = SDL_JoystickType::GAMEPAD.0 as u16;
        desc.vendor_id = vendor;
        desc.product_id = product;
        desc.naxes = 6;
        desc.nbuttons = nbuttons;
        // Like the real Steam Controller (2026): only the first 11 raw buttons are standard gamepad
        // buttons; the rest (paddles, touchpad presses, touch sensors) are read raw.
        if nbuttons > 15 {
            desc.button_mask = 0x7ff;
        }
        desc.ntouchpads = ntouch;
        desc.touchpads = if ntouch > 0 { touchpads.as_ptr() } else { std::ptr::null() };
        desc.nsensors = gyro as u16;
        desc.sensors = if gyro { sensors.as_ptr() } else { std::ptr::null() };
        desc.name = name.as_ptr();
        // SDL copies the description, so the local arrays can go away after this.
        SDL_AttachVirtualJoystick(&desc)
    }
}
