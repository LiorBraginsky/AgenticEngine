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
//!   quit (apps/daemon/src/lifecycle.ts). On a clean quit we send SIGTERM, then kill after
//!   a grace period.
//! - stdout/stderr go to `<dataDir>/logs/daemon.log` (the last five runs' logs are kept as
//!   `daemon.log.1` … `.5`), so a failed start can be diagnosed.

use std::fs::{self, File, OpenOptions};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::Manager;

/// The daemon address contract (packages/contracts/src/daemon-address.ts), bound to it through
/// packages/contracts/fixtures/daemon-address.json by a test on each side.
pub const DAEMON_ADDR: &str = "127.0.0.1:7777";
const SIDECAR_NAME: &str = "agentic-daemon";
/// How long a clean quit waits for the daemon to stop before killing it. Longer than the
/// daemon's own shutdown cap (SHUTDOWN_TIMEOUT_MS = 8 s in apps/daemon/src/lifecycle.ts),
/// so its ordered exit (finish a distill, close connector children) wins the race.
const STOP_GRACE: Duration = Duration::from_secs(10);
/// How long `read_auth_token` waits for a just-started daemon to mint the token.
pub const TOKEN_WAIT: Duration = Duration::from_secs(15);
/// A Finder-launched app gets launchd's PATH (/usr/bin:/bin:/usr/sbin:/sbin). Stdio MCP
/// connectors (`npx`, `uvx`, …) and the voice worker's `uv` usually live in Homebrew's bin or,
/// for uv's own installer, `~/.local/bin` (computed from HOME in `daemon_path_env`), so the
/// daemon gets these too (appended, so they never shadow a system binary).
const EXTRA_PATH: [&str; 2] = ["/opt/homebrew/bin", "/usr/local/bin"];

/// How often the supervisor checks whether the daemon is still alive.
const SUPERVISE_EVERY: Duration = Duration::from_secs(2);

/// The daemon process we started, if any, and whether the app is quitting. Managed Tauri state.
#[derive(Default)]
pub struct Sidecar {
    child: Mutex<Option<Child>>,
    /// Set by `stop` before it takes the child: the supervisor must not restart it any more.
    stopping: AtomicBool,
    /// A supervisor thread is watching the daemon (it may be in a back-off before a restart).
    /// Claimed with a swap, so at most one supervisor runs and Restart Engine never races it.
    supervising: AtomicBool,
}

impl Sidecar {
    /// We started a daemon and it has not exited (a crash at boot ends the token wait early).
    pub fn is_running(&self) -> bool {
        let Ok(mut g) = self.child.lock() else { return false };
        matches!(g.as_mut().map(|c| c.try_wait()), Some(Ok(None)))
    }

    /// A supervisor thread is still alive (it may be about to spawn a daemon).
    pub fn is_supervising(&self) -> bool {
        self.supervising.load(Ordering::SeqCst)
    }

    /// Store a freshly spawned child, unless the app started quitting meanwhile (then kill it).
    fn adopt(&self, mut child: Child) {
        let Ok(mut g) = self.child.lock() else { return };
        if self.stopping.load(Ordering::SeqCst) {
            let _ = child.kill();
            let _ = child.wait();
        } else {
            *g = Some(child);
        }
    }

    fn health(&self) -> Health {
        let Ok(mut g) = self.child.lock() else { return Health::Alive };
        match g.as_mut().map(|c| c.try_wait()) {
            None => Health::Missing,
            Some(Ok(Some(status))) => Health::Exited(status),
            Some(_) => Health::Alive,
        }
    }
}

/// What the supervisor sees on one check.
#[derive(Debug)]
enum Health {
    Alive,
    Exited(std::process::ExitStatus),
    /// No child: an earlier restart did not spawn (port taken, spawn failed).
    Missing,
}

#[derive(Debug, PartialEq)]
enum Next {
    Wait,
    Restart,
    /// The daemon ended on its own with exit 0 (it was told to stop): leave it stopped.
    Done,
}

fn next_step(health: &Health, other_daemon_listens: impl FnOnce() -> bool) -> Next {
    match health {
        Health::Alive => Next::Wait,
        Health::Exited(status) if status.success() => Next::Done,
        Health::Exited(_) => Next::Restart,
        // Someone else (a dev daemon) serves 7777: nothing to do while it does.
        Health::Missing if other_daemon_listens() => Next::Wait,
        Health::Missing => Next::Restart,
    }
}

/// When to restart a crashed daemon: back off 1 s, 2 s, 4 s … (max 30 s), and give up after
/// `MAX_CRASHES` crashes within `WINDOW` (a daemon that cannot stay up should not spin).
#[derive(Default)]
pub struct RestartPolicy {
    crashes: Vec<Instant>,
}

impl RestartPolicy {
    const WINDOW: Duration = Duration::from_secs(120);
    const MAX_CRASHES: usize = 5;

    /// Record a crash at `now`; the delay before the next start, or None to give up.
    pub fn on_crash(&mut self, now: Instant) -> Option<Duration> {
        self.crashes.retain(|t| now.duration_since(*t) < Self::WINDOW);
        self.crashes.push(now);
        let n = self.crashes.len();
        if n > Self::MAX_CRASHES {
            return None;
        }
        Some(Duration::from_secs((1u64 << (n - 1)).min(30)))
    }
}

/// `<dataDir>`: AGENTIC_DATA_DIR, else `$HOME/.agentic-engine`.
/// Mirrors `resolveDataDir()` in packages/kernel/src/platform/data-dir.ts.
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

/// PATH for the daemon: ours, plus the Homebrew dirs and `<home>/.local/bin` it lacks.
fn daemon_path_env(current: Option<&str>, home: Option<&str>) -> String {
    let mut parts: Vec<String> = current
        .unwrap_or("/usr/bin:/bin:/usr/sbin:/sbin")
        .split(':')
        .filter(|p| !p.is_empty())
        .map(str::to_string)
        .collect();
    let local_bin = home.filter(|h| !h.is_empty()).map(|h| format!("{h}/.local/bin"));
    for extra in EXTRA_PATH.iter().map(|s| s.to_string()).chain(local_bin) {
        if !parts.contains(&extra) {
            parts.push(extra);
        }
    }
    parts.join(":")
}

/// PATH with the app's own helper folder (Resources/bin: uv) in front, so a bundled helper wins
/// over an older one the user installed elsewhere.
fn with_bundled_bin(path: String, bin: Option<&std::path::Path>) -> String {
    match bin {
        Some(b) => format!("{}:{path}", b.display()),
        None => path,
    }
}

/// The bundled daemon next to our own executable, if this build has one.
fn sidecar_binary() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let bin = exe.parent()?.join(SIDECAR_NAME);
    bin.is_file().then_some(bin)
}

/// Earlier logs kept next to the live one: `daemon.log.1` (the previous run) … `daemon.log.5`.
/// The daemon keeps the same number when it cuts its own log (log-guard.ts KEPT_LOGS) and holds
/// them all to one size budget (20 MB), so five runs can be read back at a bounded disk cost.
const KEPT_LOGS: u32 = 5;

/// Open `<dataDir>/logs/daemon.log` fresh. The previous run's log becomes `daemon.log.1` and the
/// runs before it move up one number (the oldest of five is dropped): a crash followed by a
/// restart, or two starts in a row, no longer lose the log that mattered.
/// Owner-only (dir 0700, files 0600), like the settings and token files: the log is user data.
///
/// Append mode on purpose: the daemon caps its own log (log-guard.ts) by copying it to
/// `daemon.log.1` and truncating it in place. Only an append handle writes at the new end of
/// the file after that; a plain write handle would keep its old offset and leave a hole.
/// `spawn_daemon` tells the daemon so with AGENTIC_DAEMON_LOG_APPEND=1.
fn open_log(data_dir: &Path) -> std::io::Result<File> {
    let logs = data_dir.join("logs");
    fs::create_dir_all(&logs)?;
    let log = logs.join("daemon.log");
    let kept = |n: u32| logs.join(format!("daemon.log.{n}"));
    // An empty log (a run that wrote nothing) takes no place among the kept ones.
    if fs::symlink_metadata(&log).map(|m| m.len() > 0).unwrap_or(false) {
        let _ = fs::remove_file(kept(KEPT_LOGS));
        for n in (1..KEPT_LOGS).rev() {
            let _ = fs::rename(kept(n), kept(n + 1));
        }
        let _ = fs::rename(&log, kept(1));
    }
    let mut opts = OpenOptions::new();
    opts.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        opts.mode(0o600);
        // Files and a dir left by an older build keep their old mode; tighten them.
        fs::set_permissions(&logs, fs::Permissions::from_mode(0o700))?;
        for n in 1..=KEPT_LOGS {
            // A plain file only: a link at a kept name is never followed.
            if fs::symlink_metadata(kept(n)).map(|m| m.is_file()).unwrap_or(false) {
                fs::set_permissions(kept(n), fs::Permissions::from_mode(0o600))?;
            }
        }
        let f = opts.open(&log)?;
        f.set_permissions(fs::Permissions::from_mode(0o600))?;
        // Fresh even when the rename above failed (append cannot be combined with truncate).
        let _ = f.set_len(0);
        return Ok(f);
    }
    #[allow(unreachable_code)] // non-unix: no mode bits
    {
        let f = opts.open(log)?;
        let _ = f.set_len(0);
        Ok(f)
    }
}

/// What the webview may ask the shell to note in the log (`note_event`): fixed names, no text.
pub const EVENT_NAMES: [&str; 5] = [
    "mic-opened",
    "mic-unavailable",
    "onboarding-done-talk",
    "onboarding-done-type",
    "onboarding-picks-not-saved",
];

/// `[shell] <line>` for the log; `None` for a line that is empty, too long or not plain
/// printable ASCII (the shell writes only its own fixed words, never content).
pub fn shell_line(line: &str) -> Option<String> {
    let plain = !line.is_empty() && line.len() <= 200 && line.bytes().all(|b| (0x20..0x7f).contains(&b));
    plain.then(|| format!("[shell] {line}\n"))
}

/// `2026-12-12T10:03:04.123Z` for a moment given as milliseconds since 1970 (UTC). The daemon
/// stamps its own lines the same way (index.ts), so both sorts of line read as one timeline.
/// Days to a calendar date by the usual civil-calendar arithmetic (no date crate for one line).
pub fn utc_iso(unix_ms: u64) -> String {
    let (secs, ms) = (unix_ms / 1000, unix_ms % 1000);
    let (days, rem) = (secs / 86_400, secs % 86_400);
    let z = days + 719_468; // days since 0000-03-01
    let era = z / 146_097;
    let doe = z % 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + u64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{ms:03}Z", rem / 3600, rem % 3600 / 60, rem % 60)
}

fn now_iso() -> String {
    let ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    utc_iso(u64::try_from(ms).unwrap_or(0))
}

/// One shell line in `<dataDir>/logs/daemon.log`, next to the daemon's own (live test
/// 2026-12-12: hotkeys and first-run steps left no trace). Appended with its own handle, like
/// the daemon's (see `open_log`); best effort, and nothing when the logs folder is not there yet.
/// Starts with the time, like every line of the daemon's.
pub fn log_line(line: &str) {
    let (Some(text), Ok(dir)) = (shell_line(line), data_dir()) else { return };
    let mut opts = OpenOptions::new();
    opts.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    if let Ok(mut f) = opts.open(dir.join("logs").join("daemon.log")) {
        use std::io::Write;
        let _ = f.write_all(format!("{} {text}", now_iso()).as_bytes());
    }
}

/// The webview reports a first-run step it alone sees (microphone, onboarding). Only the names
/// in `EVENT_NAMES`, only from the main and widget windows.
#[tauri::command]
pub fn note_event(window: tauri::Window, name: String) -> Result<(), String> {
    if window.label() != "main" && window.label() != "widget" {
        return Err("not allowed".into());
    }
    let Some(known) = EVENT_NAMES.iter().find(|n| **n == name) else {
        return Err("unknown event".into());
    };
    log_line(&format!("{} window: {known}", window.label()));
    Ok(())
}

/// Start the bundled daemon unless one is already listening or this build has none; when we
/// started it, also watch it and restart it if it crashes.
pub fn start(app: &tauri::AppHandle) {
    let state = app.state::<Sidecar>();
    // One supervisor at a time: if one already watches the daemon, it does the (re)start.
    if state.supervising.swap(true, Ordering::SeqCst) {
        return;
    }
    let Some(child) = spawn_daemon(app) else {
        state.supervising.store(false, Ordering::SeqCst);
        return;
    };
    state.adopt(child);
    supervise(app.clone());
}

/// What the "Restart Engine" button on the widget's error card gets back. The webview passes
/// nothing: the command can only start the same bundled binary `start` would, never stop one.
#[derive(Debug, PartialEq, Clone, Copy)]
pub enum RestartOutcome {
    /// We (or the supervisor already watching it) are starting the daemon.
    Starting,
    /// Something already answers on 127.0.0.1:7777; nothing to do.
    Running,
    /// Not ours to start: the app is quitting, or this build bundles no daemon (`tauri dev`).
    Unavailable,
    /// We tried to spawn it and it did not start (see daemon.log).
    Failed,
}

impl RestartOutcome {
    pub fn as_str(self) -> &'static str {
        match self {
            RestartOutcome::Starting => "starting",
            RestartOutcome::Running => "running",
            RestartOutcome::Unavailable => "unavailable",
            RestartOutcome::Failed => "failed",
        }
    }
}

/// What Restart Engine should do, before it does anything (pure, so it is unit-tested).
/// `None` means: spawn and supervise it now.
fn restart_decision(stopping: bool, listening: bool, supervising: bool, has_binary: bool) -> Option<RestartOutcome> {
    if stopping {
        Some(RestartOutcome::Unavailable)
    } else if listening {
        Some(RestartOutcome::Running)
    } else if supervising {
        // A supervisor is in its back-off and will restart it itself: do not start a second one.
        Some(RestartOutcome::Starting)
    } else if !has_binary {
        Some(RestartOutcome::Unavailable)
    } else {
        None
    }
}

/// Restart Engine: start the bundled daemon again after the supervisor gave up (or it stopped).
pub fn restart(app: &tauri::AppHandle) -> RestartOutcome {
    let state = app.state::<Sidecar>();
    let decision = restart_decision(
        state.stopping.load(Ordering::SeqCst),
        daemon_listening(Duration::from_millis(300)),
        state.supervising.load(Ordering::SeqCst),
        sidecar_binary().is_some(),
    );
    if let Some(outcome) = decision {
        return outcome;
    }
    eprintln!("[sidecar] Restart Engine: starting the daemon again");
    start(app);
    if state.is_running() || state.supervising.load(Ordering::SeqCst) {
        RestartOutcome::Starting
    } else if daemon_listening(Duration::from_millis(300)) {
        // Another daemon bound 7777 between our probe and the spawn: the Engine is up.
        RestartOutcome::Running
    } else {
        RestartOutcome::Failed
    }
}

/// Clears `supervising` when the supervisor thread ends, on every return path.
struct SupervisingGuard(tauri::AppHandle);
impl Drop for SupervisingGuard {
    fn drop(&mut self) {
        self.0.state::<Sidecar>().supervising.store(false, Ordering::SeqCst);
    }
}

/// Restart the daemon after a crash (RestartPolicy), until the app quits or we give up.
/// The caller has claimed `supervising`; the thread releases it when it ends.
fn supervise(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        let _guard = SupervisingGuard(app.clone());
        let mut policy = RestartPolicy::default();
        loop {
            std::thread::sleep(SUPERVISE_EVERY);
            let state = app.state::<Sidecar>();
            if state.stopping.load(Ordering::SeqCst) {
                return;
            }
            let health = state.health();
            match next_step(&health, || daemon_listening(Duration::from_millis(300))) {
                Next::Wait => continue,
                Next::Done => {
                    eprintln!("[sidecar] the daemon stopped cleanly; not restarting it");
                    return;
                }
                Next::Restart => {}
            }
            // A restart that did not spawn counts too, so a daemon that cannot start gives up.
            let Some(delay) = policy.on_crash(Instant::now()) else {
                eprintln!("[sidecar] the daemon keeps failing ({health:?}); not restarting it again. See daemon.log");
                return;
            };
            eprintln!("[sidecar] the daemon is down ({health:?}); restarting in {}s", delay.as_secs());
            std::thread::sleep(delay);
            if state.stopping.load(Ordering::SeqCst) {
                return;
            }
            // Clear the dead child; if the spawn below fails, the next check sees Missing.
            if let Ok(mut g) = state.child.lock() {
                *g = None;
            }
            if let Some(child) = spawn_daemon(&app) {
                state.adopt(child);
            }
        }
    });
}

/// Spawn the bundled daemon, or None (one already listens, no sidecar in this build, or the
/// spawn failed; each is logged).
fn spawn_daemon(app: &tauri::AppHandle) -> Option<Child> {
    if daemon_listening(Duration::from_millis(300)) {
        eprintln!("[sidecar] a daemon already listens on {DAEMON_ADDR}; not starting the bundled one");
        return None;
    }
    let Some(bin) = sidecar_binary() else {
        eprintln!("[sidecar] no bundled daemon next to the app (dev build); start it with `bun run dev`");
        return None;
    };
    let dir = match data_dir() {
        Ok(d) => d,
        Err(e) => {
            eprintln!("[sidecar] cannot resolve the data dir: {e}");
            return None;
        }
    };

    // The daemon runs in the data dir, so it must exist before the spawn.
    if let Err(e) = fs::create_dir_all(&dir) {
        eprintln!("[sidecar] cannot create the data dir {}: {e}", dir.display());
        return None;
    }
    let resources = app.path().resource_dir().ok();
    let helpers = resources.as_ref().map(|r| r.join("bin")).filter(|b| b.join("uv").is_file());
    let mut cmd = Command::new(&bin);
    cmd.env("AGENTIC_PARENT_PID", std::process::id().to_string())
        .env(
            "PATH",
            with_bundled_bin(
                daemon_path_env(std::env::var("PATH").ok().as_deref(), std::env::var("HOME").ok().as_deref()),
                helpers.as_deref(),
            ),
        )
        // The packaged app reads API keys from the Keychain only, never a .env (cloud-secrets.ts).
        // The binary is also compiled with .env/bunfig autoload off (build-sidecar.ts), and
        // runs in the data dir rather than whatever directory the app was launched from.
        .env_remove("AGENTIC_ENV")
        .env_remove("MEMORY_DEBUG")
        .env_remove("AGENTIC_ORT_WASM_DIR")
        // An inherited value (e.g. `launchctl setenv`) must not choose what the app runs.
        .env_remove("AGENTIC_VOICE_WORKER_CMD")
        .env_remove("AGENTIC_VOICE_WORKER_SCRIPT")
        .env_remove("AGENTIC_DAEMON_PORT")
        .env_remove("AGENTIC_MODEL_SERVER")
        // ADR-0017: the app fetches the local embedding model (pinned commit + SHA-256 checked)
        // on first start, so cross-language memory search works; nothing personal is sent.
        .env("AGENTIC_EMBED_AUTODOWNLOAD", "1")
        .current_dir(&dir)
        .stdin(Stdio::null());
    if let Some(res) = resources {
        let ort = res.join("ort-wasm");
        if ort.is_dir() {
            cmd.env("AGENTIC_ORT_WASM_DIR", ort);
        }
        // Engine's own local model server (llama.cpp's llama-server), when this build bundles it.
        let server = res.join("model-server").join("llama-server");
        if server.is_file() {
            cmd.env("AGENTIC_MODEL_SERVER", server);
        }
        let voice = res.join("voice-worker").join("voice_worker.py");
        if voice.is_file() {
            cmd.env("AGENTIC_VOICE_WORKER_SCRIPT", voice);
        }
    }
    match open_log(&dir).and_then(|f| Ok((f.try_clone()?, f))) {
        Ok((out, err)) => {
            // The handle is in append mode, so the daemon may cap the file in place.
            cmd.env("AGENTIC_DAEMON_LOG_APPEND", "1");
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
            Some(child)
        }
        Err(e) => {
            eprintln!("[sidecar] failed to start {}: {e}", bin.display());
            None
        }
    }
}

/// Stop the daemon we started: SIGTERM (it closes connectors and sockets), then kill.
pub fn stop(app: &tauri::AppHandle) {
    let state = app.state::<Sidecar>();
    state.stopping.store(true, Ordering::SeqCst);
    let child = state.child.lock().ok().and_then(|mut g| g.take());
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

    /// The daemon address contract (packages/contracts/src/daemon-address.ts) and this constant
    /// both equal the shared fixture.
    #[test]
    fn bundled_helpers_come_first_on_the_daemon_path() {
        let base = "/usr/bin:/bin".to_string();
        assert_eq!(with_bundled_bin(base.clone(), None), "/usr/bin:/bin");
        let bin = std::path::PathBuf::from("/Applications/Engine.app/Contents/Resources/bin");
        assert_eq!(with_bundled_bin(base, Some(&bin)), "/Applications/Engine.app/Contents/Resources/bin:/usr/bin:/bin");
    }

    #[test]
    fn daemon_addr_matches_the_contract_fixture() {
        let fixture: serde_json::Value =
            serde_json::from_str(include_str!("../../../../packages/contracts/fixtures/daemon-address.json")).unwrap();
        let host = fixture["host"].as_str().unwrap();
        let port = fixture["port"].as_u64().unwrap();
        assert_eq!(DAEMON_ADDR, format!("{host}:{port}"));
    }

    #[test]
    fn shell_lines_are_short_plain_and_tagged() {
        assert_eq!(shell_line("hotkey fired: voice").as_deref(), Some("[shell] hotkey fired: voice\n"));
        assert_eq!(shell_line(""), None);
        assert_eq!(shell_line("two\nlines"), None);
        assert_eq!(shell_line(&"a".repeat(201)), None);
        // Every event name the webview may send is itself a valid line.
        for n in EVENT_NAMES {
            assert!(shell_line(n).is_some(), "{n}");
        }
    }

    #[test]
    fn restart_engine_decision() {
        // Quitting wins over everything.
        assert_eq!(restart_decision(true, false, false, true), Some(RestartOutcome::Unavailable));
        // A daemon (ours or a dev one) already answers.
        assert_eq!(restart_decision(false, true, false, true), Some(RestartOutcome::Running));
        // The supervisor is backing off and will restart it: never a second spawn.
        assert_eq!(restart_decision(false, false, true, true), Some(RestartOutcome::Starting));
        // tauri dev: no bundled daemon to start.
        assert_eq!(restart_decision(false, false, false, false), Some(RestartOutcome::Unavailable));
        // Down, nobody watching, binary present: spawn it.
        assert_eq!(restart_decision(false, false, false, true), None);
        assert_eq!(RestartOutcome::Starting.as_str(), "starting");
        assert_eq!(RestartOutcome::Failed.as_str(), "failed");
    }

    #[test]
    fn restart_policy_backs_off_then_gives_up() {
        let mut p = RestartPolicy::default();
        let t0 = Instant::now();
        let delays: Vec<Option<u64>> = (0..6)
            .map(|i| p.on_crash(t0 + Duration::from_secs(i)).map(|d| d.as_secs()))
            .collect();
        assert_eq!(delays, vec![Some(1), Some(2), Some(4), Some(8), Some(16), None]);
    }

    #[test]
    fn restart_policy_forgets_crashes_outside_the_window() {
        let mut p = RestartPolicy::default();
        let t0 = Instant::now();
        for i in 0..5 {
            p.on_crash(t0 + Duration::from_secs(i));
        }
        // Long after: the old crashes no longer count, so it restarts quickly again.
        assert_eq!(p.on_crash(t0 + Duration::from_secs(600)), Some(Duration::from_secs(1)));
    }

    #[test]
    fn sidecar_adopt_kills_a_child_spawned_after_stop_began() {
        let s = Sidecar::default();
        s.stopping.store(true, Ordering::SeqCst);
        let child = Command::new("sleep").arg("30").spawn().unwrap();
        s.adopt(child); // kills and reaps it (a 30 s sleep would otherwise hold the test)
        assert!(s.child.lock().unwrap().is_none());
    }

    fn exited_with(cmd: &str) -> Sidecar {
        let s = Sidecar::default();
        let mut child = Command::new(cmd).spawn().unwrap();
        let _ = child.wait(); // let it exit; try_wait then keeps returning the status
        s.adopt(child);
        s
    }

    #[test]
    fn supervisor_restarts_a_crash_but_not_a_clean_stop() {
        let crashed = exited_with("false");
        assert!(!crashed.is_running());
        assert_eq!(next_step(&crashed.health(), || false), Next::Restart);
        let clean = exited_with("true");
        assert_eq!(next_step(&clean.health(), || false), Next::Done);
    }

    #[test]
    fn supervisor_retries_a_restart_that_did_not_spawn_unless_another_daemon_serves() {
        let none = Sidecar::default();
        assert_eq!(next_step(&none.health(), || false), Next::Restart);
        assert_eq!(next_step(&none.health(), || true), Next::Wait);
        assert_eq!(next_step(&Health::Alive, || panic!("not asked while alive")), Next::Wait);
    }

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
            daemon_path_env(Some("/usr/bin:/bin"), None),
            "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin"
        );
        assert_eq!(
            daemon_path_env(Some("/opt/homebrew/bin:/usr/bin"), None),
            "/opt/homebrew/bin:/usr/bin:/usr/local/bin"
        );
        assert_eq!(
            daemon_path_env(None, Some("/Users/l")),
            "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin:/Users/l/.local/bin"
        );
        assert_eq!(
            daemon_path_env(Some("/Users/l/.local/bin:/usr/bin"), Some("/Users/l")),
            "/Users/l/.local/bin:/usr/bin:/opt/homebrew/bin:/usr/local/bin"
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

    #[test]
    fn utc_iso_matches_known_moments() {
        assert_eq!(utc_iso(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(utc_iso(951_782_400_000), "2000-02-29T00:00:00.000Z");
        assert_eq!(utc_iso(1_797_069_784_123), "2026-12-12T10:03:04.123Z");
        assert_eq!(utc_iso(1_798_761_599_999), "2026-12-31T23:59:59.999Z");
    }

    #[test]
    fn open_log_keeps_the_last_five_runs() {
        use std::io::Write;
        let d = temp_dir("log-five");
        for run in 1..=7 {
            let mut f = open_log(&d).unwrap();
            f.write_all(format!("run {run}").as_bytes()).unwrap();
        }
        let _f = open_log(&d).unwrap();
        // Newest first: run 7 is .1, run 3 is .5; runs 1 and 2 are gone.
        for n in 1..=5 {
            assert_eq!(fs::read_to_string(d.join(format!("logs/daemon.log.{n}"))).unwrap(), format!("run {}", 8 - n));
        }
        assert!(!d.join("logs/daemon.log.6").exists());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn open_log_does_not_spend_a_kept_place_on_an_empty_log() {
        use std::io::Write;
        let d = temp_dir("log-empty");
        {
            let mut f = open_log(&d).unwrap();
            f.write_all(b"run 1").unwrap();
        }
        drop(open_log(&d).unwrap()); // a run that wrote nothing
        let _f = open_log(&d).unwrap();
        assert_eq!(fs::read_to_string(d.join("logs/daemon.log.1")).unwrap(), "run 1");
        assert!(!d.join("logs/daemon.log.2").exists());
        let _ = fs::remove_dir_all(&d);
    }

    /// The daemon caps its log by truncating it in place (log-guard.ts): what the open handle
    /// writes next must land at the start of the file, not at its old offset.
    #[test]
    fn open_log_handle_survives_a_truncate_in_place() {
        use std::io::Write;
        let d = temp_dir("append");
        let mut f = open_log(&d).unwrap();
        f.write_all(b"a long first part of the log\n").unwrap();
        OpenOptions::new().write(true).open(d.join("logs/daemon.log")).unwrap().set_len(0).unwrap();
        f.write_all(b"next\n").unwrap();
        assert_eq!(fs::read(d.join("logs/daemon.log")).unwrap(), b"next\n");
        let _ = fs::remove_dir_all(&d);
    }
}
