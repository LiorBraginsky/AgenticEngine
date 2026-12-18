use tauri::menu::{CheckMenuItem, Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{Emitter, Manager, RunEvent, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

mod hotkeys;
mod login_item;
mod reset;
mod sidecar;

/// voice: the tray "Mute microphone" state, readable by the webview at load so a reload never
/// shows a checked tray item while the mic is live (the check mark alone is not readable from JS).
#[derive(Default)]
struct VoiceMute(std::sync::atomic::AtomicBool);

#[tauri::command]
fn voice_muted(state: tauri::State<'_, VoiceMute>) -> bool {
    state.0.load(std::sync::atomic::Ordering::SeqCst)
}

/// voice: the tray's "Mute microphone" item, kept so the mute hotkey can flip its check mark.
#[derive(Default)]
struct MuteItem(std::sync::Mutex<Option<CheckMenuItem<tauri::Wry>>>);

/// voice: global push-to-mute. Control+Option+M on macOS (Ctrl+Alt+M elsewhere): rarely taken
/// by other apps, "M" for mute. It does exactly what the tray item does.
const MUTE_SHORTCUT: &str = hotkeys::RESERVED;

/// One place that sets the mute state: the tray click passes the item's new check state, the
/// hotkey passes None (toggle). The webview gets "voice-mute" (bool) and closes or reopens the mic.
fn set_voice_mute(app: &tauri::AppHandle, checked: Option<bool>) {
    let state = app.state::<VoiceMute>();
    let muted = checked.unwrap_or_else(|| !state.0.load(std::sync::atomic::Ordering::SeqCst));
    state.0.store(muted, std::sync::atomic::Ordering::SeqCst);
    if checked.is_none() {
        if let Ok(guard) = app.state::<MuteItem>().0.lock() {
            if let Some(item) = guard.as_ref() {
                let _ = item.set_checked(muted);
            }
        }
    }
    let _ = app.emit_to("main", "voice-mute", muted);
}

/// voice: the companion's click and menu set the same mute as the tray item and its hotkey, so
/// the tray's check mark never says "muted" over an open mic, or the reverse.
#[tauri::command]
fn mute_voice(app: tauri::AppHandle, window: tauri::Window, muted: bool) -> Result<bool, String> {
    if window.label() != "main" {
        return Err("not allowed".into());
    }
    if app.state::<VoiceMute>().0.load(std::sync::atomic::Ordering::SeqCst) != muted {
        set_voice_mute(&app, None);
    }
    Ok(muted)
}

/// voice: the main window is the quick-voice pill (set by the webview). The palette hotkey must
/// then grow the pill into the palette, never treat it as "the focused palette" and hide it,
/// which would end the conversation.
#[derive(Default)]
struct PillMode(std::sync::atomic::AtomicBool);

#[tauri::command]
fn set_pill_mode(window: tauri::Window, state: tauri::State<'_, PillMode>, on: bool) -> Result<(), String> {
    if window.label() != "main" {
        return Err("not allowed".into());
    }
    state.0.store(on, std::sync::atomic::Ordering::SeqCst);
    Ok(())
}

/// voice: as the companion, the main window paints only an orb and its bubble, so it drops its
/// glass and shadow; as the palette or the pill it has them again, as in tauri.conf.json.
#[tauri::command]
fn set_window_bare(window: tauri::Window, bare: bool) -> Result<(), String> {
    use tauri::window::{Effect, EffectState, EffectsBuilder};
    if window.label() != "main" {
        return Err("not allowed".into());
    }
    let effects = if bare {
        None
    } else {
        Some(EffectsBuilder::new().effect(Effect::Popover).state(EffectState::Active).radius(12.0).build())
    };
    window.set_effects(effects).map_err(|e| e.to_string())?;
    window.set_shadow(!bare).map_err(|e| e.to_string())
}

/// The palette hotkey toggles: it hides a focused palette, and shows it otherwise. A pill is
/// never "the palette", focused or not: the hotkey grows it into the palette (voice keeps going).
fn palette_hotkey_hides(pill: bool, visible: bool, focused: bool) -> bool {
    !pill && visible && focused
}

#[cfg(test)]
mod tests {
    use super::{centered_in, monitor_at_cursor, palette_hotkey_hides, rect_in_points, Rect};

    #[test]
    fn a_focused_pill_is_expanded_not_hidden() {
        assert!(!palette_hotkey_hides(true, true, true));
        assert!(!palette_hotkey_hides(true, true, false));
    }

    #[test]
    fn a_focused_palette_is_hidden_otherwise_shown() {
        assert!(palette_hotkey_hides(false, true, true));
        assert!(!palette_hotkey_hides(false, true, false));
        assert!(!palette_hotkey_hides(false, false, false));
    }

    // In tao's macOS units: a 2x MacBook at 0,0 (1728×1117 pt) and a 1x monitor to its right at
    // 1728 pt (2560×1440 pt). The same pair as the overlay's e2e and active-monitor tests.
    fn two_monitors() -> Vec<Rect> {
        vec![
            rect_in_points(0.0, 0.0, 3456.0, 2234.0, 2.0),
            rect_in_points(1728.0, 0.0, 2560.0, 1440.0, 1.0),
        ]
    }

    #[test]
    fn the_pointer_on_the_second_monitor_picks_it_on_a_retina_primary() {
        // The pointer at (2500 pt, 600 pt) arrives × the primary's scale (2).
        assert_eq!(monitor_at_cursor((5000.0, 1200.0), 2.0, &two_monitors()), Some(1));
        // (1000 pt, 600 pt) is on the MacBook. Compared raw (2000, 1200) it would be the second.
        assert_eq!(monitor_at_cursor((2000.0, 1200.0), 2.0, &two_monitors()), Some(0));
        // The shared edge belongs to the monitor that starts there.
        assert_eq!(monitor_at_cursor((3456.0, 0.0), 2.0, &two_monitors()), Some(1));
    }

    #[test]
    fn a_pointer_on_no_monitor_or_a_zero_scale_does_not_panic() {
        assert_eq!(monitor_at_cursor((-10.0, -10.0), 2.0, &two_monitors()), None);
        assert_eq!(monitor_at_cursor((100.0, 100.0), 0.0, &two_monitors()), Some(0));
        assert_eq!(rect_in_points(10.0, 20.0, 30.0, 40.0, 0.0), Rect { x: 10.0, y: 20.0, w: 30.0, h: 40.0 });
    }

    #[test]
    fn settings_is_centred_in_the_second_monitors_work_area() {
        // Work area of the second monitor: below its 25 pt menu bar.
        let area = rect_in_points(1728.0, 25.0, 2560.0, 1415.0, 1.0);
        assert_eq!(centered_in(area, 820.0, 640.0), (1728.0 + 870.0, 25.0 + 387.5));
    }

    #[test]
    fn a_monitor_left_of_or_above_the_primary_has_a_negative_origin() {
        let left = rect_in_points(-1920.0, -200.0, 1920.0, 1080.0, 1.0);
        assert_eq!(monitor_at_cursor((-200.0, 100.0), 2.0, &[two_monitors()[0], left]), Some(1));
        assert_eq!(centered_in(left, 820.0, 640.0), (-1920.0 + 550.0, -200.0 + 220.0));
    }

    #[test]
    fn a_window_larger_than_the_area_keeps_its_top_left_on_screen() {
        let small = Rect { x: 100.0, y: 50.0, w: 600.0, h: 400.0 };
        assert_eq!(centered_in(small, 820.0, 640.0), (100.0, 50.0));
    }
}

/// "Restart Engine" on the widget's error card: start the bundled daemon again if it is down
/// and nothing watches it. Takes no input; returns starting | running | unavailable | failed.
/// Blocking work (a TCP probe, a spawn) runs off the main thread.
#[tauri::command]
async fn restart_daemon(app: tauri::AppHandle) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || sidecar::restart(&app).as_str().to_string())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn hide_panel(window: tauri::Window) {
    let _ = window.hide();
}

/// Read the per-install auth token minted by the daemon (spec §3.2, ADR-0003 p.5) from
/// `<dataDir>/auth-token` (dataDir as in `resolveDataDir`, packages/kernel/src/platform/data-dir.ts).
/// When we just started the bundled daemon, its first run may not have minted the token yet,
/// so wait for the file (off the main thread) instead of failing the window's boot.
#[tauri::command]
async fn read_auth_token(app: tauri::AppHandle) -> Result<String, String> {
    let path = sidecar::data_dir()?.join("auth-token");
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<sidecar::Sidecar>();
        // Waits only while the daemon we started is alive; a dev daemon's token already exists.
        // Ordering: `setup` (which runs sidecar::start) runs on the main thread before any IPC
        // is served, so the child is stored before the first call. Keep `start` there.
        let wait = if state.is_running() { sidecar::TOKEN_WAIT } else { std::time::Duration::ZERO };
        sidecar::read_token(&path, wait, || state.is_running())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Shared tray-mutation sink (Demo-1 fix, Step 6): sets the glyph + tooltip on
/// "main-tray". Called from BOTH the JS-invokable command below (kept for a future
/// JS-driven "busy") AND the Rust-side TCP health-poll thread spawned in `setup()`.
/// `set_title`/`set_tooltip` self-proxy to the main thread (tauri-2.11.2
/// `tray/mod.rs` `run_item_main_thread!`), so calling this from a background
/// thread is safe without an explicit `run_on_main_thread`.
fn apply_tray_status(app: &tauri::AppHandle, status: &str) {
    let Some(tray) = app.tray_by_id("main-tray") else {
        return;
    };
    let (glyph, tip) = match status {
        "connected" => ("●", "AgenticEngine — connected"),
        "busy" => ("◐", "AgenticEngine — working…"),
        _ => ("○", "AgenticEngine — daemon unreachable"),
    };
    let _ = tray.set_title(Some(glyph));
    let _ = tray.set_tooltip(Some(tip));
}

/// Read-only status sink for the tray. Kept registered (thin wrapper over
/// `apply_tray_status`) for a future JS-driven "busy" state; tray liveness
/// (connected/disconnected) is now driven solely by the Rust TCP poll below
/// (ADR-0006 p.4 — the deferred menu-bar status indicator; Demo-1 fix Step 6).
#[tauri::command]
fn set_tray_status(app: tauri::AppHandle, status: String) {
    apply_tray_status(&app, &status);
}

/// Show a user-facing window (memory, settings): re-show the hidden webview, or build
/// it from its tauri.conf.json entry the first time. These windows hide on close (see
/// `on_window_event`), so the same webview is reused.
///
/// `section` (Settings only) asks the page to bring one card into view: an event to a live
/// page, or a `#section` on the URL of a page being built (it may not listen yet).
fn show_window(app: &tauri::AppHandle, label: &str, section: Option<&str>) {
    if let Some(win) = app.get_webview_window(label) {
        // Opened from hidden: on the monitor the user works on (the pointer's). A window that is
        // already on screen (or minimized) stays where the user left it and only comes forward.
        if !win.is_visible().unwrap_or(true) && !win.is_minimized().unwrap_or(false) {
            center_on_pointer_monitor(&win, true);
        }
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        if let Some(sec) = section {
            let _ = win.emit("settings://focus", serde_json::json!({ "section": sec }));
        }
    } else if let Some(mut cfg) = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == label)
        .cloned()
    {
        if let (Some(sec), tauri::WebviewUrl::App(path)) = (section, &cfg.url) {
            let with_hash = format!("{}#{}", path.display(), sec);
            cfg.url = tauri::WebviewUrl::App(with_hash.into());
        }
        if let Ok(win) = WebviewWindowBuilder::from_config(app, &cfg).and_then(|b| b.build()) {
            center_on_pointer_monitor(&win, true);
            let _ = win.show();
            let _ = win.set_focus();
        }
    }
}

/// A rectangle in points (macOS logical units): a monitor, or its work area.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Rect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

/// A tao rectangle (points × the monitor's OWN scale) back in points.
fn rect_in_points(x: f64, y: f64, w: f64, h: f64, scale: f64) -> Rect {
    let s = if scale > 0.0 { scale } else { 1.0 };
    Rect { x: x / s, y: y / s, w: w / s, h: h / s }
}

/// Which monitor holds the pointer. `cursor` is as tao reports it on macOS: points × the PRIMARY
/// monitor's scale. `monitors` are in points. Same rule as `monitorAtCursor` in
/// lifecycle/active-monitor.ts.
fn monitor_at_cursor(cursor: (f64, f64), primary_scale: f64, monitors: &[Rect]) -> Option<usize> {
    let ps = if primary_scale > 0.0 { primary_scale } else { 1.0 };
    let (cx, cy) = (cursor.0 / ps, cursor.1 / ps);
    monitors.iter().position(|m| cx >= m.x && cx < m.x + m.w && cy >= m.y && cy < m.y + m.h)
}

/// Top-left that centres a `w` × `h` window in `area` (all in points). A window larger than the
/// area keeps its top-left inside it, so the title bar stays reachable.
fn centered_in(area: Rect, w: f64, h: f64) -> (f64, f64) {
    (area.x + ((area.w - w) / 2.0).max(0.0), area.y + ((area.h - h) / 2.0).max(0.0))
}

/// Centre a window on the monitor under the mouse pointer: the one the user works on (live
/// test 2026-12-10: windows only ever opened on the main monitor). Falls back to `center()`,
/// which uses the window's current monitor.
///
/// Matched in points (tao 0.38 on macOS): the cursor comes in points × the PRIMARY monitor's scale,
/// each monitor's rect in its points × its OWN scale, and `monitor_from_point` compares raw points,
/// so it misses on Retina.
///
/// `keep_on_same_monitor`: a window that already sits on that monitor is left where it is, so
/// Settings and Memory reopen where the user dragged them unless the pointer is on another monitor.
fn center_on_pointer_monitor(win: &tauri::WebviewWindow, keep_on_same_monitor: bool) {
    let monitor = (|| {
        let cursor = win.cursor_position().ok()?;
        let ps = win.primary_monitor().ok().flatten().map_or(1.0, |m| m.scale_factor());
        let all = win.available_monitors().ok()?;
        let rects: Vec<Rect> = all
            .iter()
            .map(|m| {
                let (p, s) = (m.position(), m.size());
                rect_in_points(p.x as f64, p.y as f64, s.width as f64, s.height as f64, m.scale_factor())
            })
            .collect();
        let i = monitor_at_cursor((cursor.x, cursor.y), ps, &rects)?;
        all.into_iter().nth(i)
    })();
    let (Some(m), Ok(size), Ok(own_scale)) = (monitor, win.outer_size(), win.scale_factor()) else {
        let _ = win.center();
        return;
    };
    if keep_on_same_monitor {
        let here = win.current_monitor().ok().flatten();
        if here.is_some_and(|c| c.position() == m.position() && c.size() == m.size()) {
            return;
        }
    }
    // In logical units (macOS points): monitors with different scale factors share that space,
    // and a PhysicalPosition would be converted with the window's old monitor's scale.
    let a = m.work_area();
    let area = rect_in_points(
        a.position.x as f64,
        a.position.y as f64,
        a.size.width as f64,
        a.size.height as f64,
        m.scale_factor(),
    );
    let own = if own_scale > 0.0 { own_scale } else { 1.0 };
    let (x, y) = centered_in(area, size.width as f64 / own, size.height as f64 / own);
    let _ = win.set_position(tauri::LogicalPosition::new(x, y));
}

/// Open Settings or Memory from the palette, or bring the palette itself up (a speak-first card's
/// action: the webview has no focus permission, and the hotkey path is Rust's too). Only these
/// three labels are accepted, so the webview cannot reach any other window through this command.
#[tauri::command]
fn open_window(
    app: tauri::AppHandle,
    window: tauri::Window,
    label: String,
    section: Option<String>,
) -> Result<(), String> {
    // Only the palette (main window) may open other windows.
    if window.label() != "main" {
        return Err("not allowed".into());
    }
    // Allowlisted: the section ends up in a URL fragment and an event payload.
    let section = match (label.as_str(), section.as_deref()) {
        (_, None) => None,
        ("settings", Some("quick-setup")) => Some("quick-setup"),
        _ => return Err("unknown section".into()),
    };
    match label.as_str() {
        "settings" | "memory" => {
            show_window(&app, &label, section);
            Ok(())
        }
        // Same placement as the palette hotkey: centred on the pointer's monitor when it was hidden.
        "main" if section.is_none() => {
            if let Some(win) = app.get_webview_window("main") {
                if !win.is_visible().unwrap_or(false) {
                    center_on_pointer_monitor(&win, false);
                }
            }
            show_window(&app, "main", None);
            Ok(())
        }
        _ => Err("unknown window".into()),
    }
}

pub fn run() {
    tauri::Builder::default()
        .manage(VoiceMute::default()) // voice: tray mute state (see voice_muted)
        .manage(MuteItem::default())
        .manage(PillMode::default())
        .manage(hotkeys::Hotkeys::default())
        .manage(sidecar::Sidecar::default())
        // Demo-1 fix (cluster 1): the memory window's native x must HIDE, not DESTROY, so
        // "Open Memory…" can re-show the SAME webview every time (a destroyed window makes
        // get_webview_window("memory") return None -> dead until restart). Keeping the webview
        // alive also lets memory.ts's liveness poll (Step 5) survive close/reopen. Filtered by
        // label so main/widget are unaffected.
        .on_window_event(|window, event| {
            if window.label() == "memory" || window.label() == "settings" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .setup(|app| {
            // Start the bundled daemon first, so it boots while the windows load.
            sidecar::start(app.handle());

            // The palette's corner orb overlaps the palette: clicks pass through it to what is under.
            if let Some(orb) = app.get_webview_window("orb") {
                let _ = orb.set_ignore_cursor_events(true);
            }

            #[cfg(desktop)]
            {
                // Palette and quick-voice hotkeys come from settings.json (hotkeys.rs): defaults
                // Cmd+Shift+Space and PageUp (not Control+Option+Space, which macOS uses to
                // switch the keyboard input source).
                let mute_shortcut: Shortcut = MUTE_SHORTCUT.parse().expect("valid accelerator string");
                let mute_trigger = mute_shortcut;
                app.handle().plugin(
                    tauri_plugin_global_shortcut::Builder::new()
                        .with_handler(move |app, sc, event| {
                            if event.state() != ShortcutState::Pressed {
                                return;
                            }
                            let which = hotkeys::which(app, sc);
                            if which == Some(hotkeys::Which::Palette) {
                                // Toggle, like a launcher: the hotkey opens the palette, and
                                // pressing it again while it has focus hides it.
                                if let Some(win) = app.get_webview_window("main") {
                                    let pill = app.state::<PillMode>().0.load(std::sync::atomic::Ordering::SeqCst);
                                    if palette_hotkey_hides(
                                        pill,
                                        win.is_visible().unwrap_or(false),
                                        win.is_focused().unwrap_or(false),
                                    ) {
                                        sidecar::log_line("hotkey fired: palette (hide)");
                                        let _ = win.hide();
                                        // The palette tracks its own visibility to route answers
                                        // inline or to the widget; tell it it was hidden here.
                                        let _ = win.emit("panel-hidden", ());
                                    } else {
                                        // Re-centre only when it was hidden, so a visible
                                        // palette does not jump when it takes focus again.
                                        if !win.is_visible().unwrap_or(false) {
                                            center_on_pointer_monitor(&win, false);
                                        }
                                        sidecar::log_line(if pill { "hotkey fired: palette (pill to window)" } else { "hotkey fired: palette (show)" });
                                        let _ = win.show();
                                        let _ = win.set_focus();
                                        // The quick-voice pill grows back into the palette.
                                        let _ = win.emit("panel-shown", ());
                                    }
                                }
                            } else if sc == &mute_trigger {
                                sidecar::log_line("hotkey fired: mute");
                                set_voice_mute(app, None);
                            } else if which == Some(hotkeys::Which::Voice) {
                                // No show/focus here: the webview sizes and shows the pill itself.
                                sidecar::log_line("hotkey fired: voice");
                                let _ = app.emit_to("main", "voice-hotkey", ());
                            }
                        })
                        .build(),
                )?;
                // Mute first: hotkeys.rs never gives its combo away (hotkeys::RESERVED).
                // Another app may own the mute combo: the tray item still works, so do not fail.
                if let Err(e) = app.global_shortcut().register(mute_shortcut) {
                    eprintln!("[voice] mute shortcut {MUTE_SHORTCUT} not registered: {e}");
                }
                let status = hotkeys::apply(app.handle());
                if status.palette.is_some() || status.voice.is_some() {
                    eprintln!("[hotkeys] not all hotkeys are in use: {status:?}");
                }
            }

            // Menu-bar tray: status indicator + "Open Memory…" / "Quit" (ADR-0006 p.4,
            // un-defers the decision). Icon-asset decision (chunk-01): asset-free — reuses
            // the app's default window icon rather than shipping new template PNGs; the
            // visible connected/error state change is driven by `set_tray_status`'s
            // `set_title` glyph, not the icon itself.
            let settings_i = MenuItem::with_id(app, "open_settings", "Settings…", true, None::<&str>)?;
            let open_i = MenuItem::with_id(app, "open_memory", "Open Memory…", true, None::<&str>)?;
            // voice: global mic mute (ADR-0020 privacy rule "global mute in the tray stops the
            // mic immediately"). The check state is the source of truth; each click emits
            // "voice-mute" (bool) to the main window, whose voice controller stops/reopens the mic.
            let mute_i = CheckMenuItem::with_id(app, "voice_mute", "Mute microphone", true, false, Some(MUTE_SHORTCUT))?;
            if let Ok(mut slot) = app.state::<MuteItem>().0.lock() {
                *slot = Some(mute_i.clone());
            }
            let quit_i = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            // "Open at Login" (off by default): offered only for a bundled .app.
            let login = login_item::context();
            if let Some((home, bundle)) = &login {
                if let Err(e) = login_item::refresh(home, bundle) {
                    eprintln!("[login-item] could not update the login agent to this app's path: {e}");
                }
            }
            let login_i = CheckMenuItem::with_id(
                app,
                "open_at_login",
                "Open at Login",
                login.is_some(),
                login.as_ref().is_some_and(|(home, _)| login_item::is_enabled(home)),
                None::<&str>,
            )?;
            let menu = Menu::with_items(app, &[&settings_i, &open_i, &login_i, &mute_i, &quit_i])?;

            let mut tray_builder = TrayIconBuilder::with_id("main-tray")
                .tooltip("AgenticEngine — connecting…")
                .menu(&menu)
                .show_menu_on_left_click(true)
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    "open_settings" => show_window(app, "settings", None),
                    "open_memory" => show_window(app, "memory", None),
                    "open_at_login" => {
                        // The native item has already toggled its check mark on click.
                        let want = login_i.is_checked().unwrap_or(false);
                        let applied = login
                            .as_ref()
                            .map(|(home, bundle)| login_item::set_enabled(home, bundle, want));
                        if !matches!(applied, Some(Ok(()))) {
                            eprintln!("[login-item] could not change Open at Login: {applied:?}");
                            let _ = login_i.set_checked(!want);
                        }
                    }
                    "voice_mute" => {
                        // The native item has already toggled its own check mark on click.
                        set_voice_mute(app, Some(mute_i.is_checked().unwrap_or(false)));
                    }
                    "quit" => app.exit(0),
                    _ => {}
                });
            if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }
            let _tray = tray_builder.build(app)?;

            // Demo-1 fix (Step 6, tray direction): the tray's ONLY liveness source is
            // this Rust-side TCP health poll — a JS poll would run in the same hidden
            // main webview whose reconnect loop was the suspected root cause in Demo-1
            // (WKWebView occlusion / App-Nap throttling), and tuning the shared agent
            // ConnectionManager would couple tray timing to agent-connection semantics
            // (forbidden by this chunk's OUT-scope). std::net only — no new crate.
            {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    use std::net::{SocketAddr, TcpStream};
                    use std::time::Duration;
                    let addr: SocketAddr =
                        sidecar::DAEMON_ADDR.parse().expect("valid daemon socket addr");
                    let mut last: Option<&str> = None;
                    loop {
                        let status = if TcpStream::connect_timeout(&addr, Duration::from_millis(1500)).is_ok()
                        {
                            "connected"
                        } else {
                            "disconnected"
                        };
                        if last != Some(status) {
                            last = Some(status);
                            apply_tray_status(&handle, status);
                        }
                        std::thread::sleep(Duration::from_secs(3));
                    }
                });
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            hotkeys::apply_hotkeys,
            hide_panel,
            mute_voice,
            open_window,
            read_auth_token,
            reset::finish_reset,
            reset::reset_engine,
            restart_daemon,
            set_pill_mode,
            set_tray_status,
            set_window_bare,
            sidecar::note_event,
            voice_muted
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                sidecar::stop(app);
            }
        });
}
