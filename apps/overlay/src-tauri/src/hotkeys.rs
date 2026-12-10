//! The two global hotkeys (palette, quick voice), editable in Settings.
//!
//! Source of truth: `hotkeys` in `<dataDir>/settings.json`, written (and validated) by the
//! daemon's PUT /settings. The shell reads that file itself, at start and when the webview asks
//! (`apply_hotkeys`, no arguments), so it works before the daemon is up and a webview cannot
//! hand the shell an arbitrary shortcut. The file is still untrusted input here: anything
//! missing, oversized or unparsable falls back to the default.
//!
//! The palette hotkey is never left unbound: if a new one cannot be registered (another app owns
//! it), the previous one is kept. The voice hotkey is simply off in that case.

use std::path::Path;
use std::sync::Mutex;

use serde::Serialize;
use tauri::Manager;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};

pub const DEFAULT_PALETTE: &str = "CommandOrControl+Shift+Space";
pub const DEFAULT_VOICE: &str = "Alt+Shift+Space";
const MAX_LEN: usize = 64;

#[derive(Debug, PartialEq, Eq)]
pub struct Wanted {
    pub palette: String,
    pub voice: String,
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
    Wanted { palette: pick("palette", DEFAULT_PALETTE), voice: pick("voice", DEFAULT_VOICE) }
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

/// One hotkey: keep it, or swap it for the wanted one. Returns what is bound now and why the
/// wanted one is not, if it is not.
fn rebind(
    app: &tauri::AppHandle,
    current: Option<Shortcut>,
    wanted: &str,
    keep_old_on_failure: bool,
) -> (Option<Shortcut>, Option<Problem>) {
    let problem = |p: &'static str| Some(Problem { accelerator: wanted.to_string(), problem: p });
    let Ok(next) = wanted.parse::<Shortcut>() else {
        return (current, problem("invalid"));
    };
    if current.as_ref() == Some(&next) {
        return (current, None);
    }
    let gs = app.global_shortcut();
    if let Some(old) = &current {
        let _ = gs.unregister(*old);
    }
    match gs.register(next) {
        Ok(()) => (Some(next), None),
        Err(e) => {
            eprintln!("[hotkeys] {wanted} not registered: {e}");
            let kept = match current {
                Some(old) if keep_old_on_failure && gs.register(old).is_ok() => Some(old),
                _ => None,
            };
            (kept, problem("taken"))
        }
    }
}

/// Read settings.json and bind what it asks for. Safe to call again at any time.
pub fn apply(app: &tauri::AppHandle) -> Status {
    let state = app.state::<Hotkeys>();
    let _serial = state.applying.lock().unwrap_or_else(|p| p.into_inner());
    let wanted = wanted_from_json(crate::sidecar::data_dir().ok().and_then(|d| read_settings(&d)).as_deref());
    let (palette_now, voice_now) = match state.bound.lock() {
        Ok(b) => (b.palette, b.voice),
        Err(_) => (None, None),
    };
    // The palette must always open: if neither the wanted nor the old one can be bound (first
    // start with a taken custom key), fall back to the default.
    let (mut palette, palette_problem) = rebind(app, palette_now, &wanted.palette, true);
    if palette.is_none() {
        palette = rebind(app, None, DEFAULT_PALETTE, false).0;
    }
    let (voice, voice_problem) = if palette.is_some() && wanted.voice.parse::<Shortcut>().ok() == palette {
        // Two hotkeys on one key: the palette wins (the daemon refuses this, so only a hand-edited file).
        if let Some(old) = voice_now {
            let _ = app.global_shortcut().unregister(old);
        }
        (None, Some(Problem { accelerator: wanted.voice.clone(), problem: "taken" }))
    } else {
        rebind(app, voice_now, &wanted.voice, false)
    };
    let status = Status { palette: palette_problem, voice: voice_problem };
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
        let d = Wanted { palette: DEFAULT_PALETTE.into(), voice: DEFAULT_VOICE.into() };
        assert_eq!(wanted_from_json(None), d);
        assert_eq!(wanted_from_json(Some("{\"voice\":{}}")), d);
        assert_eq!(wanted_from_json(Some("not json")), d);
    }

    #[test]
    fn takes_the_saved_hotkeys() {
        let w = wanted_from_json(Some(r#"{"hotkeys":{"palette":"Alt+K","voice":"Control+Alt+J"}}"#));
        assert_eq!(w, Wanted { palette: "Alt+K".into(), voice: "Control+Alt+J".into() });
    }

    #[test]
    fn malformed_values_fall_back_per_key() {
        let long = "A".repeat(65);
        let text = format!(r#"{{"hotkeys":{{"palette":1,"voice":"{long}"}}}}"#);
        assert_eq!(
            wanted_from_json(Some(&text)),
            Wanted { palette: DEFAULT_PALETTE.into(), voice: DEFAULT_VOICE.into() }
        );
    }

    #[test]
    fn the_defaults_parse() {
        assert!(DEFAULT_PALETTE.parse::<Shortcut>().is_ok());
        assert!(DEFAULT_VOICE.parse::<Shortcut>().is_ok());
        assert!("CommandOrControl+Shift+Period".parse::<Shortcut>().is_ok());
        assert!("Alt+Up".parse::<Shortcut>().is_ok());
    }
}
