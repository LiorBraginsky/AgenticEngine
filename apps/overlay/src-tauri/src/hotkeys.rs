//! The two global hotkeys (palette, quick voice), editable in Settings.
//!
//! Source of truth: `hotkeys` in `<dataDir>/settings.json`, written (and validated) by the
//! daemon's PUT /settings. The shell reads that file itself, at start and when the webview asks
//! (`apply_hotkeys`, no arguments), so it works before the daemon is up and a webview cannot
//! hand the shell an arbitrary shortcut. The file is still untrusted input here: anything
//! missing, oversized or unparsable falls back to the default.
//!
//! `usage` (onboarding ONB-04) says whether the user wants the voice hotkey: "keyboard" binds no
//! voice hotkey, "voice" and "both" (the default, and anything unknown) bind it, but only while
//! voice is on (`voice.enabled`): the default voice hotkey is a bare PageUp, which must not be
//! taken from every other app for a feature that is off.
//!
//! The palette hotkey is ALWAYS bound, whatever `usage` says: the user is never left without a
//! way in. (Live test 2026-12-10: voice-only released it, the voice hotkey registered but never
//! fired on Lior's Mac, and no hotkey opened anything.) It keeps the previous one
//! (then the default) if a new one cannot be registered. A voice hotkey that cannot be registered
//! is simply off.

use std::path::Path;
use std::sync::Mutex;

use serde::Serialize;
use tauri::Manager;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};

pub const DEFAULT_PALETTE: &str = "CommandOrControl+Shift+Space";
/// PageUp alone (Lior, 2026-12-10). On a MacBook keyboard that is fn+↑. Keep in step with the
/// daemon schema DEFAULT_HOTKEYS and the overlay settings/types.ts.
pub const DEFAULT_VOICE: &str = "PageUp";
const MAX_LEN: usize = 64;

/// Which hotkeys the user wants (settings.json `usage`, daemon schema USAGE_MODES).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Usage {
    Keyboard,
    Voice,
    Both,
}

impl Usage {
    fn parse(s: Option<&str>) -> Usage {
        match s {
            Some("keyboard") => Usage::Keyboard,
            Some("voice") => Usage::Voice,
            _ => Usage::Both,
        }
    }
    pub fn voice(self) -> bool {
        self != Usage::Keyboard
    }
}

#[derive(Debug, PartialEq, Eq)]
pub struct Wanted {
    pub palette: String,
    pub voice: String,
    pub usage: Usage,
    /// settings.json `voice.enabled` (default off). The voice hotkey is bound only while it is on.
    pub voice_enabled: bool,
}

/// The hotkeys settings.json asks for; `None` (no file) or anything malformed gives defaults.
pub fn wanted_from_json(text: Option<&str>) -> Wanted {
    let v: serde_json::Value = text
        .and_then(|t| serde_json::from_str(t).ok())
        .unwrap_or(serde_json::Value::Null);
    let pick = |key: &str, default: &str| -> String {
        v.get("hotkeys")
            .and_then(|h| h.get(key))
            .and_then(|s| s.as_str())
            .filter(|s| !s.is_empty() && s.len() <= MAX_LEN)
            .unwrap_or(default)
            .to_string()
    };
    Wanted {
        palette: pick("palette", DEFAULT_PALETTE),
        voice: pick("voice", DEFAULT_VOICE),
        usage: Usage::parse(v.get("usage").and_then(|u| u.as_str())),
        voice_enabled: v.get("voice").and_then(|x| x.get("enabled")).and_then(|b| b.as_bool()).unwrap_or(false),
    }
}

/// Why a hotkey is not in use; sent to the Settings window.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct Problem {
    pub accelerator: String,
    /// "invalid" (cannot be parsed) or "taken" (registration refused: another app owns it).
    pub problem: &'static str,
}

#[derive(Debug, Default, Serialize)]
pub struct Status {
    pub palette: Option<Problem>,
    pub voice: Option<Problem>,
}

#[derive(Default)]
struct Bound {
    palette: Option<Shortcut>,
    voice: Option<Shortcut>,
}

/// Managed state. `bound` is only locked briefly (the shortcut handler reads it); `apply` holds
/// `applying` for the whole re-registration so two applies never interleave.
#[derive(Default)]
pub struct Hotkeys {
    bound: Mutex<Bound>,
    applying: Mutex<()>,
}

/// Which hotkey a pressed shortcut is, if any.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Which {
    Palette,
    Voice,
}

pub fn which(app: &tauri::AppHandle, sc: &Shortcut) -> Option<Which> {
    let state = app.state::<Hotkeys>();
    let bound = state.bound.lock().ok()?;
    if bound.palette.as_ref() == Some(sc) {
        Some(Which::Palette)
    } else if bound.voice.as_ref() == Some(sc) {
        Some(Which::Voice)
    } else {
        None
    }
}

fn read_settings(data_dir: &Path) -> Option<String> {
    let path = data_dir.join("settings.json");
    // A settings file is a few KB; refuse anything absurd instead of reading it whole.
    let meta = std::fs::metadata(&path).ok()?;
    if meta.len() > 1_000_000 {
        return None;
    }
    std::fs::read_to_string(path).ok()
}

/// The mute hotkey (lib.rs MUTE_SHORTCUT) is registered first and never given away.
pub const RESERVED: &str = "Control+Alt+M";

fn problem(accelerator: &str, p: &'static str) -> Option<Problem> {
    Some(Problem { accelerator: accelerator.to_string(), problem: p })
}

/// Which hotkeys to bind: `(palette, voice)`. The palette hotkey always, so the user is never
/// left without a way in; the voice hotkey when the mode wants it and voice is on.
fn plan(usage: Usage, voice_enabled: bool) -> (bool, bool) {
    (true, usage.voice() && voice_enabled)
}

/// Read settings.json and bind what it asks for. Safe to call again at any time.
///
/// Both changing hotkeys are released before either is registered, so swapping the two keys
/// works in one go. The palette hotkey is never left unbound: if the wanted one is refused, the
/// old one (then the default) is taken back.
pub fn apply(app: &tauri::AppHandle) -> Status {
    let state = app.state::<Hotkeys>();
    let _serial = state.applying.lock().unwrap_or_else(|p| p.into_inner());
    let wanted = wanted_from_json(crate::sidecar::data_dir().ok().and_then(|d| read_settings(&d)).as_deref());
    let (palette_now, voice_now) = match state.bound.lock() {
        Ok(b) => (b.palette, b.voice),
        Err(_) => (None, None),
    };
    let reserved: Option<Shortcut> = RESERVED.parse().ok();
    let gs = app.global_shortcut();
    let mut status = Status::default();

    let palette_want = wanted.palette.parse::<Shortcut>().ok().filter(|s| Some(*s) != reserved);
    let (palette_on, voice_on) = plan(wanted.usage, wanted.voice_enabled);
    let mut voice_want = None;
    if voice_on {
        voice_want = wanted.voice.parse::<Shortcut>().ok().filter(|s| Some(*s) != reserved);
        if voice_want.is_none() {
            status.voice = problem(&wanted.voice, "invalid");
        }
    }
    if palette_on && palette_want.is_none() {
        status.palette = problem(&wanted.palette, "invalid");
    }
    if palette_on && voice_want.is_some() && voice_want == palette_want {
        // Two hotkeys on one key (only a hand-edited file: the daemon refuses it): the palette wins.
        voice_want = None;
        status.voice = problem(&wanted.voice, "taken");
    }

    // Release what changes. An invalid wanted palette keeps the current one bound.
    let palette_target = if palette_on { palette_want.or(palette_now) } else { None };
    if let Some(p) = palette_now.filter(|p| Some(*p) != palette_target) {
        let _ = gs.unregister(p);
    }
    if let Some(v) = voice_now.filter(|v| Some(*v) != voice_want) {
        let _ = gs.unregister(v);
    }

    // The first candidate that registers; a refused first candidate is reported as "taken".
    let bind_palette = |candidates: &[Option<Shortcut>], status: &mut Status| -> Option<Shortcut> {
        for (i, candidate) in candidates.iter().enumerate() {
            let Some(c) = *candidate else { continue };
            match gs.register(c) {
                Ok(()) => return Some(c),
                Err(e) => {
                    eprintln!("[hotkeys] palette hotkey not registered: {e}");
                    if i == 0 {
                        status.palette = problem(&wanted.palette, "taken");
                    }
                }
            }
        }
        eprintln!("[hotkeys] no palette hotkey could be registered; the tray menu still works");
        None
    };

    let mut palette = palette_now.filter(|p| Some(*p) == palette_target);
    if palette.is_none() && palette_on {
        palette = bind_palette(&[palette_target, palette_now, DEFAULT_PALETTE.parse().ok()], &mut status);
    }

    let mut voice = voice_now.filter(|v| Some(*v) == voice_want);
    if voice.is_none() {
        if let Some(v) = voice_want {
            if Some(v) == palette {
                // The palette fell back onto the voice key.
                status.voice = problem(&wanted.voice, "taken");
            } else {
                match gs.register(v) {
                    Ok(()) => voice = Some(v),
                    Err(e) => {
                        eprintln!("[hotkeys] voice hotkey not registered: {e}");
                        status.voice = problem(&wanted.voice, "taken");
                    }
                }
            }
        }
    }

    if let Ok(mut b) = state.bound.lock() {
        *b = Bound { palette, voice };
    }
    status
}

/// Settings asks the shell to pick up saved hotkeys (or just reports their state). No arguments:
/// the shell reads the file the daemon validated.
#[tauri::command]
pub async fn apply_hotkeys(app: tauri::AppHandle, window: tauri::Window) -> Result<Status, String> {
    if window.label() != "settings" && window.label() != "main" {
        return Err("not allowed".into());
    }
    Ok(apply(&app))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_without_a_file_or_a_hotkeys_section() {
        let d = Wanted { palette: DEFAULT_PALETTE.into(), voice: DEFAULT_VOICE.into(), usage: Usage::Both, voice_enabled: false };
        assert_eq!(wanted_from_json(None), d);
        assert_eq!(wanted_from_json(Some("{\"voice\":{}}")), d);
        assert_eq!(wanted_from_json(Some("not json")), d);
    }

    #[test]
    fn takes_the_saved_hotkeys() {
        let w = wanted_from_json(Some(r#"{"hotkeys":{"palette":"Alt+K","voice":"Control+Alt+J"}}"#));
        assert_eq!(w, Wanted { palette: "Alt+K".into(), voice: "Control+Alt+J".into(), usage: Usage::Both, voice_enabled: false });
    }

    /// Producer → consumer: the daemon writes this file (store.test.ts checks its own output
    /// equals it), and the shell must read the same mode and keys from it.
    #[test]
    fn reads_a_settings_file_the_daemon_wrote() {
        let w = wanted_from_json(Some(include_str!("../fixtures/settings-daemon-written.json")));
        assert_eq!(w, Wanted { palette: "Alt+K".into(), voice: "PageUp".into(), usage: Usage::Voice, voice_enabled: true });
        // A bare key the daemon accepted is one the shell can register.
        assert!(w.voice.parse::<Shortcut>().is_ok());
        assert_eq!(plan(w.usage, w.voice_enabled), (true, true));
    }

    /// Regression (live test 2026-12-10): voice only must never release the palette hotkey.
    #[test]
    fn palette_hotkey_is_bound_in_every_mode_voice_only_while_voice_is_on() {
        for usage in [Usage::Keyboard, Usage::Voice, Usage::Both] {
            for enabled in [true, false] {
                assert!(plan(usage, enabled).0, "{usage:?} {enabled}");
            }
        }
        assert_eq!(plan(Usage::Voice, true), (true, true));
        assert_eq!(plan(Usage::Both, true), (true, true));
        assert_eq!(plan(Usage::Keyboard, true), (true, false));
        // Voice off: PageUp stays free for every other app.
        assert_eq!(plan(Usage::Both, false), (true, false));
        assert_eq!(plan(Usage::Voice, false), (true, false));
    }

    #[test]
    fn reads_voice_enabled_default_off() {
        assert!(!wanted_from_json(Some("{}")).voice_enabled);
        assert!(!wanted_from_json(Some(r#"{"voice":{"enabled":"yes"}}"#)).voice_enabled);
        assert!(wanted_from_json(Some(r#"{"voice":{"enabled":true}}"#)).voice_enabled);
    }

    #[test]
    fn usage_picks_which_hotkeys_are_bound() {
        let usage = |json: &str| wanted_from_json(Some(json)).usage;
        assert_eq!(usage(r#"{"usage":"keyboard"}"#), Usage::Keyboard);
        assert_eq!(usage(r#"{"usage":"voice"}"#), Usage::Voice);
        assert_eq!(usage(r#"{"usage":"both"}"#), Usage::Both);
        // An older file, or anything unknown, keeps both hotkeys (the behaviour before `usage`).
        for other in [r#"{}"#, r#"{"usage":"Voice"}"#, r#"{"usage":1}"#, r#"{"usage":null}"#] {
            assert_eq!(usage(other), Usage::Both, "{other}");
        }
        assert!(!Usage::Keyboard.voice());
        assert!(Usage::Voice.voice());
        assert!(Usage::Both.voice());
    }

    #[test]
    fn malformed_values_fall_back_per_key() {
        let long = "A".repeat(65);
        let text = format!(r#"{{"hotkeys":{{"palette":1,"voice":"{long}"}}}}"#);
        assert_eq!(
            wanted_from_json(Some(&text)),
            Wanted { palette: DEFAULT_PALETTE.into(), voice: DEFAULT_VOICE.into(), usage: Usage::Both, voice_enabled: false }
        );
    }

    /// Every key the daemon schema allows (schema.ts HOTKEY_KEYS) with every modifier, in the
    /// canonical order, parses here: the three grammars stay in step.
    #[test]
    fn every_schema_key_parses_with_all_modifiers() {
        let mut keys: Vec<String> = ('A'..='Z').chain('0'..='9').map(|c| c.to_string()).collect();
        keys.extend((1..=20).map(|n| format!("F{n}")));
        keys.extend(
            [
                "Space", "Enter", "Tab", "Backspace", "Delete", "Home", "End", "PageUp", "PageDown", "Up", "Down",
                "Left", "Right", "Comma", "Period", "Slash", "Semicolon", "Quote", "BracketLeft", "BracketRight",
                "Backslash", "Minus", "Equal", "Backquote",
            ]
            .map(String::from),
        );
        for k in keys {
            for mods in ["Alt+", "CommandOrControl+Control+Alt+Shift+", "Control+Shift+"] {
                let acc = format!("{mods}{k}");
                assert!(acc.parse::<Shortcut>().is_ok(), "{acc} does not parse");
            }
        }
    }

    #[test]
    fn the_defaults_parse() {
        assert!(DEFAULT_PALETTE.parse::<Shortcut>().is_ok());
        assert!(DEFAULT_VOICE.parse::<Shortcut>().is_ok());
        assert!("CommandOrControl+Shift+Period".parse::<Shortcut>().is_ok());
        assert!("Alt+Up".parse::<Shortcut>().is_ok());
        // Keys the schema allows without a modifier (HOTKEY_BARE_KEYS).
        for k in ["PageUp", "PageDown", "F1", "F13", "F20"] {
            assert!(k.parse::<Shortcut>().is_ok(), "{k} does not parse");
        }
    }
}
