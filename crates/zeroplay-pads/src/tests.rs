//! Uses SDL's virtual joystick to act as a real controller: plug in, press buttons,
//! move sticks, unplug — and checks the Xbox frames that come out.

use super::*;
use sdl3::sys::joystick::*;
use std::sync::{Arc, Mutex};
use crate::input::Buttons;

/// SDL runs once per process: tests that start the controller thread take turns.
static SDL_LOCK: Mutex<()> = Mutex::new(());

struct Virtual {
    id: SDL_JoystickID,
    joy: *mut SDL_Joystick,
}

impl Virtual {
    fn attach(name: &std::ffi::CStr, vendor: u16, product: u16) -> Virtual {
        unsafe {
            let mut desc: SDL_VirtualJoystickDesc = std::mem::zeroed();
            desc.version = std::mem::size_of::<SDL_VirtualJoystickDesc>() as u32;
            desc.r#type = SDL_JoystickType::GAMEPAD.0 as u16;
            desc.vendor_id = vendor;
            desc.product_id = product;
            desc.naxes = 6;
            desc.nbuttons = 15;
            desc.name = name.as_ptr();
            let id = SDL_AttachVirtualJoystick(&desc);
            assert!(id.0 != 0, "attach failed");
            let joy = SDL_OpenJoystick(id);
            assert!(!joy.is_null());
            Virtual { id, joy }
        }
    }
    fn button(&self, b: i32, down: bool) {
        unsafe { assert!(SDL_SetJoystickVirtualButton(self.joy, b, down)) }
    }
    fn axis(&self, a: i32, v: i16) {
        unsafe { assert!(SDL_SetJoystickVirtualAxis(self.joy, a, v)) }
    }
    fn detach(self) {
        unsafe {
            SDL_CloseJoystick(self.joy);
            SDL_DetachVirtualJoystick(self.id);
        }
    }
}

fn wait<T>(events: &Arc<Mutex<Vec<PadEvent>>>, what: &str, f: impl Fn(&PadEvent) -> Option<T>) -> T {
    let end = Instant::now() + Duration::from_secs(5);
    while Instant::now() < end {
        if let Some(t) = events.lock().unwrap().iter().rev().find_map(&f) {
            return t;
        }
        thread::sleep(Duration::from_millis(10));
    }
    panic!("timed out waiting for {what}; events: {:#?}", events.lock().unwrap());
}

#[test]
fn virtual_controller_end_to_end() {
    let _sdl = SDL_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let events = Arc::new(Mutex::new(Vec::<PadEvent>::new()));
    let ev2 = events.clone();
    let pads = Pads::start(move |e| ev2.lock().unwrap().push(e)).expect("start");

    // Plug in two controllers: they become player 1 and player 2 in that order.
    let a = Virtual::attach(c"Test Pad A", 0x054c, 0x0ce6);
    let slot_a = wait(&events, "pad A listed", |e| match e {
        PadEvent::List { pads, .. } => pads.iter().find(|p| p.name.contains("Test Pad A")).and_then(|p| p.slot),
        _ => None,
    });
    assert_eq!(slot_a, 0);
    let b = Virtual::attach(c"Test Pad B", 0x057e, 0x2009);
    let slot_b = wait(&events, "pad B listed", |e| match e {
        PadEvent::List { pads, .. } => pads.iter().find(|p| p.name.contains("Test Pad B")).and_then(|p| p.slot),
        _ => None,
    });
    assert_eq!(slot_b, 1);

    // Press south (A) and push the left stick fully right and down on pad A.
    a.button(SDL_GAMEPAD_BUTTON_SOUTH_RAW, true);
    a.axis(0, 32767);
    a.axis(1, 32767);
    a.axis(5, 32767); // right trigger
    let f = wait(&events, "pad A frame", |e| match e {
        PadEvent::Frame { slot: 0, frame: Some(f) } if f.buttons.has(Buttons::A) && f.left_x > 0.99 && f.right_trigger > 0.99 => Some(*f),
        _ => None,
    });
    assert!(f.left_y < -0.99, "stick down must be negative on Xbox (up positive), got {}", f.left_y);
    assert_eq!(f.index, 0);

    // East (B) on pad B goes to slot 1.
    b.button(SDL_GAMEPAD_BUTTON_EAST_RAW, true);
    wait(&events, "pad B frame", |e| match e {
        PadEvent::Frame { slot: 1, frame: Some(f) } if f.buttons.has(Buttons::B) => Some(()),
        _ => None,
    });

    // Small stick movement inside the dead zone reads as centred.
    a.axis(0, 1000);
    a.axis(1, 0);
    wait(&events, "dead zone", |e| match e {
        PadEvent::Frame { slot: 0, frame: Some(f) } if f.left_x == 0.0 && f.left_y == 0.0 => Some(()),
        _ => None,
    });

    // Rumble from the Xbox reaches the right controller without errors.
    pads.rumble(Vibration { index: 0, left_motor: 0.5, right_motor: 0.5, left_trigger: 0.0, right_trigger: 0.0, duration_ms: 50, delay_ms: 0, repeat: 0 });

    // Unplugging pad A frees slot 0; pad B keeps slot 1.
    a.detach();
    wait(&events, "pad A unplugged", |e| match e {
        PadEvent::Frame { slot: 0, frame: None } => Some(()),
        _ => None,
    });
    let still_b = wait(&events, "list after unplug", |e| match e {
        PadEvent::List { pads, .. } if pads.len() == 1 => pads.first().and_then(|p| p.slot),
        _ => None,
    });
    assert_eq!(still_b, 1);
    b.detach();
    drop(pads);
}

const SDL_GAMEPAD_BUTTON_SOUTH_RAW: i32 = 0;
const SDL_GAMEPAD_BUTTON_EAST_RAW: i32 = 1;

#[test]
fn virtual_copies_ignored_only_with_steamless() {
    assert!(looks_virtual(0x045e, 0x028e));
    assert!(looks_virtual(0x054c, 0x05c4));
    assert!(!looks_virtual(0x054c, 0x0ce6)); // DualSense is never a ViGEm copy
    assert!(!looks_virtual(0x28de, 0x1302));
}

#[test]
fn default_profiles_per_kind() {
    use keybinds::{Input, TouchpadMode, XboxButton};
    assert_eq!(default_profile_for(PadKind::Xbox).binding(Input::South), XboxButton::A);
    assert_eq!(default_profile_for(PadKind::DualSense).binding(Input::Touchpad1Click), XboxButton::View);
    let steam = default_profile_for(PadKind::SteamController);
    assert_eq!(steam.touchpads[1].mode, TouchpadMode::StickSwipe);
    assert_eq!(steam.binding(Input::Touchpad1Click), XboxButton::Nothing);
    assert!(is_steam_process("steam.exe") && is_steam_process("steam") && !is_steam_process("steamwebhelper"));
}

/// A Steam Controller (2026)-shaped virtual controller: 22 raw buttons, two touchpads, gyro.
/// Checks stick-top touch, touchpad click + touch → D-pad with haptic click, swipe → right
/// stick with ticks, and gyro while the thumb rests on the right stick.
#[test]
fn steam_controller_touch_gyro_and_haptics() {
    let _sdl = SDL_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    use keybinds::{GyroActivation, GyroOutput, Input, XboxButton};
    let events = Arc::new(Mutex::new(Vec::<PadEvent>::new()));
    let ev2 = events.clone();
    let pads = Pads::start(move |e| ev2.lock().unwrap().push(e)).expect("start");
    pads.watch(true);
    let name = std::ffi::CString::new("Test Steam Controller").unwrap();
    let id = unsafe { test_pad::attach(&name, 0x28de, 0x1302, 22, 2, true) };
    let joy = unsafe { SDL_OpenJoystick(id) };
    let info = wait(&events, "steam pad listed", |e| match e {
        PadEvent::List { pads, .. } => pads.iter().find(|p| p.name.contains("Test Steam")).cloned(),
        _ => None,
    });
    assert_eq!(info.kind, PadKind::SteamController);
    assert!(info.haptics && info.gyro && info.touchpads == 2, "{info:?}");
    for i in [Input::RightStickTouch, Input::LeftGripTouch, Input::Touchpad2Click, Input::Touchpad2Touch] {
        assert!(info.inputs.contains(&i), "{i:?} missing from {:?}", info.inputs);
    }
    assert_eq!(info.profile, "Steam Controller");

    // Gyro on while the thumb is on the right stick; left stick top touch → Y.
    let mut p = keybinds::Profile::steam_controller();
    p.gyro.output = GyroOutput::RightStick;
    p.gyro.activation = GyroActivation::WhileHeld(Input::RightStickTouch);
    p.buttons.insert(Input::LeftStickTouch, XboxButton::Y);
    pads.set_profile(info.id, p);
    thread::sleep(Duration::from_millis(50));
    unsafe {
        SDL_SetJoystickVirtualButton(joy, 19, true); // left stick touch
        SDL_SetJoystickVirtualButton(joy, 18, true); // right stick touch
        let g = [0f32, -1.0, 0.0];
        SDL_SendJoystickVirtualSensorData(joy, sdl3::sys::sensor::SDL_SENSOR_GYRO, 0, g.as_ptr(), 3);
    }
    wait(&events, "gyro aim + stick touch", |e| match e {
        PadEvent::Frame { slot: 0, frame: Some(f) } if f.buttons.has(Buttons::Y) && f.right_x > 0.4 => Some(()),
        _ => None,
    });
    wait(&events, "raw view shows touches", |e| match e {
        PadEvent::Raw { view, .. } if view.gyro_active && view.pressed.contains(&Input::RightStickTouch) => Some(()),
        _ => None,
    });
    unsafe {
        SDL_SetJoystickVirtualButton(joy, 18, false);
        SDL_SetJoystickVirtualButton(joy, 19, false);
    }
    wait(&events, "gyro off when thumb leaves", |e| match e {
        PadEvent::Frame { slot: 0, frame: Some(f) } if f.right_x == 0.0 && !f.buttons.has(Buttons::Y) => Some(()),
        _ => None,
    });

    // Left touchpad: touch top, then press it → D-pad up, with a haptic click.
    unsafe {
        SDL_SetJoystickVirtualTouchpad(joy, 0, 0, true, 0.5, 0.05, 1.0);
    }
    thread::sleep(Duration::from_millis(40));
    unsafe {
        SDL_SetJoystickVirtualButton(joy, 17, true);
    }
    wait(&events, "touchpad dpad up", |e| match e {
        PadEvent::Frame { slot: 0, frame: Some(f) } if f.buttons.has(Buttons::DPAD_UP) => Some(()),
        _ => None,
    });
    wait(&events, "haptic click on left touchpad", |e| match e {
        PadEvent::Haptic { touchpad: 0, click: true, .. } => Some(()),
        _ => None,
    });
    unsafe {
        SDL_SetJoystickVirtualButton(joy, 17, false);
        SDL_SetJoystickVirtualTouchpad(joy, 0, 0, false, 0.5, 0.05, 0.0);
    }

    // Right touchpad: swipe right → camera (right stick) turns right, with ticks.
    for i in 0..40 {
        unsafe {
            SDL_SetJoystickVirtualTouchpad(joy, 1, 0, true, 0.2 + i as f32 * 0.015, 0.5, 1.0);
        }
        thread::sleep(Duration::from_millis(5));
    }
    wait(&events, "swipe turns right", |e| match e {
        PadEvent::Frame { slot: 0, frame: Some(f) } if f.right_x > 0.3 => Some(()),
        _ => None,
    });
    wait(&events, "haptic tick on right touchpad", |e| match e {
        PadEvent::Haptic { touchpad: 1, click: false, .. } => Some(()),
        _ => None,
    });
    unsafe {
        SDL_SetJoystickVirtualTouchpad(joy, 1, 0, false, 0.8, 0.5, 0.0);
    }
    wait(&events, "lift stops", |e| match e {
        PadEvent::Frame { slot: 0, frame: Some(f) } if f.right_x == 0.0 => Some(()),
        _ => None,
    });
    unsafe {
        SDL_CloseJoystick(joy);
        SDL_DetachVirtualJoystick(id);
    }
    drop(pads);
}
