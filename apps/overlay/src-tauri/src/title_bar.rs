pub fn has_title_bar(label: &str) -> bool {
    matches!(label, "memory" | "settings")
}

#[tauri::command]
pub fn set_page_under_title_bar(window: tauri::Window, under: bool) -> Result<(), String> {
    if !has_title_bar(window.label()) {
        return Err("not allowed".into());
    }
    let target = window.clone();
    window.run_on_main_thread(move || apply(&target, under)).map_err(|e| e.to_string())
}

#[cfg(target_os = "macos")]
fn apply(window: &tauri::Window, under: bool) {
    use objc2_app_kit::{NSWindow, NSWindowTitleVisibility};
    match window.ns_window() {
        Ok(pointer) => {
            let ns_window = unsafe { &*pointer.cast::<NSWindow>() };
            ns_window.setTitlebarAppearsTransparent(under);
            ns_window.setTitleVisibility(if under { NSWindowTitleVisibility::Hidden } else { NSWindowTitleVisibility::Visible });
        }
        Err(e) => eprintln!("[title-bar] no native window: {e}"),
    }
}

#[cfg(not(target_os = "macos"))]
fn apply(_window: &tauri::Window, _under: bool) {}

#[cfg(test)]
mod tests {
    use super::has_title_bar;

    #[test]
    fn only_settings_and_memory_have_a_title_bar() {
        assert!(has_title_bar("settings"));
        assert!(has_title_bar("memory"));
        for label in ["main", "widget", "orb", "tasks", "task-1", ""] {
            assert!(!has_title_bar(label), "{label}");
        }
    }
}
