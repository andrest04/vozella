//! The hold-to-talk chord as a pure state machine: it sees one key event at a time and decides
//! whether to swallow it, which events to report, and which modifiers to release on the user's
//! behalf. No Win32 here, so every rule is unit tested; `hook` feeds it from `WH_KEYBOARD_LL`.

/// A Windows virtual-key code.
pub(crate) type Vk = u16;

pub(crate) const VK_ESCAPE: Vk = 0x1B;
const VK_SHIFT: Vk = 0x10;
const VK_CONTROL: Vk = 0x11;
const VK_MENU: Vk = 0x12;
const VK_LWIN: Vk = 0x5B;
const VK_RWIN: Vk = 0x5C;
const VK_LSHIFT: Vk = 0xA0;
const VK_RSHIFT: Vk = 0xA1;
const VK_LCONTROL: Vk = 0xA2;
const VK_RCONTROL: Vk = 0xA3;
const VK_LMENU: Vk = 0xA4;
const VK_RMENU: Vk = 0xA5;

/// A down for the held main key this long after the previous one cannot be auto-repeat (the
/// slowest standard repeat is 1 s delay, then 400 ms): its key-up was lost while the hook was
/// gone, so the hold ends and the press counts as a new one.
pub(crate) const LOST_UP_GAP_MS: u32 = 2_000;

/// Modifier groups of a chord, side-blind: Ctrl means left or right Ctrl.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) struct Modifiers(u8);

impl Modifiers {
    pub const NONE: Self = Self(0);
    pub const CTRL: Self = Self(1);
    pub const ALT: Self = Self(2);
    pub const SHIFT: Self = Self(4);
    pub const WIN: Self = Self(8);

    pub const fn union(self, other: Self) -> Self {
        Self(self.0 | other.0)
    }

    pub const fn contains(self, other: Self) -> bool {
        self.0 & other.0 == other.0
    }

    pub fn from_flags(ctrl: bool, alt: bool, shift: bool, win: bool) -> Self {
        [
            (ctrl, Self::CTRL),
            (alt, Self::ALT),
            (shift, Self::SHIFT),
            (win, Self::WIN),
        ]
        .into_iter()
        .filter(|(on, _)| *on)
        .fold(Self::NONE, |m, (_, flag)| m.union(flag))
    }
}

/// The eight sided modifier keys, in the bit order of `SidedKeys`.
const SIDED: [(Vk, Modifiers); 8] = [
    (VK_LCONTROL, Modifiers::CTRL),
    (VK_RCONTROL, Modifiers::CTRL),
    (VK_LMENU, Modifiers::ALT),
    (VK_RMENU, Modifiers::ALT),
    (VK_LSHIFT, Modifiers::SHIFT),
    (VK_RSHIFT, Modifiers::SHIFT),
    (VK_LWIN, Modifiers::WIN),
    (VK_RWIN, Modifiers::WIN),
];

/// A set of sided modifier keys, one bit per entry of `SIDED`. Fixed size: the hook callback
/// must not allocate.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) struct SidedKeys(u8);

impl SidedKeys {
    pub const fn is_empty(self) -> bool {
        self.0 == 0
    }

    const fn has(self, bit: u8) -> bool {
        self.0 & (1 << bit) != 0
    }

    const fn with(self, bit: u8) -> Self {
        Self(self.0 | (1 << bit))
    }

    const fn without(self, bit: u8) -> Self {
        Self(self.0 & !(1 << bit))
    }

    /// The virtual keys in the set, in `SIDED` order.
    pub fn keys(self) -> impl Iterator<Item = Vk> {
        (0u8..8)
            .filter(move |bit| self.has(*bit))
            .map(|bit| SIDED[usize::from(bit)].0)
    }

    fn groups(self) -> Modifiers {
        (0u8..8)
            .filter(|bit| self.has(*bit))
            .fold(Modifiers::NONE, |m, bit| m.union(SIDED[usize::from(bit)].1))
    }

    const fn without_all(self, other: Self) -> Self {
        Self(self.0 & !other.0)
    }

    fn in_groups(self, groups: Modifiers) -> Self {
        (0u8..8)
            .filter(|bit| self.has(*bit) && groups.contains(SIDED[usize::from(*bit)].1))
            .fold(Self::default(), |set, bit| set.with(bit))
    }
}

/// The bit of a modifier key; the side-blind codes count as the left key.
fn sided_bit(vk: Vk) -> Option<u8> {
    let vk = match vk {
        VK_CONTROL => VK_LCONTROL,
        VK_MENU => VK_LMENU,
        VK_SHIFT => VK_LSHIFT,
        other => other,
    };
    SIDED
        .iter()
        .position(|(key, _)| *key == vk)
        .and_then(|i| u8::try_from(i).ok())
}

/// True for any Ctrl, Alt, Shift or Win key, sided or not.
pub(crate) fn is_modifier(vk: Vk) -> bool {
    sided_bit(vk).is_some()
}

/// The key combination to hold: one main key plus an exact set of modifiers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Chord {
    pub key: Vk,
    pub modifiers: Modifiers,
}

impl Chord {
    /// None when the main key cannot be held: nothing, a modifier, or Esc (Esc cancels).
    pub fn new(key: Vk, modifiers: Modifiers) -> Option<Self> {
        (key != 0 && key != VK_ESCAPE && !is_modifier(key)).then_some(Self { key, modifiers })
    }

    /// Packs the chord into one integer, to post it to the hook thread as a message parameter.
    pub fn to_bits(self) -> u32 {
        u32::from(self.key) | (u32::from(self.modifiers.0) << 16)
    }

    pub fn from_bits(bits: u32) -> Option<Self> {
        let key = Vk::try_from(bits & 0xFFFF).ok()?;
        let modifiers = u8::try_from(bits >> 16).ok().filter(|m| *m <= 0x0F)?;
        Self::new(key, Modifiers(modifiers))
    }
}

/// One keyboard event as the low-level hook reports it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct KeyEvent {
    pub vk: Vk,
    pub up: bool,
    /// Injected by any app (`LLKHF_INJECTED`) or carrying our own marker.
    pub injected: bool,
    /// Event time in milliseconds (`KBDLLHOOKSTRUCT::time`, wraps around).
    pub time_ms: u32,
}

/// What the hold reports to JavaScript.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum HoldEvent {
    Down,
    Up,
    Escape,
}

impl HoldEvent {
    pub const fn name(self) -> &'static str {
        match self {
            Self::Down => "down",
            Self::Up => "up",
            Self::Escape => "escape",
        }
    }
}

/// The machine's answer for one key event.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) struct Decision {
    /// Return 1 from the hook: the focused app never sees this event.
    pub swallow: bool,
    /// Events to report, in order (a lost key-up reports `Up` then `Down`).
    pub events: [Option<HoldEvent>; 2],
    /// Held modifiers to release now with injected key-ups, so the app sees none while the
    /// user keeps holding them. A harmless masking key goes first: an Alt or Win press and
    /// release with nothing in between would open a menu or Start, and Ctrl+Shift alone can
    /// switch the keyboard layout.
    pub release: SidedKeys,
}

impl Decision {
    const PASS: Self = Self {
        swallow: false,
        events: [None, None],
        release: SidedKeys(0),
    };

    const SWALLOW: Self = Self {
        swallow: true,
        events: [None, None],
        release: SidedKeys(0),
    };

    const fn swallow_with(event: HoldEvent) -> Self {
        Self {
            swallow: true,
            events: [Some(event), None],
            release: SidedKeys(0),
        }
    }

    pub fn reported(&self) -> impl Iterator<Item = HoldEvent> + '_ {
        self.events.iter().flatten().copied()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    Idle,
    /// `Down` was reported; the main key last went down at `last_down_ms`.
    Held {
        last_down_ms: u32,
    },
    /// `Up` was reported because a modifier came up, but the main key is still down: its
    /// repeats and its key-up are still swallowed.
    Draining {
        last_down_ms: u32,
    },
}

/// The chord state for one hook. Lives on the hook thread only.
#[derive(Debug)]
pub(crate) struct HoldKeyMachine {
    chord: Chord,
    escape_capture: bool,
    /// Modifier keys physically down, from real (not injected) events.
    held: SidedKeys,
    /// Modifiers released on the user's behalf: their physical repeats and key-up are owed
    /// to nobody, so they are swallowed.
    suppressed: SidedKeys,
    phase: Phase,
    /// Esc went down while captured; its key-up is swallowed too.
    escape_down: bool,
}

impl HoldKeyMachine {
    pub fn new(chord: Chord) -> Self {
        Self {
            chord,
            escape_capture: false,
            held: SidedKeys::default(),
            suppressed: SidedKeys::default(),
            phase: Phase::Idle,
            escape_down: false,
        }
    }

    /// Holds a different chord from now on. A hold in progress is dropped without an `Up`
    /// (the caller changes the chord between dictations); owed modifier ups stay swallowed.
    pub fn set_chord(&mut self, chord: Chord) {
        self.chord = chord;
        self.phase = Phase::Idle;
    }

    pub fn set_escape_capture(&mut self, on: bool) {
        self.escape_capture = on;
    }

    /// No hold in progress: the hook can be reinstalled without losing a key-up.
    pub fn is_idle(&self) -> bool {
        self.phase == Phase::Idle
    }

    /// The main key went down long after its last down in this hold: its up was lost.
    fn is_lost_up(&self, event: &KeyEvent) -> bool {
        matches!(self.phase, Phase::Held { last_down_ms } | Phase::Draining { last_down_ms }
            if event.time_ms.wrapping_sub(last_down_ms) > LOST_UP_GAP_MS)
    }

    /// Call before `on_key`. On a new press of the main key it re-reads the modifiers from the
    /// OS (`is_down`), because a key-up can be missed, for example on the secure desktop after
    /// Win+L. Suppressed modifiers look up to the OS (we injected their ups) while the user
    /// still holds them, so their tracked state is kept, unless the hold's own key-up was lost:
    /// then every tracked state is stale and the OS is the best answer.
    pub fn sync_modifiers(&mut self, event: &KeyEvent, is_down: impl Fn(Vk) -> bool) {
        if event.injected || event.up || event.vk != self.chord.key {
            return;
        }
        if self.is_lost_up(event) {
            self.suppressed = SidedKeys::default();
        } else if !self.is_idle() {
            return;
        }
        for (bit, (vk, _)) in (0u8..).zip(SIDED) {
            if self.suppressed.has(bit) {
                continue;
            }
            self.held = if is_down(vk) {
                self.held.with(bit)
            } else {
                self.held.without(bit)
            };
        }
    }

    pub fn on_key(&mut self, event: KeyEvent) -> Decision {
        // Our own releases and typing, and other apps' synthetic keys, are never the user's.
        if event.injected {
            return Decision::PASS;
        }
        if let Some(bit) = sided_bit(event.vk) {
            return self.on_modifier(bit, event.up);
        }
        if event.vk == self.chord.key {
            return self.on_main_key(event);
        }
        if event.vk == VK_ESCAPE {
            return self.on_escape(event.up);
        }
        Decision::PASS
    }

    fn on_modifier(&mut self, bit: u8, up: bool) -> Decision {
        let owed = self.suppressed.has(bit);
        if !up {
            self.held = self.held.with(bit);
            // A released modifier still physically down only repeats; the app saw it go up.
            return if owed {
                Decision::SWALLOW
            } else {
                Decision::PASS
            };
        }
        self.held = self.held.without(bit);
        self.suppressed = self.suppressed.without(bit);
        let mut decision = if owed {
            Decision::SWALLOW
        } else {
            Decision::PASS
        };
        if let Phase::Held { last_down_ms } = self.phase {
            if !self.held.groups().contains(self.chord.modifiers) {
                self.phase = Phase::Draining { last_down_ms };
                decision.events = [Some(HoldEvent::Up), None];
            }
        }
        decision
    }

    fn on_main_key(&mut self, event: KeyEvent) -> Decision {
        let last_down_ms = event.time_ms;
        match (self.phase, event.up) {
            (Phase::Idle, false) => self.try_start(event.time_ms),
            (Phase::Idle, true) => Decision::PASS,
            (Phase::Held { .. } | Phase::Draining { .. }, false) => {
                let held = matches!(self.phase, Phase::Held { .. });
                if self.is_lost_up(&event) {
                    // The key-up was lost: end that hold (reporting `Up` if not yet), then read
                    // this press as a new one.
                    self.phase = Phase::Idle;
                    let mut decision = self.try_start(event.time_ms);
                    if held {
                        decision.events = [Some(HoldEvent::Up), decision.events[0]];
                    }
                    return decision;
                }
                self.phase = if held {
                    Phase::Held { last_down_ms }
                } else {
                    Phase::Draining { last_down_ms }
                };
                Decision::SWALLOW
            }
            (Phase::Held { .. }, true) => {
                self.phase = Phase::Idle;
                Decision::swallow_with(HoldEvent::Up)
            }
            (Phase::Draining { .. }, true) => {
                self.phase = Phase::Idle;
                Decision::SWALLOW
            }
        }
    }

    /// A main-key press while idle: the chord starts only with exactly its modifiers down.
    fn try_start(&mut self, time_ms: u32) -> Decision {
        if self.held.groups() != self.chord.modifiers {
            return Decision::PASS;
        }
        self.phase = Phase::Held {
            last_down_ms: time_ms,
        };
        // Only the chord's own modifiers can be down here, since the match is exact.
        let release = self
            .held
            .in_groups(self.chord.modifiers)
            .without_all(self.suppressed);
        self.suppressed = SidedKeys(self.suppressed.0 | release.0);
        Decision {
            swallow: true,
            events: [Some(HoldEvent::Down), None],
            release,
        }
    }

    fn on_escape(&mut self, up: bool) -> Decision {
        if up {
            if self.escape_down {
                self.escape_down = false;
                return Decision::SWALLOW;
            }
            return Decision::PASS;
        }
        if self.escape_down {
            return Decision::SWALLOW;
        }
        if !self.escape_capture {
            return Decision::PASS;
        }
        self.escape_down = true;
        Decision::swallow_with(HoldEvent::Escape)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const VK_SPACE: Vk = 0x20;
    const VK_A: Vk = 0x41;
    const VK_F9: Vk = 0x78;

    fn ctrl_shift_space() -> HoldKeyMachine {
        let chord = Chord::new(VK_SPACE, Modifiers::CTRL.union(Modifiers::SHIFT));
        HoldKeyMachine::new(chord.expect("valid chord"))
    }

    fn down(vk: Vk, time_ms: u32) -> KeyEvent {
        KeyEvent {
            vk,
            up: false,
            injected: false,
            time_ms,
        }
    }

    fn up(vk: Vk, time_ms: u32) -> KeyEvent {
        KeyEvent {
            vk,
            up: true,
            injected: false,
            time_ms,
        }
    }

    fn events(d: &Decision) -> Vec<HoldEvent> {
        d.reported().collect()
    }

    fn sided(keys: &[Vk]) -> SidedKeys {
        keys.iter()
            .filter_map(|vk| sided_bit(*vk))
            .fold(SidedKeys::default(), |s, bit| s.with(bit))
    }

    /// Ctrl and Shift down, then Space: the chord is held.
    fn press_chord(m: &mut HoldKeyMachine) -> Decision {
        m.on_key(down(VK_LCONTROL, 0));
        m.on_key(down(VK_LSHIFT, 10));
        m.on_key(down(VK_SPACE, 20))
    }

    #[test]
    fn chord_new_should_refuse_a_modifier_or_escape_as_main_key() {
        assert_eq!(Chord::new(VK_LCONTROL, Modifiers::SHIFT), None);
        assert_eq!(Chord::new(VK_SHIFT, Modifiers::CTRL), None);
        assert_eq!(Chord::new(VK_ESCAPE, Modifiers::CTRL), None);
        assert_eq!(Chord::new(0, Modifiers::CTRL), None);
    }

    #[test]
    fn modifier_keys_should_pass_through_before_the_chord() {
        let mut m = ctrl_shift_space();
        assert_eq!(m.on_key(down(VK_LCONTROL, 0)), Decision::PASS);
        assert_eq!(m.on_key(down(VK_LSHIFT, 10)), Decision::PASS);
    }

    #[test]
    fn main_key_with_the_exact_modifiers_should_report_down_and_swallow() {
        let mut m = ctrl_shift_space();
        let d = press_chord(&mut m);
        assert!(d.swallow);
        assert_eq!(events(&d), vec![HoldEvent::Down]);
    }

    #[test]
    fn chord_down_should_release_the_held_chord_modifiers() {
        let mut m = ctrl_shift_space();
        let d = press_chord(&mut m);
        assert_eq!(d.release, sided(&[VK_LCONTROL, VK_LSHIFT]));
    }

    #[test]
    fn main_key_without_the_modifiers_should_pass_through() {
        let mut m = ctrl_shift_space();
        assert_eq!(m.on_key(down(VK_SPACE, 0)), Decision::PASS);
        assert_eq!(m.on_key(up(VK_SPACE, 50)), Decision::PASS);
    }

    #[test]
    fn main_key_with_an_extra_modifier_should_pass_through() {
        let mut m = ctrl_shift_space();
        m.on_key(down(VK_LCONTROL, 0));
        m.on_key(down(VK_LSHIFT, 0));
        m.on_key(down(VK_LMENU, 0));
        assert_eq!(m.on_key(down(VK_SPACE, 10)), Decision::PASS);
    }

    #[test]
    fn main_key_with_only_some_modifiers_should_pass_through() {
        let mut m = ctrl_shift_space();
        m.on_key(down(VK_LCONTROL, 0));
        assert_eq!(m.on_key(down(VK_SPACE, 10)), Decision::PASS);
    }

    #[test]
    fn right_hand_modifiers_should_match_the_chord_too() {
        let mut m = ctrl_shift_space();
        m.on_key(down(VK_RCONTROL, 0));
        m.on_key(down(VK_RSHIFT, 0));
        let d = m.on_key(down(VK_SPACE, 10));
        assert_eq!(events(&d), vec![HoldEvent::Down]);
        assert_eq!(d.release, sided(&[VK_RCONTROL, VK_RSHIFT]));
    }

    #[test]
    fn auto_repeat_should_be_swallowed_without_a_second_down() {
        let mut m = ctrl_shift_space();
        press_chord(&mut m);
        for t in [520, 553, 586, 620] {
            let d = m.on_key(down(VK_SPACE, t));
            assert_eq!(d, Decision::SWALLOW);
        }
    }

    #[test]
    fn main_key_up_should_report_up_once_and_swallow() {
        let mut m = ctrl_shift_space();
        press_chord(&mut m);
        let d = m.on_key(up(VK_SPACE, 900));
        assert!(d.swallow);
        assert_eq!(events(&d), vec![HoldEvent::Up]);
    }

    #[test]
    fn released_modifier_key_ups_should_be_swallowed_after_the_hold() {
        let mut m = ctrl_shift_space();
        press_chord(&mut m);
        m.on_key(up(VK_SPACE, 900));
        assert_eq!(m.on_key(up(VK_LSHIFT, 950)), Decision::SWALLOW);
        assert_eq!(m.on_key(up(VK_LCONTROL, 960)), Decision::SWALLOW);
        // Once owed ups are paid, the modifiers pass through again.
        assert_eq!(m.on_key(down(VK_LCONTROL, 2000)), Decision::PASS);
        assert_eq!(m.on_key(up(VK_LCONTROL, 2050)), Decision::PASS);
    }

    #[test]
    fn modifier_release_should_report_up_while_the_main_key_is_held() {
        let mut m = ctrl_shift_space();
        press_chord(&mut m);
        let d = m.on_key(up(VK_LSHIFT, 400));
        assert!(d.swallow);
        assert_eq!(events(&d), vec![HoldEvent::Up]);
    }

    #[test]
    fn main_key_repeats_and_up_should_be_swallowed_silently_after_a_modifier_release() {
        let mut m = ctrl_shift_space();
        press_chord(&mut m);
        m.on_key(up(VK_LSHIFT, 400));
        assert_eq!(m.on_key(down(VK_SPACE, 433)), Decision::SWALLOW);
        assert_eq!(m.on_key(up(VK_SPACE, 500)), Decision::SWALLOW);
        assert!(m.is_idle());
    }

    #[test]
    fn modifier_repeats_should_be_swallowed_while_released() {
        let mut m = ctrl_shift_space();
        press_chord(&mut m);
        assert_eq!(m.on_key(down(VK_LCONTROL, 600)), Decision::SWALLOW);
    }

    #[test]
    fn a_new_hold_should_work_after_a_complete_release() {
        let mut m = ctrl_shift_space();
        press_chord(&mut m);
        m.on_key(up(VK_SPACE, 900));
        m.on_key(up(VK_LSHIFT, 910));
        m.on_key(up(VK_LCONTROL, 920));
        let d = m.on_key(down(VK_LCONTROL, 3000));
        assert_eq!(d, Decision::PASS);
        m.on_key(down(VK_LSHIFT, 3010));
        let d = m.on_key(down(VK_SPACE, 3020));
        assert_eq!(events(&d), vec![HoldEvent::Down]);
    }

    #[test]
    fn a_down_long_after_the_last_one_should_end_the_hold_and_start_a_new_one() {
        let mut m = ctrl_shift_space();
        press_chord(&mut m);
        // The up was lost while the hook was gone; the user presses again much later.
        let d = m.on_key(down(VK_SPACE, 20 + LOST_UP_GAP_MS + 1));
        assert!(d.swallow);
        assert_eq!(events(&d), vec![HoldEvent::Up, HoldEvent::Down]);
    }

    #[test]
    fn the_lost_up_gap_should_survive_the_tick_counter_wrapping() {
        let mut m = ctrl_shift_space();
        m.on_key(down(VK_LCONTROL, u32::MAX - 100));
        m.on_key(down(VK_LSHIFT, u32::MAX - 90));
        m.on_key(down(VK_SPACE, u32::MAX - 80));
        assert_eq!(m.on_key(down(VK_SPACE, 300)), Decision::SWALLOW);
    }

    #[test]
    fn injected_events_should_pass_through_untouched() {
        let mut m = ctrl_shift_space();
        press_chord(&mut m);
        let injected_up = KeyEvent {
            injected: true,
            ..up(VK_LCONTROL, 30)
        };
        assert_eq!(m.on_key(injected_up), Decision::PASS);
        let injected_space = KeyEvent {
            injected: true,
            ..up(VK_SPACE, 40)
        };
        assert_eq!(m.on_key(injected_space), Decision::PASS);
        // The hold is still on: the real key-up ends it.
        assert_eq!(events(&m.on_key(up(VK_SPACE, 900))), vec![HoldEvent::Up]);
    }

    #[test]
    fn injected_modifiers_should_not_count_as_held() {
        let mut m = ctrl_shift_space();
        let fake = |vk| KeyEvent {
            injected: true,
            ..down(vk, 0)
        };
        m.on_key(fake(VK_LCONTROL));
        m.on_key(fake(VK_LSHIFT));
        assert_eq!(m.on_key(down(VK_SPACE, 10)), Decision::PASS);
    }

    #[test]
    fn escape_should_pass_through_while_capture_is_off() {
        let mut m = ctrl_shift_space();
        assert_eq!(m.on_key(down(VK_ESCAPE, 0)), Decision::PASS);
        assert_eq!(m.on_key(up(VK_ESCAPE, 50)), Decision::PASS);
    }

    #[test]
    fn escape_should_report_once_and_be_swallowed_while_captured() {
        let mut m = ctrl_shift_space();
        m.set_escape_capture(true);
        let d = m.on_key(down(VK_ESCAPE, 0));
        assert!(d.swallow);
        assert_eq!(events(&d), vec![HoldEvent::Escape]);
        assert_eq!(m.on_key(down(VK_ESCAPE, 500)), Decision::SWALLOW);
        assert_eq!(m.on_key(up(VK_ESCAPE, 600)), Decision::SWALLOW);
    }

    #[test]
    fn escape_up_should_stay_swallowed_when_capture_ends_mid_press() {
        let mut m = ctrl_shift_space();
        m.set_escape_capture(true);
        m.on_key(down(VK_ESCAPE, 0));
        m.set_escape_capture(false);
        assert_eq!(m.on_key(up(VK_ESCAPE, 50)), Decision::SWALLOW);
        assert_eq!(m.on_key(down(VK_ESCAPE, 900)), Decision::PASS);
    }

    #[test]
    fn a_chord_without_modifiers_should_hold_on_the_key_alone() {
        let chord = Chord::new(VK_F9, Modifiers::NONE).expect("valid chord");
        let mut m = HoldKeyMachine::new(chord);
        let d = m.on_key(down(VK_F9, 0));
        assert_eq!(events(&d), vec![HoldEvent::Down]);
        assert!(d.release.is_empty());
        assert_eq!(events(&m.on_key(up(VK_F9, 300))), vec![HoldEvent::Up]);
    }

    #[test]
    fn other_keys_should_pass_through_during_a_hold() {
        let mut m = ctrl_shift_space();
        press_chord(&mut m);
        assert_eq!(m.on_key(down(VK_A, 100)), Decision::PASS);
        assert_eq!(m.on_key(up(VK_A, 150)), Decision::PASS);
    }

    #[test]
    fn set_chord_should_hold_the_new_key() {
        let mut m = ctrl_shift_space();
        m.set_chord(Chord::new(VK_F9, Modifiers::NONE).expect("valid chord"));
        assert_eq!(events(&m.on_key(down(VK_F9, 0))), vec![HoldEvent::Down]);
    }

    #[test]
    fn set_chord_should_stop_holding_the_old_key() {
        let mut m = ctrl_shift_space();
        m.set_chord(Chord::new(VK_F9, Modifiers::NONE).expect("valid chord"));
        m.on_key(down(VK_LCONTROL, 0));
        m.on_key(down(VK_LSHIFT, 0));
        assert_eq!(m.on_key(down(VK_SPACE, 10)), Decision::PASS);
    }

    #[test]
    fn is_idle_should_be_false_during_a_hold() {
        let mut m = ctrl_shift_space();
        assert!(m.is_idle());
        press_chord(&mut m);
        assert!(!m.is_idle());
    }

    /// What the hook does for every event: sync with the OS, then decide.
    fn synced(m: &mut HoldKeyMachine, event: KeyEvent, os_down: &[Vk]) -> Decision {
        m.sync_modifiers(&event, |vk| os_down.contains(&vk));
        m.on_key(event)
    }

    #[test]
    fn sync_modifiers_should_drop_a_modifier_whose_up_was_missed() {
        let mut m = ctrl_shift_space();
        m.on_key(down(VK_LWIN, 0)); // Win+L: the up happens on the secure desktop.
        m.on_key(down(VK_LCONTROL, 10));
        m.on_key(down(VK_LSHIFT, 10));
        let d = synced(&mut m, down(VK_SPACE, 20), &[VK_LCONTROL, VK_LSHIFT]);
        assert_eq!(events(&d), vec![HoldEvent::Down]);
    }

    #[test]
    fn sync_modifiers_should_pick_up_a_modifier_pressed_before_the_hook_started() {
        let mut m = ctrl_shift_space();
        m.on_key(down(VK_LSHIFT, 10));
        let d = synced(&mut m, down(VK_SPACE, 20), &[VK_LCONTROL, VK_LSHIFT]);
        assert_eq!(events(&d), vec![HoldEvent::Down]);
    }

    #[test]
    fn sync_modifiers_should_ignore_repeats_during_a_hold() {
        let mut m = ctrl_shift_space();
        press_chord(&mut m);
        // Ctrl and Shift look up to the OS (we injected their ups) while the user holds them.
        assert_eq!(synced(&mut m, down(VK_SPACE, 520), &[]), Decision::SWALLOW);
        assert_eq!(events(&m.on_key(up(VK_SPACE, 900))), vec![HoldEvent::Up]);
    }

    #[test]
    fn sync_modifiers_should_keep_suppressed_modifiers_held() {
        let mut m = ctrl_shift_space();
        press_chord(&mut m);
        m.on_key(up(VK_SPACE, 900));
        // A new press while Ctrl and Shift are still held: the OS reports them up.
        let d = synced(&mut m, down(VK_SPACE, 1200), &[]);
        assert_eq!(events(&d), vec![HoldEvent::Down]);
        assert!(d.release.is_empty());
    }

    #[test]
    fn a_lost_up_followed_by_the_key_alone_should_report_up_and_pass_the_key() {
        let mut m = ctrl_shift_space();
        press_chord(&mut m);
        // Every up was lost while the hook was gone; now Space alone goes down.
        let d = synced(&mut m, down(VK_SPACE, 20 + LOST_UP_GAP_MS + 1), &[]);
        assert!(!d.swallow);
        assert_eq!(events(&d), vec![HoldEvent::Up]);
    }

    #[test]
    fn a_lost_up_followed_by_the_full_chord_should_release_the_modifiers_again() {
        let mut m = ctrl_shift_space();
        press_chord(&mut m);
        let later = 20 + LOST_UP_GAP_MS + 1;
        let d = synced(&mut m, down(VK_SPACE, later), &[VK_LCONTROL, VK_LSHIFT]);
        assert_eq!(events(&d), vec![HoldEvent::Up, HoldEvent::Down]);
        assert_eq!(d.release, sided(&[VK_LCONTROL, VK_LSHIFT]));
    }

    #[test]
    fn side_blind_modifier_codes_should_count_as_the_left_key() {
        let mut m = ctrl_shift_space();
        m.on_key(down(VK_CONTROL, 0));
        m.on_key(down(VK_SHIFT, 0));
        assert_eq!(events(&m.on_key(down(VK_SPACE, 10))), vec![HoldEvent::Down]);
    }

    #[test]
    fn a_lost_up_after_a_modifier_release_should_not_swallow_the_key_forever() {
        let mut m = ctrl_shift_space();
        press_chord(&mut m);
        m.on_key(up(VK_LSHIFT, 400));
        // The main key's up was lost; much later Space alone goes down.
        let d = synced(&mut m, down(VK_SPACE, 400 + LOST_UP_GAP_MS + 1), &[]);
        assert_eq!(d, Decision::PASS);
    }

    #[test]
    fn modifiers_from_flags_should_combine_the_groups() {
        let m = Modifiers::from_flags(true, false, true, false);
        assert_eq!(m, Modifiers::CTRL.union(Modifiers::SHIFT));
    }

    #[test]
    fn chord_bits_should_round_trip() {
        let chord = Chord::new(VK_SPACE, Modifiers::from_flags(true, true, true, true));
        let chord = chord.expect("valid chord");
        assert_eq!(Chord::from_bits(chord.to_bits()), Some(chord));
    }

    #[test]
    fn chord_from_bits_should_refuse_unknown_modifier_bits() {
        assert_eq!(Chord::from_bits(u32::from(VK_SPACE) | (0x10 << 16)), None);
    }

    #[test]
    fn sided_keys_should_list_virtual_keys_in_order() {
        let keys: Vec<Vk> = sided(&[VK_RWIN, VK_LMENU]).keys().collect();
        assert_eq!(keys, vec![VK_LMENU, VK_RWIN]);
    }
}
