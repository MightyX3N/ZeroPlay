//! Controllers, read by the app itself.
//!
//! A web page only sees the controllers its browser understands, and none of
//! them sees a Steam Controller without Steam. So the app reads every
//! controller with SDL3 (the code is ZeroPad's) and hands the page each one as
//! an Xbox controller. The page sends rumble back.

use std::sync::{Arc, Mutex};

use serde_json::Value;
use zeroplay_pads::input::Vibration;
use zeroplay_pads::{PadEvent, Pads};
use zeroplay_server::host::Host;

/// Starts reading. Without it (SDL could not start) the page reads controllers
/// the browser way, as before. Keep the returned handle for as long as the app runs.
pub fn start(host: Arc<Host>) -> Option<Arc<Mutex<Pads>>> {
    let to_page = host.clone();
    let pads = Pads::start(move |event| {
        let Ok(text) = serde_json::to_string(&event) else { return };
        match event {
            PadEvent::List { .. } => to_page.pad_list(text),
            PadEvent::Frame { .. } => to_page.pad_frame(text),
            _ => {}
        }
    });
    let pads = match pads {
        Ok(pads) => Arc::new(Mutex::new(pads)),
        Err(error) => {
            eprintln!("Controllers are read by the page: {error}");
            return None;
        }
    };
    let rumble = pads.clone();
    host.on_pad_message(move |text| {
        if let Some(vibration) = rumble_from(&text) {
            rumble.lock().unwrap().rumble(vibration);
        }
    });
    Some(pads)
}

/// `{"t":"rumble","slot":0,"strong":0.5,"weak":0.2,"ms":200}` from the page.
fn rumble_from(text: &str) -> Option<Vibration> {
    let message: Value = serde_json::from_str(text).ok()?;
    if message["t"] != "rumble" {
        return None;
    }
    let level = |key: &str| message[key].as_f64().unwrap_or(0.0).clamp(0.0, 1.0) as f32;
    Some(Vibration {
        index: u8::try_from(message["slot"].as_u64()?).ok().filter(|slot| *slot < 4)?,
        left_motor: level("strong"),
        right_motor: level("weak"),
        left_trigger: 0.0,
        right_trigger: 0.0,
        duration_ms: message["ms"].as_u64().unwrap_or(0).min(5000) as u16,
        delay_ms: 0,
        repeat: 0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rumble_from_the_page_is_read_and_kept_in_range() {
        let v = rumble_from(r#"{"t":"rumble","slot":1,"strong":0.5,"weak":7,"ms":999999}"#).unwrap();
        assert_eq!((v.index, v.left_motor, v.right_motor, v.duration_ms), (1, 0.5, 1.0, 5000));
        assert!(rumble_from(r#"{"t":"rumble","slot":9}"#).is_none());
        assert!(rumble_from(r#"{"t":"other","slot":1}"#).is_none());
        assert!(rumble_from("nonsense").is_none());
    }
}
