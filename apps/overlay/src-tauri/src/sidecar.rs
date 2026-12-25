use std::fs::{self, File, OpenOptions};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::Manager;

pub const DAEMON_ADDR: &str = "127.0.0.1:7777";
const SIDECAR_NAME: &str = "agentic-daemon";
const STOP_GRACE: Duration = Duration::from_secs(10);
pub const TOKEN_WAIT: Duration = Duration::from_secs(15);
const EXTRA_PATH: [&str; 2] = ["/opt/homebrew/bin", "/usr/local/bin"];

const SUPERVISE_EVERY: Duration = Duration::from_secs(2);

#[derive(Default)]
pub struct Sidecar {
    child: Mutex<Option<Child>>,
    stopping: AtomicBool,
    supervising: AtomicBool,
}

impl Sidecar {
    pub fn is_running(&self) -> bool {
        let Ok(mut g) = self.child.lock() else { return false };
        matches!(g.as_mut().map(|c| c.try_wait()), Some(Ok(None)))
    }

    pub fn is_supervising(&self) -> bool {
        self.supervising.load(Ordering::SeqCst)
    }

    fn claim_supervision(&self) -> bool {
        !self.supervising.swap(true, Ordering::SeqCst)
    }

    fn end_supervision(&self) {
        self.supervising.store(false, Ordering::SeqCst);
    }

    fn drop_dead_child(&self) {
        if let Ok(mut g) = self.child.lock() {
            *g = None;
        }
    }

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

#[derive(Debug)]
enum Health {
    Alive,
    Exited(std::process::ExitStatus),
    Missing,
}

#[derive(Debug, PartialEq)]
enum Next {
    Wait,
    Restart,
    Done,
}

fn next_step(health: &Health, other_daemon_listens: impl FnOnce() -> bool) -> Next {
    match health {
        Health::Alive => Next::Wait,
        Health::Exited(status) if status.success() => Next::Done,
        Health::Exited(_) => Next::Restart,
        Health::Missing if other_daemon_listens() => Next::Wait,
        Health::Missing => Next::Restart,
    }
}

#[derive(Default)]
pub struct RestartPolicy {
    crashes: Vec<Instant>,
}

impl RestartPolicy {
    const WINDOW: Duration = Duration::from_secs(120);
    const MAX_CRASHES: usize = 5;

    pub fn on_crash(&mut self, now: Instant) -> Option<Duration> {
        self.crashes.retain(|t| now.duration_since(*t) < Self::WINDOW);
        self.crashes.push(now);
        let n = self.crashes.len();
        if n > Self::MAX_CRASHES {
            return None;
        }
        Some(Duration::from_secs(1u64 << (n - 1)))
    }
}

#[derive(Debug, PartialEq)]
enum Step {
    Wait,
    Done,
    GiveUp,
    RestartIn(Duration),
}

fn supervise_step(health: &Health, other_daemon_listens: impl FnOnce() -> bool, policy: &mut RestartPolicy, now: Instant) -> Step {
    match next_step(health, other_daemon_listens) {
        Next::Wait => Step::Wait,
        Next::Done => Step::Done,
        Next::Restart => policy.on_crash(now).map_or(Step::GiveUp, Step::RestartIn),
    }
}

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

fn with_bundled_bin(path: String, bin: Option<&std::path::Path>) -> String {
    match bin {
        Some(b) => format!("{}:{path}", b.display()),
        None => path,
    }
}

fn sidecar_binary() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let bin = exe.parent()?.join(SIDECAR_NAME);
    bin.is_file().then_some(bin)
}

const KEPT_LOGS: u32 = 5;

fn open_log(data_dir: &Path) -> std::io::Result<File> {
    let logs = data_dir.join("logs");
    fs::create_dir_all(&logs)?;
    let log = logs.join("daemon.log");
    let kept = |n: u32| logs.join(format!("daemon.log.{n}"));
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
        fs::set_permissions(&logs, fs::Permissions::from_mode(0o700))?;
        for n in 1..=KEPT_LOGS {
            if fs::symlink_metadata(kept(n)).map(|m| m.is_file()).unwrap_or(false) {
                fs::set_permissions(kept(n), fs::Permissions::from_mode(0o600))?;
            }
        }
        let f = opts.open(&log)?;
        f.set_permissions(fs::Permissions::from_mode(0o600))?;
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

pub const EVENT_NAMES: [&str; 6] = [
    "mic-opened",
    "mic-unavailable",
    "onboarding-done-talk",
    "onboarding-done-type",
    "onboarding-picks-not-saved",
    "background-failed",
];

pub fn shell_line(line: &str) -> Option<String> {
    let plain = !line.is_empty() && line.len() <= 200 && line.bytes().all(|b| (0x20..0x7f).contains(&b));
    plain.then(|| format!("[shell] {line}\n"))
}

pub fn utc_iso(unix_ms: u64) -> String {
    let (secs, ms) = (unix_ms / 1000, unix_ms % 1000);
    let (days, rem) = (secs / 86_400, secs % 86_400);
    let z = days + 719_468;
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

#[tauri::command]
pub fn note_event(window: tauri::Window, name: String) -> Result<(), String> {
    log_line(&event_line(window.label(), &name)?);
    Ok(())
}

fn event_line(window: &str, name: &str) -> Result<String, String> {
    let allowed = match window {
        "main" | "widget" => true,
        "settings" | "memory" | "orb" => name == "background-failed",
        _ => false,
    };
    if !allowed {
        return Err("not allowed".into());
    }
    let Some(known) = EVENT_NAMES.iter().find(|n| **n == name) else {
        return Err("unknown event".into());
    };
    Ok(format!("{window} window: {known}"))
}

pub fn start(app: &tauri::AppHandle) {
    let state = app.state::<Sidecar>();
    if !state.claim_supervision() {
        return;
    }
    let Some(child) = spawn_daemon(app) else {
        state.end_supervision();
        return;
    };
    state.adopt(child);
    supervise(app.clone());
}

#[derive(Debug, PartialEq, Clone, Copy)]
pub enum RestartOutcome {
    Starting,
    Running,
    Unavailable,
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

fn restart_decision(stopping: bool, listening: bool, supervising: bool, has_binary: bool) -> Option<RestartOutcome> {
    if stopping {
        Some(RestartOutcome::Unavailable)
    } else if listening {
        Some(RestartOutcome::Running)
    } else if supervising {
        Some(RestartOutcome::Starting)
    } else if !has_binary {
        Some(RestartOutcome::Unavailable)
    } else {
        None
    }
}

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
        RestartOutcome::Running
    } else {
        RestartOutcome::Failed
    }
}

struct SupervisingGuard(tauri::AppHandle);
impl Drop for SupervisingGuard {
    fn drop(&mut self) {
        self.0.state::<Sidecar>().end_supervision();
    }
}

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
            let delay = match supervise_step(&health, || daemon_listening(Duration::from_millis(300)), &mut policy, Instant::now()) {
                Step::Wait => continue,
                Step::Done => {
                    eprintln!("[sidecar] the daemon stopped cleanly; not restarting it");
                    return;
                }
                Step::GiveUp => {
                    eprintln!("[sidecar] the daemon keeps failing ({health:?}); not restarting it again. See daemon.log");
                    return;
                }
                Step::RestartIn(delay) => delay,
            };
            eprintln!("[sidecar] the daemon is down ({health:?}); restarting in {}s", delay.as_secs());
            std::thread::sleep(delay);
            if state.stopping.load(Ordering::SeqCst) {
                return;
            }
            state.drop_dead_child();
            if let Some(child) = spawn_daemon(&app) {
                state.adopt(child);
            }
        }
    });
}

const NOT_INHERITED: [&str; 9] = [
    "AGENTIC_ENV",
    "MEMORY_DEBUG",
    "AGENTIC_ORT_WASM_DIR",
    "AGENTIC_VOICE_WORKER_CMD",
    "AGENTIC_VOICE_WORKER_SCRIPT",
    "AGENTIC_DAEMON_PORT",
    "AGENTIC_MODEL_SERVER",
    "AGENTIC_SCREEN_HELPER",
    "AGENTIC_MAC_CONTROL",
];

fn daemon_command(bin: &Path, data_dir: &Path, path: String, resources: Option<&Path>) -> Command {
    let helpers = resources.map(|r| r.join("bin")).filter(|b| b.join("uv").is_file());
    let mut cmd = Command::new(bin);
    cmd.env("AGENTIC_PARENT_PID", std::process::id().to_string())
        .env("PATH", with_bundled_bin(path, helpers.as_deref()))
        .env("AGENTIC_EMBED_AUTODOWNLOAD", "1")
        .current_dir(data_dir)
        .stdin(Stdio::null());
    for name in NOT_INHERITED {
        cmd.env_remove(name);
    }
    if let Some(res) = resources {
        let ort = res.join("ort-wasm");
        if ort.is_dir() {
            cmd.env("AGENTIC_ORT_WASM_DIR", ort);
        }
        let server = res.join("model-server").join("llama-server");
        if server.is_file() {
            cmd.env("AGENTIC_MODEL_SERVER", server);
        }
        for (name, helper) in [("AGENTIC_SCREEN_HELPER", "screen-helper"), ("AGENTIC_MAC_CONTROL", "mac-control")] {
            let program = res.join("mac-helpers").join(helper);
            if program.is_file() {
                cmd.env(name, program);
            }
        }
        let voice = res.join("voice-worker").join("voice_worker.py");
        if voice.is_file() {
            cmd.env("AGENTIC_VOICE_WORKER_SCRIPT", voice);
        }
    }
    cmd
}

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

    if let Err(e) = fs::create_dir_all(&dir) {
        eprintln!("[sidecar] cannot create the data dir {}: {e}", dir.display());
        return None;
    }
    let resources = app.path().resource_dir().ok();
    let path = daemon_path_env(std::env::var("PATH").ok().as_deref(), std::env::var("HOME").ok().as_deref());
    let mut cmd = daemon_command(&bin, &dir, path, resources.as_deref());
    match open_log(&dir).and_then(|f| Ok((f.try_clone()?, f))) {
        Ok((out, err)) => {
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

pub fn stop(app: &tauri::AppHandle) {
    let state = app.state::<Sidecar>();
    state.stopping.store(true, Ordering::SeqCst);
    let child = state.child.lock().ok().and_then(|mut g| g.take());
    let Some(mut child) = child else { return };
    if matches!(child.try_wait(), Ok(Some(_))) {
        return;
    }
    #[cfg(unix)]
    {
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
        for n in EVENT_NAMES {
            assert!(shell_line(n).is_some(), "{n}");
        }
    }

    #[test]
    fn restart_engine_decision() {
        assert_eq!(restart_decision(true, false, false, true), Some(RestartOutcome::Unavailable));
        assert_eq!(restart_decision(false, true, false, true), Some(RestartOutcome::Running));
        assert_eq!(restart_decision(false, false, true, true), Some(RestartOutcome::Starting));
        assert_eq!(restart_decision(false, false, false, false), Some(RestartOutcome::Unavailable));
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
        assert_eq!(p.on_crash(t0 + Duration::from_secs(600)), Some(Duration::from_secs(1)));
    }

    #[test]
    fn sidecar_adopt_kills_a_child_spawned_after_stop_began() {
        let s = Sidecar::default();
        s.stopping.store(true, Ordering::SeqCst);
        let child = Command::new("sleep").arg("30").spawn().unwrap();
        s.adopt(child);
        assert!(s.child.lock().unwrap().is_none());
    }

    fn exited_with(cmd: &str) -> Sidecar {
        let s = Sidecar::default();
        let mut child = Command::new(cmd).spawn().unwrap();
        let _ = child.wait();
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
    fn data_dir_matches_the_cases_the_daemon_is_tested_with() {
        let cases: serde_json::Value = serde_json::from_str(include_str!("../fixtures/data-dir.json")).unwrap();
        let cases = cases.as_array().unwrap();
        assert!(!cases.is_empty());
        for c in cases {
            let var = |name: &str| c[name].as_str().map(str::to_string);
            let got = data_dir_from(var("AGENTIC_DATA_DIR"), var("HOME")).unwrap();
            assert_eq!(got, PathBuf::from(c["folder"].as_str().unwrap()), "{}", c["case"]);
        }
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

    #[test]
    fn one_supervisor_at_a_time() {
        let s = Sidecar::default();
        assert!(s.claim_supervision());
        assert!(s.is_supervising());
        assert!(!s.claim_supervision());
        s.end_supervision();
        assert!(s.claim_supervision());
    }

    #[test]
    fn a_daemon_that_never_spawns_is_given_up_too() {
        let none = Sidecar::default();
        let mut policy = RestartPolicy::default();
        let t0 = Instant::now();
        let steps: Vec<Step> = (0..6)
            .map(|i| supervise_step(&none.health(), || false, &mut policy, t0 + Duration::from_secs(i)))
            .collect();
        assert!(steps[..5].iter().all(|s| matches!(s, Step::RestartIn(_))), "{steps:?}");
        assert_eq!(steps[5], Step::GiveUp);
    }

    #[test]
    fn a_healthy_or_cleanly_stopped_daemon_is_not_counted_as_a_crash() {
        let mut policy = RestartPolicy::default();
        let now = Instant::now();
        assert_eq!(supervise_step(&Health::Alive, || false, &mut policy, now), Step::Wait);
        assert_eq!(supervise_step(&exited_with("true").health(), || false, &mut policy, now), Step::Done);
        assert!(policy.crashes.is_empty());
    }

    #[test]
    fn a_dropped_dead_child_leaves_the_daemon_missing() {
        let s = exited_with("false");
        assert!(matches!(s.health(), Health::Exited(_)));
        s.drop_dead_child();
        assert!(matches!(s.health(), Health::Missing));
    }

    #[test]
    fn each_window_may_log_only_its_own_words() {
        for window in ["main", "widget"] {
            for name in EVENT_NAMES {
                assert_eq!(event_line(window, name), Ok(format!("{window} window: {name}")));
            }
            assert_eq!(event_line(window, "what the user said"), Err("unknown event".into()));
        }
        for window in ["settings", "memory", "orb"] {
            for name in EVENT_NAMES.into_iter().chain(["what the user said", "background-failed ", ""]) {
                let expected = if name == "background-failed" { Ok(format!("{window} window: background-failed")) } else { Err("not allowed".to_string()) };
                assert_eq!(event_line(window, name), expected, "{window} {name:?}");
            }
        }
        for window in ["other", "Settings", "main2", ""] {
            for name in EVENT_NAMES {
                assert_eq!(event_line(window, name), Err("not allowed".into()), "{window:?} {name}");
            }
        }
    }

    fn env_of(cmd: &Command, name: &str) -> Option<Option<PathBuf>> {
        cmd.get_envs().find(|(k, _)| *k == name).map(|(_, v)| v.map(PathBuf::from))
    }

    #[test]
    fn the_daemon_does_not_inherit_what_chooses_the_code_or_the_keys() {
        let cmd = daemon_command(Path::new("/app/agentic-daemon"), Path::new("/data"), "/usr/bin".into(), None);
        for name in [
            "AGENTIC_ENV",
            "MEMORY_DEBUG",
            "AGENTIC_ORT_WASM_DIR",
            "AGENTIC_VOICE_WORKER_CMD",
            "AGENTIC_VOICE_WORKER_SCRIPT",
            "AGENTIC_DAEMON_PORT",
            "AGENTIC_MODEL_SERVER",
            "AGENTIC_SCREEN_HELPER",
            "AGENTIC_MAC_CONTROL",
        ] {
            assert_eq!(env_of(&cmd, name), Some(None), "{name}");
        }
        assert_eq!(cmd.get_current_dir(), Some(Path::new("/data")));
        assert_eq!(env_of(&cmd, "PATH"), Some(Some("/usr/bin".into())));
        assert_eq!(env_of(&cmd, "AGENTIC_EMBED_AUTODOWNLOAD"), Some(Some("1".into())));
    }

    #[test]
    fn the_daemon_gets_the_helpers_the_app_carries() {
        let res = temp_dir("resources");
        for file in ["bin/uv", "ort-wasm/ort.wasm", "model-server/llama-server", "mac-helpers/screen-helper", "mac-helpers/mac-control", "voice-worker/voice_worker.py"] {
            fs::create_dir_all(res.join(file).parent().unwrap()).unwrap();
            fs::write(res.join(file), "").unwrap();
        }
        let cmd = daemon_command(Path::new("/app/agentic-daemon"), Path::new("/data"), "/usr/bin".into(), Some(&res));
        assert_eq!(env_of(&cmd, "PATH"), Some(Some(format!("{}:/usr/bin", res.join("bin").display()).into())));
        assert_eq!(env_of(&cmd, "AGENTIC_ORT_WASM_DIR"), Some(Some(res.join("ort-wasm"))));
        assert_eq!(env_of(&cmd, "AGENTIC_MODEL_SERVER"), Some(Some(res.join("model-server/llama-server"))));
        assert_eq!(env_of(&cmd, "AGENTIC_SCREEN_HELPER"), Some(Some(res.join("mac-helpers/screen-helper"))));
        assert_eq!(env_of(&cmd, "AGENTIC_MAC_CONTROL"), Some(Some(res.join("mac-helpers/mac-control"))));
        assert_eq!(env_of(&cmd, "AGENTIC_VOICE_WORKER_SCRIPT"), Some(Some(res.join("voice-worker/voice_worker.py"))));
        let _ = fs::remove_dir_all(&res);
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
        drop(open_log(&d).unwrap());
        let _f = open_log(&d).unwrap();
        assert_eq!(fs::read_to_string(d.join("logs/daemon.log.1")).unwrap(), "run 1");
        assert!(!d.join("logs/daemon.log.2").exists());
        let _ = fs::remove_dir_all(&d);
    }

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
