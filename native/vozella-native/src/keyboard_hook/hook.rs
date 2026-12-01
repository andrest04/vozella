//! Win32 glue for the hold key: a dedicated thread installs `WH_KEYBOARD_LL`, pumps its
//! messages, and feeds every key event to the `HoldKeyMachine`. Nothing here is unit tested:
//! it needs a real desktop. The rules live in `chord`.
//!
//! Windows calls a low-level hook on the installing thread and waits for it. A callback slower
//! than `LowLevelHooksTimeout` is skipped, and since Windows 7 the hook is then removed
//! silently, with no notification. So the callback only runs the state machine, posts events
//! to JavaScript without blocking, and injects at most ten key events. The watchdog covers the
//! silent removal: a one-second timer on the hook thread reinstalls the hook right after a
//! call arrived late (a sign the timeout is near) and every ten seconds while no hold is in
//! progress. Reinstalling installs the new hook before removing the old one, both on this
//! thread between messages, so no key passes unhooked. A key-up lost while the hook was gone
//! is recovered by the machine (`LOST_UP_GAP_MS`).

use super::chord::{Chord, HoldEvent, HoldKeyMachine, KeyEvent, SidedKeys, Vk};
use crate::text_input::INJECTED_MARKER;
use std::cell::RefCell;
use std::sync::{mpsc, Mutex, PoisonError};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};
use windows::core::PCWSTR;
use windows::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::SystemInformation::GetTickCount;
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS,
    KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, VIRTUAL_KEY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, GetMessageW, KillTimer, PeekMessageW, PostThreadMessageW, SetTimer,
    SetWindowsHookExW, UnhookWindowsHookEx, HC_ACTION, HHOOK, KBDLLHOOKSTRUCT, LLKHF_INJECTED,
    LLKHF_UP, MSG, PM_NOREMOVE, WH_KEYBOARD_LL, WM_APP, WM_TIMER,
};

const MSG_SET_CHORD: u32 = WM_APP + 1;
const MSG_SET_ESCAPE: u32 = WM_APP + 2;
const MSG_STOP: u32 = WM_APP + 3;

const WATCHDOG_TICK_MS: u32 = 1_000;
const REINSTALL_EVERY: Duration = Duration::from_secs(10);
/// A call this late means Windows nearly gave up on the hook (the default timeout is about
/// 300 ms and the maximum 1 s), so the watchdog reinstalls at its next tick.
const LATE_CALL_MS: u32 = 200;
const START_TIMEOUT: Duration = Duration::from_secs(5);

/// An unassigned virtual key, pressed and released before injected modifier ups so that a lone
/// Alt or Win release opens no menu and Ctrl+Shift switches no keyboard layout.
const MASK_KEY: Vk = 0xE8;

/// Receives the hold's events on the hook thread; it must not block.
pub(crate) type Sink = Box<dyn Fn(HoldEvent) + Send>;

struct HookThread {
    hook: HHOOK,
    machine: HoldKeyMachine,
    sink: Sink,
    late: bool,
}

thread_local! {
    /// The hook state of the current hook thread; each hook has its own thread.
    static ACTIVE: RefCell<Option<HookThread>> = const { RefCell::new(None) };
}

/// A running hook thread. Stopping (or dropping) removes the hook and joins the thread.
pub(crate) struct Hook {
    thread_id: u32,
    thread: Mutex<Option<JoinHandle<()>>>,
}

impl Hook {
    /// Installs the hook on a new thread. Returns once it is installed, or why it failed.
    pub fn start(chord: Chord, sink: Sink) -> Result<Self, String> {
        let (ready_tx, ready_rx) = mpsc::channel();
        let thread = std::thread::Builder::new()
            .name("vozella-key-hook".into())
            .spawn(move || run(chord, sink, &ready_tx))
            .map_err(|e| e.to_string())?;
        match ready_rx.recv_timeout(START_TIMEOUT) {
            Ok(Ok(thread_id)) => Ok(Self {
                thread_id,
                thread: Mutex::new(Some(thread)),
            }),
            Ok(Err(error)) => {
                let _ = thread.join();
                Err(error)
            }
            Err(_) => Err("the keyboard hook thread did not start".into()),
        }
    }

    pub fn set_chord(&self, chord: Chord) -> Result<(), String> {
        self.post(MSG_SET_CHORD, chord.to_bits() as usize)
    }

    pub fn set_escape_capture(&self, on: bool) -> Result<(), String> {
        self.post(MSG_SET_ESCAPE, usize::from(on))
    }

    /// Idempotent.
    pub fn stop(&self) {
        let thread = self
            .thread
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        if let Some(thread) = thread {
            // A failed post means the thread already left its loop; joining is still right.
            let _ = self.post(MSG_STOP, 0);
            let _ = thread.join();
        }
    }

    fn post(&self, msg: u32, wparam: usize) -> Result<(), String> {
        // SAFETY: posting a plain message with integer parameters to a thread id.
        unsafe { PostThreadMessageW(self.thread_id, msg, WPARAM(wparam), LPARAM(0)) }
            .map_err(|_| "the keyboard hook is stopped".to_string())
    }
}

impl Drop for Hook {
    fn drop(&mut self) {
        self.stop();
    }
}

fn install() -> Result<HHOOK, String> {
    // SAFETY: a null name asks for the handle of the executable, which needs no release.
    let module = unsafe { GetModuleHandleW(PCWSTR::null()) }.map_err(|e| e.to_string())?;
    // SAFETY: `hook_proc` matches HOOKPROC and lives for the whole process.
    unsafe { SetWindowsHookExW(WH_KEYBOARD_LL, Some(hook_proc), Some(module.into()), 0) }
        .map_err(|e| format!("the keyboard hook could not be installed: {e}"))
}

fn run(chord: Chord, sink: Sink, ready: &mpsc::Sender<Result<u32, String>>) {
    let mut msg = MSG::default();
    // Creates this thread's message queue before its id is handed out, so no post is lost.
    // SAFETY: `msg` is a live out pointer.
    let _ = unsafe { PeekMessageW(&mut msg, None, 0, 0, PM_NOREMOVE) };
    let hook = match install() {
        Ok(hook) => hook,
        Err(error) => {
            let _ = ready.send(Err(error));
            return;
        }
    };
    ACTIVE.with(|active| {
        *active.borrow_mut() = Some(HookThread {
            hook,
            machine: HoldKeyMachine::new(chord),
            sink,
            late: false,
        });
    });
    // SAFETY: a thread timer (no window, no callback): WM_TIMER arrives in this queue.
    let timer = unsafe { SetTimer(None, 0, WATCHDOG_TICK_MS, None) };
    // SAFETY: no arguments.
    let _ = ready.send(Ok(unsafe { GetCurrentThreadId() }));

    let mut installed_at = Instant::now();
    loop {
        // SAFETY: `msg` is a live out pointer. 0 is WM_QUIT and -1 an error: both end the loop.
        if unsafe { GetMessageW(&mut msg, None, 0, 0) }.0 <= 0 {
            break;
        }
        match msg.message {
            MSG_STOP => break,
            MSG_SET_CHORD => {
                let chord = u32::try_from(msg.wParam.0).ok().and_then(Chord::from_bits);
                if let Some(chord) = chord {
                    with_active(|t| t.machine.set_chord(chord));
                }
            }
            MSG_SET_ESCAPE => with_active(|t| t.machine.set_escape_capture(msg.wParam.0 != 0)),
            WM_TIMER => watchdog(&mut installed_at),
            _ => {}
        }
    }

    if timer != 0 {
        // SAFETY: the timer was created above on this thread.
        let _ = unsafe { KillTimer(None, timer) };
    }
    if let Some(state) = ACTIVE.with(|active| active.borrow_mut().take()) {
        // SAFETY: the hook was installed by this thread and is removed once.
        let _ = unsafe { UnhookWindowsHookEx(state.hook) };
    }
}

fn with_active(f: impl FnOnce(&mut HookThread)) {
    ACTIVE.with(|active| {
        if let Ok(mut guard) = active.try_borrow_mut() {
            if let Some(state) = guard.as_mut() {
                f(state);
            }
        }
    });
}

fn watchdog(installed_at: &mut Instant) {
    let due = ACTIVE.with(|active| {
        active.borrow().as_ref().is_some_and(|t| {
            t.late || (t.machine.is_idle() && installed_at.elapsed() >= REINSTALL_EVERY)
        })
    });
    if !due {
        return;
    }
    // On failure the old hook stays; the next tick tries again.
    let Ok(fresh) = install() else { return };
    with_active(|t| {
        let old = std::mem::replace(&mut t.hook, fresh);
        // SAFETY: `old` was installed by this thread; it is removed once.
        let _ = unsafe { UnhookWindowsHookEx(old) };
        t.late = false;
    });
    *installed_at = Instant::now();
}

fn is_physically_down(vk: Vk) -> bool {
    // SAFETY: GetAsyncKeyState only reads key state; the high bit means "down now".
    unsafe { GetAsyncKeyState(i32::from(vk)) < 0 }
}

/// Runs the machine for one event. None when no hook state is reachable (never expected).
fn decide(info: &KBDLLHOOKSTRUCT) -> Option<(bool, SidedKeys)> {
    let injected = info.flags.contains(LLKHF_INJECTED) || info.dwExtraInfo == INJECTED_MARKER;
    let event = KeyEvent {
        vk: Vk::try_from(info.vkCode).unwrap_or(0),
        up: info.flags.contains(LLKHF_UP),
        injected,
        time_ms: info.time,
    };
    ACTIVE.with(|active| {
        let mut guard = active.try_borrow_mut().ok()?;
        let state = guard.as_mut()?;
        // SAFETY: no arguments.
        if !injected && unsafe { GetTickCount() }.wrapping_sub(info.time) > LATE_CALL_MS {
            state.late = true;
        }
        state.machine.sync_modifiers(&event, is_physically_down);
        let decision = state.machine.on_key(event);
        for hold_event in decision.reported() {
            (state.sink)(hold_event);
        }
        Some((decision.swallow, decision.release))
    })
}

fn key_input(vk: Vk, up: bool) -> INPUT {
    let mut flags = KEYBD_EVENT_FLAGS(0);
    if up {
        flags |= KEYEVENTF_KEYUP;
    }
    // Right Ctrl, right Alt and both Win keys are extended keys.
    if matches!(vk, 0xA3 | 0xA5 | 0x5B | 0x5C) {
        flags |= KEYEVENTF_EXTENDEDKEY;
    }
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(vk),
                wScan: 0,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: INJECTED_MARKER,
            },
        },
    }
}

/// Injects the masking key, then a key-up for each modifier, in one call. Fixed-size buffer:
/// at most two mask events plus the eight sided modifiers, and no allocation in the callback.
fn release_modifiers(keys: SidedKeys) {
    let mut inputs = [key_input(MASK_KEY, false); 10];
    inputs[1] = key_input(MASK_KEY, true);
    let mut count = 2;
    for (slot, vk) in inputs[2..].iter_mut().zip(keys.keys()) {
        *slot = key_input(vk, true);
        count += 1;
    }
    // SAFETY: the slice holds `count` initialized keyboard INPUTs and the size matches.
    let _ = unsafe { SendInput(&inputs[..count], std::mem::size_of::<INPUT>() as i32) };
}

unsafe extern "system" fn hook_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        // SAFETY: for HC_ACTION, lParam points to a KBDLLHOOKSTRUCT valid during this call.
        let info = unsafe { &*(lparam.0 as *const KBDLLHOOKSTRUCT) };
        if let Some((swallow, release)) = decide(info) {
            // Injected after the state borrow ends; the events come back flagged and pass.
            if !release.is_empty() {
                release_modifiers(release);
            }
            if swallow {
                return LRESULT(1);
            }
        }
    }
    // SAFETY: forwards the same arguments down the hook chain, as every hook must.
    unsafe { CallNextHookEx(None, code, wparam, lparam) }
}
