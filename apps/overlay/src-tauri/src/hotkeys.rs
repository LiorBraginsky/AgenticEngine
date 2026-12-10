//! The two global hotkeys (palette, quick voice), editable in Settings.
//!
//! Source of truth: `hotkeys` in `<dataDir>/settings.json`, written (and validated) by the
//! daemon's PUT /settings. The shell reads that file itself, at start and when the webview asks
//! (`apply_hotkeys`, no arguments), so it works before the daemon is up and a webview cannot
//! hand the shell an arbitrary shortcut. The file is still untrusted input here: anything
//! missing, oversized or unparsable falls back to the default.
//!
//! `usage` (onboarding ONB-04) says which of the two the user wants: "keyboard" binds only the
//! palette hotkey, "voice" only the voice hotkey, "both" (the default, and anything unknown) both.
//!
//! The user is never left without a hotkey: the palette hotkey, when wanted, keeps the previous one
//! (then the default) if a new one cannot be registered (another app owns it); in voice-only mode
//! the palette hotkey is bound after all if the voice hotkey cannot be. A voice hotkey that cannot
//! be registered is simply off.

use std::path::Path;
use std::sync::Mutex;

use serde::Serialize;
use tauri::Manager;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};

pub const DEFAULT_PALETTE: &str = "CommandOrControl+Shift+Space";
pub const DEFAULT_VOICE: &str = "Alt+Shift+Space";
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
    pub fn palette(self) -> bool {
        self != Usage::Voice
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
    /// settings.json `voice.enabled` (default off). Voice only with voice off cannot be used, so
    /// the palette hotkey is bound instead.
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

/// Whether the palette hotkey should be bound: whenever the usage has it, and in voice-only mode
/// when the voice hotkey cannot be used (it does not parse, or voice is off), so the user always
/// has a way in. (A voice hotkey refused by another app is handled after registering.)
fn palette_wanted(usage: Usage, voice_hotkey_valid: bool, voice_enabled: bool) -> bool {
    usage.palette() || !voice_hotkey_valid || !voice_enabled
}

/// Read settings.json and bind what it asks for. Safe to call again at any time.
///
/// Both changing hotkeys are released before either is registered, so swapping the two keys
/// works in one go. When the palette hotkey is wanted it is never left unbound: if the wanted one
/// is refused, the old one (then the default) is taken back. Voice only binds the palette hotkey
/// after all when the voice hotkey is invalid or refused, so the user always has a way in.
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
    let mut voice_want = None;
    if wanted.usage.voice() {
        voice_want = wanted.voice.parse::<Shortcut>().ok().filter(|s| Some(*s) != reserved);
        if voice_want.is_none() {
            status.voice = problem(&wanted.voice, "invalid");
        }
    }
    let palette_on = palette_wanted(wanted.usage, voice_want.is_some(), wanted.voice_enabled);
    // Report an invalid palette hotkey only when it is meant to be in use.
    if palette_on && palette_want.is_none() {
        status.palette = problem(&wanted.palette, "invalid");
    }
    if palette_on && voice_want.is_some() && voice_want == palette_want {
        // Two hotkeys on one key (only a hand-edited file: the daemon refuses it): the palette wins.
        voice_want = None;
        status.voice = problem(&wanted.voice, "taken");
    }

    // Release what changes. An invalid wanted palette keeps the current one bound; a palette
    // hotkey the usage does not want is released.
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

    // Voice only, but another app owns the voice hotkey: bind the palette hotkey after all.
    if palette.is_none() && voice.is_none() && !palette_on {
        palette = bind_palette(&[palette_want, DEFAULT_PALETTE.parse().ok()], &mut status);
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
        assert_eq!(
            w,
            Wanted { palette: "Alt+K".into(), voice: "Control+Alt+J".into(), usage: Usage::Voice, voice_enabled: true }
        );
    }

    #[test]
    fn reads_voice_enabled_default_off() {
        assert!(!wanted_from_json(Some("{}")).voice_enabled);
        assert!(!wanted_from_json(Some(r#"{"voice":{"enabled":"yes"}}"#)).voice_enabled);
        assert!(wanted_from_json(Some(r#"{"voice":{"enabled":true}}"#)).voice_enabled);
    }

    #[test]
    fn palette_hotkey_is_wanted_unless_voice_only_works() {
        // Keyboard and Both always want it.
        for (valid, enabled) in [(true, true), (true, false), (false, true), (false, false)] {
            assert!(palette_wanted(Usage::Keyboard, valid, enabled));
            assert!(palette_wanted(Usage::Both, valid, enabled));
        }
        // Voice only: released only when the voice hotkey is usable.
        assert!(!palette_wanted(Usage::Voice, true, true));
        assert!(palette_wanted(Usage::Voice, false, true), "invalid voice hotkey");
        assert!(palette_wanted(Usage::Voice, true, false), "voice is off");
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
        assert!(Usage::Keyboard.palette() && !Usage::Keyboard.voice());
        assert!(!Usage::Voice.palette() && Usage::Voice.voice());
        assert!(Usage::Both.palette() && Usage::Both.voice());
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
    }
}
