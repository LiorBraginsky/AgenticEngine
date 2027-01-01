use tauri::menu::{CheckMenuItem, Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{Emitter, Manager, RunEvent, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

mod dock_icon;
mod hotkeys;
mod login_item;
mod reset;
mod sidecar;
mod task_window;
mod title_bar;
mod tray;

#[derive(Default)]
struct VoiceMute(std::sync::atomic::AtomicBool);

#[tauri::command]
fn voice_muted(state: tauri::State<'_, VoiceMute>) -> bool {
    state.0.load(std::sync::atomic::Ordering::SeqCst)
}

#[derive(Default)]
struct MuteItem(std::sync::Mutex<Option<CheckMenuItem<tauri::Wry>>>);

const MUTE_SHORTCUT: &str = hotkeys::RESERVED;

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

#[tauri::command]
fn set_window_bare(window: tauri::Window, bare: bool) -> Result<(), String> {
    use tauri::window::{Effect, EffectState, EffectsBuilder};
    if !matches!(window.label(), "main" | "widget") {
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

fn palette_hotkey_hides(pill: bool, visible: bool, focused: bool) -> bool {
    !pill && visible && focused
}

#[cfg(test)]
mod tests {
    use super::{centered_in, monitor_at_cursor, palette_hotkey_hides, rect_in_points, titled_window_on_screen, Rect};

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

    #[test]
    fn opening_the_running_app_brings_settings_or_memory_forward_only_when_one_is_on_screen() {
        assert_eq!(titled_window_on_screen(|_| false), None);
        assert_eq!(titled_window_on_screen(|label| label == "orb" || label == "widget"), None);
        assert_eq!(titled_window_on_screen(|label| label == "memory"), Some("memory"));
        assert_eq!(titled_window_on_screen(|label| label == "orb" || label == "settings"), Some("settings"));
        assert!(["settings", "memory"].into_iter().all(crate::title_bar::has_title_bar));
    }

    fn two_monitors() -> Vec<Rect> {
        vec![
            rect_in_points(0.0, 0.0, 3456.0, 2234.0, 2.0),
            rect_in_points(1728.0, 0.0, 2560.0, 1440.0, 1.0),
        ]
    }

    #[test]
    fn the_pointer_on_the_second_monitor_picks_it_on_a_retina_primary() {
        assert_eq!(monitor_at_cursor((5000.0, 1200.0), 2.0, &two_monitors()), Some(1));
        assert_eq!(monitor_at_cursor((2000.0, 1200.0), 2.0, &two_monitors()), Some(0));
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

#[tauri::command]
async fn read_auth_token(app: tauri::AppHandle) -> Result<String, String> {
    let path = sidecar::data_dir()?.join("auth-token");
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<sidecar::Sidecar>();
        let wait = if state.is_running() { sidecar::TOKEN_WAIT } else { std::time::Duration::ZERO };
        sidecar::read_token(&path, wait, || state.is_running())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn apply_tray_status(app: &tauri::AppHandle, status: &str) {
    let Some(tray) = app.tray_by_id("main-tray") else {
        return;
    };
    let (icon, tip) = tray::look(status);
    let _ = tray.set_icon_templated(Some(icon));
    let _ = tray.set_tooltip(Some(tip));
}

fn show_palette(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let pill = app.state::<PillMode>().0.load(std::sync::atomic::Ordering::SeqCst);
        let visible = win.is_visible().unwrap_or(false);
        if !(pill && visible) {
            center_on_pointer_monitor(&win, visible);
        }
        let _ = win.show();
        let _ = win.set_focus();
        let _ = win.emit("panel-shown", ());
    }
}

#[cfg(any(target_os = "macos", test))]
fn titled_window_on_screen(is_on_screen: impl Fn(&str) -> bool) -> Option<&'static str> {
    ["settings", "memory"].into_iter().find(|label| is_on_screen(label))
}

#[cfg(target_os = "macos")]
fn reopen(app: &tauri::AppHandle) {
    let visible = |label: &str| app.get_webview_window(label).is_some_and(|win| win.is_visible().unwrap_or(false));
    match titled_window_on_screen(visible).and_then(|label| app.get_webview_window(label)) {
        Some(win) => {
            let _ = win.set_focus();
        }
        None => show_palette(app),
    }
}

fn show_window(app: &tauri::AppHandle, label: &str, section: Option<&str>) {
    if let Some(win) = app.get_webview_window(label) {
        let on_screen_as_orb = label == "main"
            && app.state::<PillMode>().0.load(std::sync::atomic::Ordering::SeqCst)
            && win.is_visible().unwrap_or(false);
        if !on_screen_as_orb && !win.is_minimized().unwrap_or(false) {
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

#[derive(Clone, Copy, Debug, PartialEq)]
struct Rect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

fn rect_in_points(x: f64, y: f64, w: f64, h: f64, scale: f64) -> Rect {
    let s = if scale > 0.0 { scale } else { 1.0 };
    Rect { x: x / s, y: y / s, w: w / s, h: h / s }
}

fn monitor_at_cursor(cursor: (f64, f64), primary_scale: f64, monitors: &[Rect]) -> Option<usize> {
    let ps = if primary_scale > 0.0 { primary_scale } else { 1.0 };
    let (cx, cy) = (cursor.0 / ps, cursor.1 / ps);
    monitors.iter().position(|m| cx >= m.x && cx < m.x + m.w && cy >= m.y && cy < m.y + m.h)
}

fn centered_in(area: Rect, w: f64, h: f64) -> (f64, f64) {
    (area.x + ((area.w - w) / 2.0).max(0.0), area.y + ((area.h - h) / 2.0).max(0.0))
}

fn center_on_pointer_monitor(win: &tauri::WebviewWindow, keep_on_same_monitor: bool) -> bool {
    if win.is_fullscreen().unwrap_or(false) {
        return false;
    }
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
        if keep_on_same_monitor && win.is_visible().unwrap_or(false) {
            return false;
        }
        return win.center().is_ok();
    };
    if keep_on_same_monitor {
        let here = win.current_monitor().ok().flatten();
        if here.is_some_and(|c| c.position() == m.position() && c.size() == m.size()) {
            return false;
        }
    }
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
    win.set_position(tauri::LogicalPosition::new(x, y)).is_ok()
}

#[tauri::command]
fn open_window(
    app: tauri::AppHandle,
    window: tauri::Window,
    label: String,
    section: Option<String>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("not allowed".into());
    }
    let section = match (label.as_str(), section.as_deref()) {
        (_, None) => None,
        ("settings", Some("quick-setup")) => Some("quick-setup"),
        ("settings", Some("my-models")) => Some("my-models"),
        ("settings", Some("limits")) => Some("limits"),
        _ => return Err("unknown section".into()),
    };
    match label.as_str() {
        "settings" | "memory" => {
            show_window(&app, &label, section);
            Ok(())
        }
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
        .manage(VoiceMute::default())
        .manage(MuteItem::default())
        .manage(PillMode::default())
        .manage(hotkeys::Hotkeys::default())
        .manage(sidecar::Sidecar::default())
        .on_window_event(|window, event| {
            if let WindowEvent::ThemeChanged(theme) = event {
                if window.label() == "main" {
                    dock_icon::show(*theme);
                }
            }
            if title_bar::has_title_bar(window.label()) {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .setup(|app| {
            sidecar::start(app.handle());

            if let Some(theme) = app.get_webview_window("main").and_then(|main| main.theme().ok()) {
                dock_icon::show(theme);
            }

            if let Some(orb) = app.get_webview_window("orb") {
                let _ = orb.set_ignore_cursor_events(true);
            }

            #[cfg(desktop)]
            {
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
                                if let Some(win) = app.get_webview_window("main") {
                                    let pill = app.state::<PillMode>().0.load(std::sync::atomic::Ordering::SeqCst);
                                    if palette_hotkey_hides(
                                        pill,
                                        win.is_visible().unwrap_or(false),
                                        win.is_focused().unwrap_or(false),
                                    ) {
                                        sidecar::log_line("hotkey fired: palette (hide)");
                                        let _ = win.hide();
                                        let _ = win.emit("panel-hidden", ());
                                    } else {
                                        sidecar::log_line(if pill { "hotkey fired: palette (pill to window)" } else { "hotkey fired: palette (show)" });
                                        show_palette(app);
                                    }
                                }
                            } else if sc == &mute_trigger {
                                sidecar::log_line("hotkey fired: mute");
                                set_voice_mute(app, None);
                            } else if which == Some(hotkeys::Which::Voice) {
                                sidecar::log_line("hotkey fired: voice");
                                let _ = app.emit_to("main", "voice-hotkey", ());
                            }
                        })
                        .build(),
                )?;
                if let Err(e) = app.global_shortcut().register(mute_shortcut) {
                    eprintln!("[voice] mute shortcut {MUTE_SHORTCUT} not registered: {e}");
                }
                let status = hotkeys::apply(app.handle());
                if status.palette.is_some() || status.voice.is_some() {
                    eprintln!("[hotkeys] not all hotkeys are in use: {status:?}");
                }
            }

            let engine_i = MenuItem::with_id(app, "open_engine", "Open Engine", true, None::<&str>)?;
            let settings_i = MenuItem::with_id(app, "open_settings", "Settings…", true, None::<&str>)?;
            let open_i = MenuItem::with_id(app, "open_memory", "Open Memory…", true, None::<&str>)?;
            let mute_i = CheckMenuItem::with_id(app, "voice_mute", "Mute microphone", true, false, Some(MUTE_SHORTCUT))?;
            if let Ok(mut slot) = app.state::<MuteItem>().0.lock() {
                *slot = Some(mute_i.clone());
            }
            let quit_i = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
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
            let menu = Menu::with_items(app, &[&engine_i, &settings_i, &open_i, &login_i, &mute_i, &quit_i])?;

            let (tray_icon, tray_tip) = tray::look(tray::CONNECTING);
            let _tray = TrayIconBuilder::with_id("main-tray")
                .icon_templated(tray_icon)
                .tooltip(tray_tip)
                .menu(&menu)
                .show_menu_on_left_click(true)
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    "open_engine" => show_palette(app),
                    "open_settings" => show_window(app, "settings", None),
                    "open_memory" => show_window(app, "memory", None),
                    "open_at_login" => {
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
                        set_voice_mute(app, Some(mute_i.is_checked().unwrap_or(false)));
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .build(app)?;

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
            task_window::open_task_window,
            read_auth_token,
            reset::finish_reset,
            reset::reset_engine,
            restart_daemon,
            set_pill_mode,
            set_window_bare,
            sidecar::note_event,
            title_bar::set_page_under_title_bar,
            voice_muted
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| match event {
            RunEvent::Exit => sidecar::stop(app),
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { .. } => reopen(app),
            _ => {}
        });
}
