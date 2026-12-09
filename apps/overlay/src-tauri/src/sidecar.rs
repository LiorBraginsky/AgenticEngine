//! The bundled Engine daemon (Tauri sidecar): start it with the app, stop it with the app.
//!
//! `bun run build:app` compiles the daemon into one executable and bundles it as
//! `Contents/MacOS/agentic-daemon` (tauri.bundle.conf.json `externalBin`), plus the two
//! onnxruntime-web files as `Contents/Resources/ort-wasm/`. We spawn it with `std::process`
//! (no shell plugin, no new capability: the webview cannot start processes).
//!
//! Rules:
//! - Something already listens on 127.0.0.1:7777 (a `bun run dev` daemon, or one left by an
//!   earlier run): use it, start nothing. A second daemon would fail to bind anyway.
//! - No sidecar next to our executable (`tauri dev`, plain `cargo run`): start nothing; the
//!   developer runs the daemon by hand as before.
//! - The daemon gets AGENTIC_PARENT_PID and exits by itself if the app dies without a clean
//!   quit (packages/daemon/src/lifecycle.ts). On a clean quit we send SIGTERM, then kill after
//!   a grace period.
//! - stdout/stderr go to `<dataDir>/logs/daemon.log` (the previous run's log is kept as
//!   `daemon.log.1`), so a failed start can be diagnosed.

use std::fs::{self, File, OpenOptions};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::Manager;

pub const DAEMON_ADDR: &str = "127.0.0.1:7777";
const SIDECAR_NAME: &str = "agentic-daemon";
/// How long a clean quit waits for the daemon to stop before killing it. Longer than the
/// daemon's own shutdown cap (SHUTDOWN_TIMEOUT_MS = 8 s in packages/daemon/src/lifecycle.ts),
/// so its ordered exit (finish a distill, close connector children) wins the race.
const STOP_GRACE: Duration = Duration::from_secs(10);
/// How long `read_auth_token` waits for a just-started daemon to mint the token.
pub const TOKEN_WAIT: Duration = Duration::from_secs(15);
/// A Finder-launched app gets launchd's PATH (/usr/bin:/bin:/usr/sbin:/sbin). Stdio MCP
/// connectors (`npx`, `uvx`, …) usually live in Homebrew's bin, so the daemon gets these too.
const EXTRA_PATH: [&str; 2] = ["/opt/homebrew/bin", "/usr/local/bin"];

/// The daemon process we started, if any. Managed Tauri state.
#[derive(Default)]
pub struct Sidecar(Mutex<Option<Child>>);

impl Sidecar {
    /// We started a daemon and it has not exited (a crash at boot ends the token wait early).
    pub fn is_running(&self) -> bool {
        let Ok(mut g) = self.0.lock() else { return false };
        matches!(g.as_mut().map(|c| c.try_wait()), Some(Ok(None)))
    }
}

/// `<dataDir>`: AGENTIC_DATA_DIR, else `$HOME/.agentic-engine`.
/// Mirrors `resolveDataDir()` in packages/daemon/src/index.ts.
pub fn data_dir() -> Result<PathBuf, String> {
    data_dir_from(std::env::var("AGENTIC_DATA_DIR").ok(), std::env::var("HOME").ok())
}

fn data_dir_from(data_dir: Option<String>, home: Option<String>) -> Result<PathBuf, String> {
    match (data_dir, home) {
        (Some(d), _) if !d.is_empty() => Ok(PathBuf::from(d)),
        (_, Some(h)) => Ok(Path::new(&h).join(".agentic-engine")),
        _ => Err("neither AGENTIC_DATA_DIR nor HOME is set".into()),
    }
}

pub fn daemon_listening(timeout: Duration) -> bool {
    let addr: SocketAddr = DAEMON_ADDR.parse().expect("valid daemon socket addr");
    TcpStream::connect_timeout(&addr, timeout).is_ok()
}

/// PATH for the daemon: ours, plus the Homebrew dirs it lacks.
fn daemon_path_env(current: Option<&str>) -> String {
    let mut parts: Vec<&str> = current
        .unwrap_or("/usr/bin:/bin:/usr/sbin:/sbin")
        .split(':')
        .filter(|p| !p.is_empty())
        .collect();
    for extra in EXTRA_PATH {
        if !parts.contains(&extra) {
            parts.push(extra);
        }
    }
    parts.join(":")
}

/// The bundled daemon next to our own executable, if this build has one.
fn sidecar_binary() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let bin = exe.parent()?.join(SIDECAR_NAME);
    bin.is_file().then_some(bin)
}

/// Open `<dataDir>/logs/daemon.log` fresh, keeping the previous run's as `daemon.log.1`.
/// Owner-only (dir 0700, files 0600), like the settings and token files: the log is user data.
fn open_log(data_dir: &Path) -> std::io::Result<File> {
    let logs = data_dir.join("logs");
    fs::create_dir_all(&logs)?;
    let log = logs.join("daemon.log");
    let prev = logs.join("daemon.log.1");
    if log.exists() {
        let _ = fs::rename(&log, &prev);
    }
    let mut opts = OpenOptions::new();
    opts.create(true).write(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        opts.mode(0o600);
        // Files and a dir left by an older build keep their old mode; tighten them.
        fs::set_permissions(&logs, fs::Permissions::from_mode(0o700))?;
        if prev.exists() {
            fs::set_permissions(&prev, fs::Permissions::from_mode(0o600))?;
        }
        let f = opts.open(&log)?;
        f.set_permissions(fs::Permissions::from_mode(0o600))?;
        return Ok(f);
    }
    #[allow(unreachable_code)] // non-unix: no mode bits
    opts.open(log)
}

/// Start the bundled daemon unless one is already listening or this build has none.
pub fn start(app: &tauri::AppHandle) {
    if daemon_listening(Duration::from_millis(300)) {
        eprintln!("[sidecar] a daemon already listens on {DAEMON_ADDR}; not starting the bundled one");
        return;
    }
    let Some(bin) = sidecar_binary() else {
        eprintln!("[sidecar] no bundled daemon next to the app (dev build); start it with `bun run dev`");
        return;
    };
    let dir = match data_dir() {
        Ok(d) => d,
        Err(e) => {
            eprintln!("[sidecar] cannot resolve the data dir: {e}");
            return;
        }
    };

    // The daemon runs in the data dir, so it must exist before the spawn.
    if let Err(e) = fs::create_dir_all(&dir) {
        eprintln!("[sidecar] cannot create the data dir {}: {e}", dir.display());
        return;
    }
    let mut cmd = Command::new(&bin);
    cmd.env("AGENTIC_PARENT_PID", std::process::id().to_string())
        .env("PATH", daemon_path_env(std::env::var("PATH").ok().as_deref()))
        // The packaged app reads API keys from the Keychain only, never a .env (cloud-secrets.ts).
        // The binary is also compiled with .env/bunfig autoload off (build-sidecar.ts), and
        // runs in the data dir rather than whatever directory the app was launched from.
        .env_remove("AGENTIC_ENV")
        .env_remove("MEMORY_DEBUG")
        .env_remove("AGENTIC_ORT_WASM_DIR")
        .env_remove("AGENTIC_DAEMON_PORT")
        .current_dir(&dir)
        .stdin(Stdio::null());
    if let Ok(res) = app.path().resource_dir() {
        let ort = res.join("ort-wasm");
        if ort.is_dir() {
            cmd.env("AGENTIC_ORT_WASM_DIR", ort);
        }
    }
    match open_log(&dir).and_then(|f| Ok((f.try_clone()?, f))) {
        Ok((out, err)) => {
            cmd.stdout(out).stderr(err);
        }
        Err(e) => {
            eprintln!("[sidecar] no daemon log ({e}); daemon output is discarded");
            cmd.stdout(Stdio::null()).stderr(Stdio::null());
        }
    }

    match cmd.spawn() {
        Ok(child) => {
            eprintln!("[sidecar] started the daemon (pid {})", child.id());
            if let Ok(mut g) = app.state::<Sidecar>().0.lock() {
                *g = Some(child);
            }
        }
        Err(e) => eprintln!("[sidecar] failed to start {}: {e}", bin.display()),
    }
}

/// Stop the daemon we started: SIGTERM (it closes connectors and sockets), then kill.
pub fn stop(app: &tauri::AppHandle) {
    let child = app.state::<Sidecar>().0.lock().ok().and_then(|mut g| g.take());
    let Some(mut child) = child else { return };
    if matches!(child.try_wait(), Ok(Some(_))) {
        return; // already gone
    }
    #[cfg(unix)]
    {
        // Argument array, no shell. std has no portable SIGTERM and we add no crate for it.
        let _ = Command::new("/bin/kill")
            .args(["-TERM", &child.id().to_string()])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        let deadline = Instant::now() + STOP_GRACE;
        while Instant::now() < deadline {
            if matches!(child.try_wait(), Ok(Some(_))) {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// Read the token file, waiting up to `wait` for it to appear (a just-started daemon mints it).
/// While waiting, an empty file counts as "not yet": the daemon may be mid-write.
/// `keep_waiting` lets the caller stop early (the daemon died).
pub fn read_token(path: &Path, wait: Duration, keep_waiting: impl Fn() -> bool) -> Result<String, String> {
    let deadline = Instant::now() + wait;
    loop {
        let can_wait = Instant::now() < deadline && keep_waiting();
        match fs::read_to_string(path) {
            Ok(s) if !s.trim().is_empty() => return Ok(s.trim().to_string()),
            Ok(_) if !can_wait => return Err("the auth token file is empty".into()),
            Err(e) if e.kind() != std::io::ErrorKind::NotFound || !can_wait => return Err(e.to_string()),
            _ => std::thread::sleep(Duration::from_millis(100)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn data_dir_prefers_the_override_then_home() {
        assert_eq!(
            data_dir_from(Some("/d".into()), Some("/h".into())).unwrap(),
            PathBuf::from("/d")
        );
        assert_eq!(
            data_dir_from(Some(String::new()), Some("/h".into())).unwrap(),
            PathBuf::from("/h/.agentic-engine")
        );
        assert!(data_dir_from(None, None).is_err());
    }

    #[test]
    fn path_env_adds_homebrew_once() {
        assert_eq!(
            daemon_path_env(Some("/usr/bin:/bin")),
            "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin"
        );
        assert_eq!(
            daemon_path_env(Some("/opt/homebrew/bin:/usr/bin")),
            "/opt/homebrew/bin:/usr/bin:/usr/local/bin"
        );
        assert_eq!(
            daemon_path_env(None),
            "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin"
        );
    }

    fn temp_dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("sidecar-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn read_token_returns_a_present_token_trimmed() {
        let d = temp_dir("present");
        fs::write(d.join("auth-token"), "abc\n").unwrap();
        assert_eq!(read_token(&d.join("auth-token"), Duration::ZERO, || true).unwrap(), "abc");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn read_token_waits_for_a_token_written_later() {
        let d = temp_dir("later");
        let p = d.join("auth-token");
        let writer = {
            let p = p.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(200));
                fs::write(p, "late-token").unwrap();
            })
        };
        assert_eq!(read_token(&p, Duration::from_secs(10), || true).unwrap(), "late-token");
        writer.join().unwrap();
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn read_token_gives_up_after_the_wait() {
        let d = temp_dir("missing");
        assert!(read_token(&d.join("auth-token"), Duration::from_millis(150), || true).is_err());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn read_token_treats_an_empty_file_as_not_yet() {
        let d = temp_dir("empty");
        let p = d.join("auth-token");
        fs::write(&p, "").unwrap();
        let writer = {
            let p = p.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(200));
                fs::write(p, "minted").unwrap();
            })
        };
        assert_eq!(read_token(&p, Duration::from_secs(10), || true).unwrap(), "minted");
        writer.join().unwrap();
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn read_token_refuses_a_file_that_stays_empty() {
        let d = temp_dir("stays-empty");
        fs::write(d.join("auth-token"), "  \n").unwrap();
        assert!(read_token(&d.join("auth-token"), Duration::from_millis(150), || true).is_err());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn read_token_stops_waiting_when_told_to() {
        let d = temp_dir("dead");
        let started = Instant::now();
        assert!(read_token(&d.join("auth-token"), Duration::from_secs(10), || false).is_err());
        assert!(started.elapsed() < Duration::from_secs(2));
        let _ = fs::remove_dir_all(&d);
    }

    #[cfg(unix)]
    #[test]
    fn open_log_is_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let d = temp_dir("perms");
        fs::create_dir_all(d.join("logs")).unwrap();
        fs::write(d.join("logs/daemon.log"), "old").unwrap();
        fs::set_permissions(d.join("logs/daemon.log"), fs::Permissions::from_mode(0o644)).unwrap();
        let _f = open_log(&d).unwrap();
        let mode = |p: &str| fs::metadata(d.join(p)).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode("logs"), 0o700);
        assert_eq!(mode("logs/daemon.log"), 0o600);
        assert_eq!(mode("logs/daemon.log.1"), 0o600);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn open_log_keeps_the_previous_run() {
        let d = temp_dir("log");
        {
            use std::io::Write;
            let mut f = open_log(&d).unwrap();
            f.write_all(b"run 1").unwrap();
        }
        let _f = open_log(&d).unwrap();
        assert_eq!(fs::read_to_string(d.join("logs/daemon.log.1")).unwrap(), "run 1");
        assert_eq!(fs::read_to_string(d.join("logs/daemon.log")).unwrap(), "");
        let _ = fs::remove_dir_all(&d);
    }
}
