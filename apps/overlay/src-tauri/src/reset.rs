//! "Reset Engine" (Settings → About): wipe everything Engine stores on this Mac and start the
//! app again as if it had never run. Spec: orchestration/docs/specs/reset-engine.md.
//!
//! Deleted: every entry of the data dir except `models/` (settings, memory, conversations,
//! connectors, logs, auth token, bridge file), the connectors' Keychain items (accounts
//! `connector.*` of service `agentic-engine`), the webviews' browsing data (localStorage: onboarding
//! done, presence, appearance, Settings tab) and the "Open at Login" item.
//! Kept: API keys and a ChatGPT sign-in in the Keychain, and downloaded models, so nothing has to
//! be typed or downloaded again (owner, 2026-12-10).
//!
//! The webview passes nothing: what is deleted is fixed here, so a page cannot point the reset at
//! another folder or another Keychain item. Only the Settings window may call it.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use tauri::Manager;

use crate::{login_item, sidecar};

/// The Keychain service the daemon stores under (cloud-secrets.ts KEYCHAIN_SERVICE).
const SERVICE: &str = "agentic-engine";
/// Data-dir entries kept: downloaded models (the memory embedding model).
const KEEP: [&str; 1] = ["models"];

/// Connector accounts of `service` in the output of `security dump-keychain` (attributes only,
/// never secret data: no `-d`). Each item starts with a `keychain:` line; `acct` comes before
/// `svce` in its attribute list. Only `connector.<id>.…` accounts are returned, so an API key is
/// never picked up.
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

/// The `connector.` prefix the daemon's connectors/secrets.ts uses, with a safe charset. Broader
/// than the daemon's ACCOUNT_RE on purpose (an older account shape is removed too), but never an
/// API key (`*_API_KEY`) or a sign-in (`chatgpt.*`).
fn is_connector_account(a: &str) -> bool {
    let Some(rest) = a.strip_prefix("connector.") else { return false };
    !rest.is_empty()
        && rest.len() <= 300
        && rest.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
}

/// The data-dir entries to delete: everything but `KEEP`.
pub fn entries_to_remove(names: &[String]) -> Vec<String> {
    names.iter().filter(|n| !KEEP.contains(&n.as_str())).cloned().collect()
}

/// Only a folder that is clearly Engine's is emptied: absolute, named `.agentic-engine`, and not
/// the home folder or one of its parents. An `AGENTIC_DATA_DIR` override under any other name is
/// refused: the daemon writes its `auth-token` into whatever folder it is given, so a marker file
/// proves nothing (e.g. an override set to ~/Documents).
pub fn safe_data_dir(dir: &Path, home: Option<&Path>) -> bool {
    let holds_home = home.is_some_and(|h| h.starts_with(dir));
    let named = dir.file_name().is_some_and(|n| n == ".agentic-engine");
    dir.is_absolute() && named && !holds_home
}

#[derive(Debug, Default, serde::Serialize)]
pub struct Report {
    /// Paths and Keychain accounts that could not be removed (names only).
    pub failed: Vec<String>,
}

fn wipe_data_dir(dir: &Path, report: &mut Report) {
    let rd = match fs::read_dir(dir) {
        Ok(rd) => rd,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return, // nothing stored yet
        Err(e) => {
            eprintln!("[reset] cannot list the data dir: {e}");
            report.failed.push("data folder".into());
            return;
        }
    };
    let names: Vec<String> = rd.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    for name in entries_to_remove(&names) {
        let p = dir.join(&name);
        // symlink_metadata: a link is removed as a link, never followed.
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

/// The connector accounts to delete, listed before anything is stopped or deleted. None when the
/// Keychain cannot be listed (locked): then the reset refuses, rather than wiping the connectors'
/// settings and leaving their tokens behind with no UI to remove them.
fn list_connector_keychain() -> Option<Vec<String>> {
    match Command::new("/usr/bin/security").arg("dump-keychain").stderr(Stdio::null()).output() {
        Ok(o) if o.status.success() => Some(connector_accounts(&String::from_utf8_lossy(&o.stdout), SERVICE)),
        Ok(_) => None,
        Err(e) => {
            eprintln!("[reset] cannot list the Keychain: {e}");
            None
        }
    }
}

fn wipe_connector_keychain(accounts: &[String], report: &mut Report) {
    for acct in accounts {
        // Argument array, no shell; the account name comes from the Keychain's own listing.
        // `delete-generic-password` removes the first match only: repeat until none is left
        // (a copy in another keychain), at most a few times.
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

/// Why the reset did not wipe. `ForeignDaemon` and `NoDataDir` are found before anything is
/// stopped; `StillRunning` after our daemon was stopped (the app is then restarted anyway).
#[derive(Debug, PartialEq)]
pub enum Refusal {
    /// A daemon this app did not start (`bun run dev`) owns the data: stop it first.
    ForeignDaemon,
    /// The data dir is unknown or not safe to empty.
    NoDataDir,
    /// Something still listened on the port after our daemon was stopped: nothing was deleted.
    StillRunning,
    /// The Keychain could not be listed (locked): nothing was stopped or deleted.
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

/// The data dir to empty, or a refusal. A symlinked data dir is refused (deleting inside it
/// would empty the link's target); the canonical path must pass `safe_data_dir` too.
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

/// Stop the daemon and wipe. Blocking: run off the main thread. Does not restart the app.
fn run(app: &tauri::AppHandle) -> Result<Report, Refusal> {
    let dir = checked_data_dir()?;
    let home = std::env::var("HOME").ok().map(PathBuf::from);
    // A dev daemon would keep its files open and write them back: refuse instead of half a reset.
    if !app.state::<sidecar::Sidecar>().is_running() && sidecar::daemon_listening(Duration::from_millis(300)) {
        return Err(Refusal::ForeignDaemon);
    }
    let accounts = list_connector_keychain().ok_or(Refusal::KeychainLocked)?;
    // Stops the supervisor too, so the daemon is not restarted while its files go. A supervisor
    // caught between its check and a spawn may still start one (adopt() kills it): wait until the
    // supervisor thread has ended (its longest back-off is 30 s) and nothing listens on the port,
    // and delete nothing if that does not happen.
    sidecar::stop(app);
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

/// Settings → About → Reset Engine, step 1: stop the daemon and wipe. No arguments. Returns what
/// could not be removed; the page then clears its localStorage and calls `finish_reset`. Once our
/// daemon was stopped, any failure restarts the app, so it is never left without a daemon.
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
            // The page clears localStorage and calls finish_reset right away. If it never does
            // (window closed or reloaded), restart anyway: the daemon is stopped for good.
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
            // run() panicked, perhaps after stopping the daemon: start over in a fresh process,
            // after the page has had time to say so.
            eprintln!("[reset] failed: {e}");
            restart_soon(&app, 3);
            Err("failed".into())
        }
    }
}

/// Restart the app after `secs`, off the calling thread (the IPC reply goes out first).
fn restart_soon(app: &tauri::AppHandle, secs: u64) {
    let later = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(secs));
        later.request_restart();
    });
}

/// Step 2, after the page cleared its localStorage: restart into a fresh app (new daemon,
/// onboarding). Settings window only; does nothing else. The restart waits a moment: WebKit
/// writes the cleared storage to disk asynchronously and has no completion signal through Tauri
/// (unproven on macOS how long it needs; part of the owner's demo).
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
        // An item without an account, or a weird account, is skipped.
        assert!(connector_accounts("keychain: x\n    \"svce\"<blob>=\"agentic-engine\"\n", SERVICE).is_empty());
        assert!(!is_connector_account("connector."));
        assert!(!is_connector_account("connector.a b"));
        assert!(!is_connector_account("connector.a;rm"));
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

    /// Removes the temp dir even when an assertion fails.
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
