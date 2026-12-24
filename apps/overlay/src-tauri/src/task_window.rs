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

fn free_place(first: (f64, f64), taken: &[(f64, f64)]) -> (f64, f64) {
    let step = |i: usize| (first.0 + i as f64 * CASCADE, first.1 + i as f64 * CASCADE);
    let covers = |at: (f64, f64)| taken.iter().any(|t| (t.0 - at.0).abs() < CASCADE / 2.0 && (t.1 - at.1).abs() < CASCADE / 2.0);
    (0..CASCADE_STEPS).map(step).find(|at| !covers(*at)).unwrap_or_else(|| step(taken.len() % CASCADE_STEPS))
}

fn place(win: &tauri::WebviewWindow) -> Option<(f64, f64)> {
    let at = win.outer_position().ok()?.to_logical::<f64>(win.scale_factor().ok()?);
    Some((at.x, at.y))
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
    let taken: Vec<_> = app.webview_windows().iter().filter(|(l, _)| l.starts_with(PREFIX)).filter_map(|(_, w)| place(w)).collect();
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
    if let Some(first) = place(&win) {
        let (x, y) = free_place(first, &taken);
        let _ = win.set_position(tauri::LogicalPosition::new(x, y));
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
        let first = (100.0, 50.0);
        assert_eq!(free_place(first, &[]), first);
        assert_eq!(free_place(first, &[first]), (128.0, 78.0));
        assert_eq!(free_place(first, &[(128.0, 78.0)]), first);
        let all: Vec<_> = (0..8).map(|i| (100.0 + 28.0 * i as f64, 50.0 + 28.0 * i as f64)).collect();
        assert_eq!(free_place(first, &all), first);
    }
}
