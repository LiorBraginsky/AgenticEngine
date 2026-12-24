use tauri::Manager;

const WIDTH: f64 = 384.0;
const HEIGHT: f64 = 200.0;
const CASCADE: f64 = 28.0;
const CASCADE_STEPS: usize = 8;
const PREFIX: &str = "task-";

fn label_for(task: &str) -> Option<String> {
    let dashes = [8, 13, 18, 23];
    let is_uuid = task.len() == 36
        && task.bytes().enumerate().all(|(i, b)| {
            if dashes.contains(&i) { b == b'-' } else { matches!(b, b'0'..=b'9' | b'a'..=b'f') }
        });
    is_uuid.then(|| format!("{PREFIX}{task}"))
}

fn cascade(open: usize) -> f64 {
    (open % CASCADE_STEPS) as f64 * CASCADE
}

#[tauri::command]
pub async fn open_task_window(app: tauri::AppHandle, window: tauri::Window, task: String) -> Result<(), String> {
    if window.label() != "main" && window.label() != "tasks" {
        return Err("not allowed".into());
    }
    let label = label_for(&task).ok_or("unknown task")?;
    if let Some(win) = app.get_webview_window(&label) {
        let _ = win.show();
        let _ = win.set_focus();
        return Ok(());
    }
    let open = app.webview_windows().keys().filter(|l| l.starts_with(PREFIX)).count();
    let win = tauri::WebviewWindowBuilder::new(&app, label, tauri::WebviewUrl::App("task.html".into()))
        .inner_size(WIDTH, HEIGHT)
        .transparent(true)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .visible(false)
        .build()
        .map_err(|e| e.to_string())?;
    crate::center_on_pointer_monitor(&win, false);
    if let (Ok(at), Ok(scale)) = (win.outer_position(), win.scale_factor()) {
        let at = at.to_logical::<f64>(scale);
        let by = cascade(open);
        let _ = win.set_position(tauri::LogicalPosition::new(at.x + by, at.y + by));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_task_id_names_a_window() {
        let id = "11111111-1111-4111-8111-00000000000a";
        assert_eq!(label_for(id), Some(format!("task-{id}")));
        for bad in ["", "main", "../x", "11111111-1111-4111-8111-00000000000A", "11111111x1111-4111-8111-00000000000a"] {
            assert_eq!(label_for(bad), None);
        }
    }

    #[test]
    fn windows_do_not_cover_each_other_and_do_not_walk_off() {
        assert_eq!(cascade(0), 0.0);
        assert_eq!(cascade(2), 56.0);
        assert_eq!(cascade(8), 0.0);
    }
}
