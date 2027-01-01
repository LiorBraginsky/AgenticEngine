use std::path::Path;
use std::sync::Mutex;

use serde::Serialize;
use tauri::Manager;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};

pub const DEFAULT_PALETTE: &str = "CommandOrControl+Shift+Space";
pub const DEFAULT_VOICE: &str = "CommandOrControl+Control+O";
const MAX_LEN: usize = 64;

#[derive(Debug, PartialEq, Eq)]
pub struct Wanted {
    pub palette: String,
    pub voice: String,
}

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
    }
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct Problem {
    pub accelerator: String,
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

#[derive(Default)]
pub struct Hotkeys {
    bound: Mutex<Bound>,
    applying: Mutex<()>,
}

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
    let meta = std::fs::metadata(&path).ok()?;
    if meta.len() > 1_000_000 {
        return None;
    }
    std::fs::read_to_string(path).ok()
}

pub const RESERVED: &str = "Control+Alt+M";

fn problem(accelerator: &str, p: &'static str) -> Option<Problem> {
    Some(Problem { accelerator: accelerator.to_string(), problem: p })
}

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
    let mut voice_want = wanted.voice.parse::<Shortcut>().ok().filter(|s| Some(*s) != reserved);
    if voice_want.is_none() {
        status.voice = problem(&wanted.voice, "invalid");
    }
    if palette_want.is_none() {
        status.palette = problem(&wanted.palette, "invalid");
    }
    if voice_want.is_some() && voice_want == palette_want {
        voice_want = None;
        status.voice = problem(&wanted.voice, "taken");
    }

    let palette_target = palette_want.or(palette_now);
    if let Some(p) = palette_now.filter(|p| Some(*p) != palette_target) {
        let _ = gs.unregister(p);
    }
    if let Some(v) = voice_now.filter(|v| Some(*v) != voice_want) {
        let _ = gs.unregister(v);
    }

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
    if palette.is_none() {
        palette = bind_palette(&[palette_target, palette_now, DEFAULT_PALETTE.parse().ok()], &mut status);
    }

    let mut voice = voice_now.filter(|v| Some(*v) == voice_want);
    if voice.is_none() {
        if let Some(v) = voice_want {
            if Some(v) == palette {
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

    crate::sidecar::log_line(&summary(palette.is_some(), voice.is_some(), &status));
    if let Ok(mut b) = state.bound.lock() {
        *b = Bound { palette, voice };
    }
    status
}

fn summary(palette_bound: bool, voice_bound: bool, status: &Status) -> String {
    let why = |p: &Option<Problem>| p.as_ref().map(|p| p.problem).unwrap_or("not registered");
    let palette = if palette_bound {
        match &status.palette {
            Some(p) => format!("bound to a fallback (wanted one {})", p.problem),
            None => "bound".to_string(),
        }
    } else {
        format!("NOT bound ({})", why(&status.palette))
    };
    let voice = if voice_bound {
        "bound".to_string()
    } else {
        format!("NOT bound ({})", why(&status.voice))
    };
    format!("hotkeys: palette {palette}, voice {voice}")
}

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
    fn summary_says_what_is_bound_and_why_not_without_the_keys() {
        let ok = Status::default();
        assert_eq!(summary(true, true, &ok), "hotkeys: palette bound, voice bound");
        assert_eq!(summary(true, false, &ok), "hotkeys: palette bound, voice NOT bound (not registered)");
        let taken = Status { palette: None, voice: problem("Alt+Shift+J", "taken") };
        let line = summary(true, false, &taken);
        assert_eq!(line, "hotkeys: palette bound, voice NOT bound (taken)");
        assert!(!line.contains("Alt"));
        let fallback = Status { palette: problem("Alt+K", "taken"), voice: None };
        assert_eq!(summary(true, true, &fallback), "hotkeys: palette bound to a fallback (wanted one taken), voice bound");
        assert_eq!(summary(false, false, &fallback), "hotkeys: palette NOT bound (taken), voice NOT bound (not registered)");
    }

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
    fn reads_a_settings_file_the_daemon_wrote() {
        let w = wanted_from_json(Some(include_str!("../fixtures/settings-daemon-written.json")));
        assert_eq!(w, Wanted { palette: "Alt+K".into(), voice: "PageUp".into() });
        assert!(w.voice.parse::<Shortcut>().is_ok());
    }

    #[test]
    fn neither_the_voice_switch_nor_the_main_way_changes_the_shortcuts() {
        let both = Wanted { palette: "Alt+K".into(), voice: "Alt+J".into() };
        for usage in ["keyboard", "voice", "both"] {
            for enabled in ["true", "false", "\"yes\""] {
                let text = format!(r#"{{"usage":"{usage}","voice":{{"enabled":{enabled}}},"hotkeys":{{"palette":"Alt+K","voice":"Alt+J"}}}}"#);
                assert_eq!(wanted_from_json(Some(&text)), both, "{text}");
            }
        }
    }

    #[test]
    fn a_settings_file_over_one_megabyte_is_not_read() {
        let dir = std::env::temp_dir().join(format!("hotkeys-size-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let settings = r#"{"hotkeys":{"palette":"Alt+K"}}"#;
        let padded = |size: usize| format!("{settings}{}", " ".repeat(size - settings.len()));
        let file = dir.join("settings.json");
        std::fs::write(&file, padded(1_000_000)).unwrap();
        let largest_accepted = read_settings(&dir);
        std::fs::write(&file, padded(1_000_001)).unwrap();
        let oversized = read_settings(&dir);
        std::fs::remove_file(&file).unwrap();
        std::fs::remove_dir(&dir).unwrap();
        assert_eq!(wanted_from_json(largest_accepted.as_deref()).palette, "Alt+K");
        assert!(oversized.is_none(), "an oversized settings file was read");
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
        for k in ["PageUp", "PageDown", "F1", "F13", "F20"] {
            assert!(k.parse::<Shortcut>().is_ok(), "{k} does not parse");
        }
    }
}
