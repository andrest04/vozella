//! Hold-to-talk key (Windows only): a low-level keyboard hook that reports when a chord goes
//! down and comes back up, which `RegisterHotKey` (Electron's `globalShortcut`) cannot do. The
//! main key never reaches the focused app, its auto-repeat is ignored, and the chord's
//! modifiers are released for the app while the user keeps holding them, so text can be typed
//! during the hold. Rules in `chord`, Win32 glue in `hook`.

mod chord;
#[cfg(windows)]
mod hook;

use chord::{Chord, Modifiers};
use napi::bindgen_prelude::*;
use napi::threadsafe_function::ThreadsafeFunction;
use napi_derive::napi;

/// The chord to hold: a Windows virtual-key code and its exact modifiers.
#[napi(object)]
pub struct KeyChordSpec {
    /// The main key, such as 0x20 for Space or 0x78 for F9. Not a modifier and not Esc.
    pub key_code: u32,
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
    pub win: bool,
}

fn to_chord(spec: &KeyChordSpec) -> Result<Chord> {
    let modifiers = Modifiers::from_flags(spec.ctrl, spec.alt, spec.shift, spec.win);
    u16::try_from(spec.key_code)
        .ok()
        .filter(|key| *key <= 0xFF)
        .and_then(|key| Chord::new(key, modifiers))
        .ok_or_else(|| Error::from_reason(format!("key {:#x} cannot be held", spec.key_code)))
}

#[cfg(windows)]
mod imp {
    pub(crate) use super::hook::Hook;
}

#[cfg(not(windows))]
mod imp {
    use super::chord::{Chord, HoldEvent};

    /// Never constructed: holding keys needs Windows.
    pub struct Hook;

    impl Hook {
        pub fn start(_chord: Chord, _sink: Box<dyn Fn(HoldEvent) + Send>) -> Result<Self, String> {
            Err("holding a key is only available on Windows".into())
        }
        pub fn set_chord(&self, _chord: Chord) -> Result<(), String> {
            Ok(())
        }
        pub fn set_escape_capture(&self, _on: bool) -> Result<(), String> {
            Ok(())
        }
        pub fn stop(&self) {}
    }
}

/// A running key hook. `stop` removes it; dropping the handle does too.
#[napi]
pub struct KeyHookHandle {
    hook: imp::Hook,
}

#[napi]
impl KeyHookHandle {
    /// Holds a different chord from now on, without reinstalling the hook.
    #[napi]
    pub fn set_chord(&self, chord: KeyChordSpec) -> Result<()> {
        self.hook
            .set_chord(to_chord(&chord)?)
            .map_err(Error::from_reason)
    }

    /// While on, Esc reports `escape` and never reaches the focused app.
    #[napi]
    pub fn set_escape_capture(&self, on: bool) -> Result<()> {
        self.hook.set_escape_capture(on).map_err(Error::from_reason)
    }

    /// Removes the hook and joins its thread. Safe to call twice.
    #[napi]
    pub fn stop(&self) {
        self.hook.stop();
    }
}

/// Installs a low-level keyboard hook for one chord on its own thread. `on_event` receives
/// "down" once when the chord is complete, "up" once when its key or a modifier is released,
/// and "escape" for Esc while escape capture is on. Throws when the chord cannot be held or
/// the hook cannot be installed.
#[napi]
pub fn start_key_hook(
    chord: KeyChordSpec,
    on_event: ThreadsafeFunction<String, ()>,
) -> Result<KeyHookHandle> {
    let chord = to_chord(&chord)?;
    let sink = Box::new(move |event: chord::HoldEvent| {
        on_event.call(
            Ok(event.name().to_string()),
            napi::threadsafe_function::ThreadsafeFunctionCallMode::NonBlocking,
        );
    });
    let hook = imp::Hook::start(chord, sink).map_err(Error::from_reason)?;
    Ok(KeyHookHandle { hook })
}
