use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::time::Duration;

use tauri::Manager;

use crate::{login_item, sidecar};

const SERVICE: &str = "agentic-engine";
const KEEP: [&str; 1] = ["models"];

pub fn connector_accounts(dump: &str, service: &str) -> Vec<String> {
    let want = format!("\"{service}\"");
    let mut out: Vec<String> = Vec::new();
    let mut acct: Option<String> = None;
    for line in dump.lines() {
        let l = line.trim();
        if l.starts_with("keychain:") {
            acct = None;
        } else if let Some(v) = l.strip_prefix("\"acct\"<blob>=") {
            acct = Some(v.trim().trim_matches('"').to_string());
        } else if let Some(v) = l.strip_prefix("\"svce\"<blob>=") {
            if v.trim() == want {
                if let Some(a) = acct.as_ref().filter(|a| is_connector_account(a)) {
                    if !out.contains(a) {
                        out.push(a.clone());
                    }
                }
            }
        }
    }
    out
}

fn is_connector_account(a: &str) -> bool {
    let Some(rest) = a.strip_prefix("connector.") else { return false };
    !rest.is_empty()
        && rest.len() <= 300
        && rest.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
}

pub fn entries_to_remove(names: &[String]) -> Vec<String> {
    names.iter().filter(|n| !KEEP.contains(&n.as_str())).cloned().collect()
}

pub fn safe_data_dir(dir: &Path, home: Option<&Path>) -> bool {
    let holds_home = home.is_some_and(|h| h.starts_with(dir));
    let named = dir.file_name().is_some_and(|n| n == ".agentic-engine");
    dir.is_absolute() && named && !holds_home
}

#[derive(Debug, Default, serde::Serialize)]
pub struct Report {
    pub failed: Vec<String>,
}

fn wipe_data_dir(dir: &Path, report: &mut Report) {
    let rd = match fs::read_dir(dir) {
        Ok(rd) => rd,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return,
        Err(e) => {
            eprintln!("[reset] cannot list the data dir: {e}");
            report.failed.push("data folder".into());
            return;
        }
    };
    let names: Vec<String> = rd.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    for name in entries_to_remove(&names) {
        let p = dir.join(&name);
        let res = match fs::symlink_metadata(&p) {
            Ok(m) if m.is_dir() => fs::remove_dir_all(&p),
            Ok(_) => fs::remove_file(&p),
            Err(e) => Err(e),
        };
        if let Err(e) = res {
            eprintln!("[reset] could not remove {name}: {e}");
            report.failed.push(name);
        }
    }
}

fn list_connector_keychain() -> Result<Vec<String>, Refusal> {
    accounts_or_refuse(Command::new("/usr/bin/security").arg("dump-keychain").stderr(Stdio::null()).output())
}

fn stop_after_listing(list: impl FnOnce() -> Result<Vec<String>, Refusal>, stop: impl FnOnce()) -> Result<Vec<String>, Refusal> {
    let accounts = list()?;
    stop();
    Ok(accounts)
}

fn accounts_or_refuse(listing: std::io::Result<Output>) -> Result<Vec<String>, Refusal> {
    match listing {
        Ok(o) if o.status.success() => Ok(connector_accounts(&String::from_utf8_lossy(&o.stdout), SERVICE)),
        Ok(_) => Err(Refusal::KeychainLocked),
        Err(e) => {
            eprintln!("[reset] cannot list the Keychain: {e}");
            Err(Refusal::KeychainLocked)
        }
    }
}

fn wipe_connector_keychain(accounts: &[String], report: &mut Report) {
    for acct in accounts {
        let delete = || {
            Command::new("/usr/bin/security")
                .args(["delete-generic-password", "-s", SERVICE, "-a", acct.as_str()])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .map(|s| s.success())
                .unwrap_or(false)
        };
        let ok = delete();
        if ok {
            for _ in 0..4 {
                if !delete() {
                    break;
                }
            }
        } else {
            report.failed.push(format!("keychain {acct}"));
        }
    }
}

#[derive(Debug, PartialEq)]
pub enum Refusal {
    ForeignDaemon,
    NoDataDir,
    StillRunning,
    KeychainLocked,
}

fn refusal_text(r: &Refusal) -> String {
    match r {
        Refusal::ForeignDaemon => "foreign-daemon".into(),
        Refusal::NoDataDir => "no-data-dir".into(),
        Refusal::StillRunning => "still-running".into(),
        Refusal::KeychainLocked => "keychain-locked".into(),
    }
}

fn checked_data_dir() -> Result<PathBuf, Refusal> {
    let dir: PathBuf = sidecar::data_dir().map_err(|_| Refusal::NoDataDir)?;
    let home = std::env::var("HOME").ok().map(PathBuf::from);
    if fs::symlink_metadata(&dir).is_ok_and(|m| m.file_type().is_symlink()) {
        return Err(Refusal::NoDataDir);
    }
    let canon = fs::canonicalize(&dir).unwrap_or_else(|_| dir.clone());
    let home_canon = home.as_deref().map(|h| fs::canonicalize(h).unwrap_or_else(|_| h.to_path_buf()));
    if !safe_data_dir(&dir, home.as_deref()) || !safe_data_dir(&canon, home_canon.as_deref()) {
        return Err(Refusal::NoDataDir);
    }
    Ok(dir)
}

fn run(app: &tauri::AppHandle) -> Result<Report, Refusal> {
    let dir = checked_data_dir()?;
    let home = std::env::var("HOME").ok().map(PathBuf::from);
    if !app.state::<sidecar::Sidecar>().is_running() && sidecar::daemon_listening(Duration::from_millis(300)) {
        return Err(Refusal::ForeignDaemon);
    }
    let accounts = stop_after_listing(list_connector_keychain, || sidecar::stop(app))?;
    let state = app.state::<sidecar::Sidecar>();
    let deadline = std::time::Instant::now() + Duration::from_secs(40);
    while state.is_supervising() || sidecar::daemon_listening(Duration::from_millis(200)) {
        if std::time::Instant::now() >= deadline {
            return Err(Refusal::StillRunning);
        }
        std::thread::sleep(Duration::from_millis(100));
    }

    let mut report = Report::default();
    wipe_connector_keychain(&accounts, &mut report);
    wipe_data_dir(&dir, &mut report);
    if let Some(h) = home.as_deref() {
        let plist = login_item::plist_path(h);
        if plist.exists() && fs::remove_file(&plist).is_err() {
            report.failed.push("login item".into());
        }
    }
    for (label, win) in app.webview_windows() {
        if let Err(e) = win.clear_all_browsing_data() {
            eprintln!("[reset] could not clear browsing data of {label}: {e}");
            report.failed.push(format!("window data {label}"));
        }
    }
    Ok(report)
}

#[tauri::command]
pub async fn reset_engine(app: tauri::AppHandle, window: tauri::Window) -> Result<Report, String> {
    if window.label() != "settings" {
        return Err("not allowed".into());
    }
    let handle = app.clone();
    match tauri::async_runtime::spawn_blocking(move || run(&handle)).await {
        Ok(Ok(report)) => {
            if !report.failed.is_empty() {
                eprintln!("[reset] not everything was removed: {:?}", report.failed);
            }
            restart_soon(&app, 5);
            Ok(report)
        }
        Ok(Err(r)) => {
            if r == Refusal::StillRunning {
                restart_soon(&app, 3);
            }
            Err(refusal_text(&r))
        }
        Err(e) => {
            eprintln!("[reset] failed: {e}");
            restart_soon(&app, 3);
            Err("failed".into())
        }
    }
}

fn restart_soon(app: &tauri::AppHandle, secs: u64) {
    let later = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(secs));
        later.request_restart();
    });
}

#[tauri::command]
pub fn finish_reset(app: tauri::AppHandle, window: tauri::Window) -> Result<(), String> {
    if window.label() != "settings" {
        return Err("not allowed".into());
    }
    restart_soon(&app, 2);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const DUMP: &str = r#"keychain: "/Users/u/Library/Keychains/login.keychain-db"
version: 512
class: "genp"
attributes:
    0x00000007 <blob>="agentic-engine"
    "acct"<blob>="ANTHROPIC_API_KEY"
    "svce"<blob>="agentic-engine"
keychain: "/Users/u/Library/Keychains/login.keychain-db"
class: "genp"
attributes:
    "acct"<blob>="connector.notion.oauth"
    "svce"<blob>="agentic-engine"
keychain: "/Users/u/Library/Keychains/login.keychain-db"
class: "genp"
attributes:
    "acct"<blob>="connector.github.header.Authorization"
    "svce"<blob>="agentic-engine"
keychain: "/Users/u/Library/Keychains/login.keychain-db"
class: "genp"
attributes:
    "acct"<blob>="connector.notion.oauth"
    "svce"<blob>="some-other-app"
keychain: "/Users/u/Library/Keychains/login.keychain-db"
class: "genp"
attributes:
    "acct"<blob>="chatgpt.oauth.0"
    "svce"<blob>="agentic-engine"
"#;

    #[test]
    fn only_connector_items_of_our_service() {
        assert_eq!(
            connector_accounts(DUMP, SERVICE),
            vec!["connector.notion.oauth".to_string(), "connector.github.header.Authorization".to_string()]
        );
    }

    #[test]
    fn api_keys_and_sign_ins_are_never_picked() {
        let got = connector_accounts(DUMP, SERVICE);
        assert!(!got.iter().any(|a| a.contains("API_KEY") || a.starts_with("chatgpt")));
        assert!(connector_accounts("", SERVICE).is_empty());
        assert!(connector_accounts("keychain: x\n    \"svce\"<blob>=\"agentic-engine\"\n", SERVICE).is_empty());
        assert!(!is_connector_account("connector."));
        assert!(!is_connector_account("connector.a b"));
        assert!(!is_connector_account("connector.a;rm"));
    }

    #[test]
    fn connector_items_with_names_the_daemon_no_longer_writes_are_removed_too() {
        let older = ["connector.notion", "connector.notion.token", "connector.My_Server.oauth", "connector.a-connector-id-longer-than-24.oauth"];
        let dump: String = older
            .iter()
            .map(|a| format!("keychain: \"k\"\n    \"acct\"<blob>=\"{a}\"\n    \"svce\"<blob>=\"{SERVICE}\"\n"))
            .collect();
        assert_eq!(connector_accounts(&dump, SERVICE), older);
    }

    #[cfg(unix)]
    #[test]
    fn a_keychain_that_cannot_be_listed_refuses_the_reset() {
        let listed = |script: &str| accounts_or_refuse(Command::new("/bin/sh").args(["-c", script, "sh", DUMP]).output());
        assert_eq!(listed("printf '%s' \"$1\"").unwrap(), connector_accounts(DUMP, SERVICE));
        assert_eq!(listed("printf '%s' \"$1\"; exit 36"), Err(Refusal::KeychainLocked));
        assert_eq!(
            accounts_or_refuse(Err(std::io::ErrorKind::NotFound.into())),
            Err(Refusal::KeychainLocked)
        );
        assert_eq!(refusal_text(&Refusal::KeychainLocked), "keychain-locked");
    }

    #[test]
    fn a_locked_keychain_refuses_before_the_daemon_is_stopped() {
        let stopped = std::cell::Cell::new(false);
        assert_eq!(stop_after_listing(|| Err(Refusal::KeychainLocked), || stopped.set(true)), Err(Refusal::KeychainLocked));
        assert!(!stopped.get());
        let accounts = vec!["connector.notion.oauth".to_string()];
        assert_eq!(stop_after_listing(|| Ok(accounts.clone()), || stopped.set(true)), Ok(accounts.clone()));
        assert!(stopped.get());
    }

    #[test]
    fn models_are_kept_everything_else_goes() {
        let names: Vec<String> =
            ["settings.json", "memory.sqlite", "models", "threads", "logs", "auth-token", ".DS_Store"].map(String::from).to_vec();
        assert_eq!(
            entries_to_remove(&names),
            ["settings.json", "memory.sqlite", "threads", "logs", "auth-token", ".DS_Store"].map(String::from).to_vec()
        );
    }

    #[test]
    fn only_a_folder_named_agentic_engine_outside_home_s_parents() {
        let home = Path::new("/Users/u");
        assert!(safe_data_dir(Path::new("/Users/u/.agentic-engine"), Some(home)));
        assert!(safe_data_dir(Path::new("/tmp/x/.agentic-engine"), Some(home)), "an override with Engine's name");
        assert!(!safe_data_dir(Path::new("/Users/u/Documents"), Some(home)), "an override under another name");
        assert!(!safe_data_dir(Path::new("/Users/u"), Some(home)));
        assert!(!safe_data_dir(Path::new("/Users"), Some(home)));
        assert!(!safe_data_dir(Path::new("/"), Some(home)));
        assert!(!safe_data_dir(Path::new("rel/.agentic-engine"), Some(home)));
        assert!(!safe_data_dir(Path::new("/.agentic-engine/.."), Some(home)));
    }

    struct TempDir(PathBuf);
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn removes_entries_but_keeps_models() {
        let guard = TempDir(std::env::temp_dir().join(format!("reset-test-{}", std::process::id())));
        let dir = guard.0.clone();
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("models/e5")).unwrap();
        fs::create_dir_all(dir.join("threads")).unwrap();
        fs::write(dir.join("models/e5/model.onnx"), b"m").unwrap();
        fs::write(dir.join("threads/a.jsonl"), b"t").unwrap();
        fs::write(dir.join("settings.json"), b"{}").unwrap();
        let mut report = Report::default();
        wipe_data_dir(&dir, &mut report);
        assert!(report.failed.is_empty());
        assert!(dir.join("models/e5/model.onnx").exists());
        assert!(!dir.join("threads").exists());
        assert!(!dir.join("settings.json").exists());
    }
}
