//! vozella-native: the only Rust in the product. Each module wraps one OS capability
//! behind a small N-API surface; the TypeScript side hides it behind ports.

use napi_derive::napi;

pub mod audio;
pub mod job;
pub mod keyboard_hook;
pub mod startup_task;
pub mod text_input;
pub mod windows_scan;

/// True when this build can capture audio.
#[napi]
pub fn platform_supported() -> bool {
    cfg!(windows)
}
