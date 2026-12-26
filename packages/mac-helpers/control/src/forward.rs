use std::process::Command;
use std::thread::sleep;
use std::time::{Duration, Instant};

use mac_windows::accessibility::{as_elements, Element};
use objc2::rc::Retained;
use objc2_app_kit::{NSApplicationActivationOptions, NSRunningApplication};
use objc2_foundation::{NSString, NSURL};

const STEP: Duration = Duration::from_millis(50);
const COME_FORWARD: Duration = Duration::from_millis(1500);
const DOCK: &str = "com.apple.dock";
const DOCK_PRESSES: usize = 2;

pub fn app_of(pid: i32) -> Option<(Retained<NSRunningApplication>, String, String)> {
    let app = NSRunningApplication::runningApplicationWithProcessIdentifier(pid)?;
    let name = app.localizedName().map(|n| n.to_string()).unwrap_or_default();
    let bundle = app.bundleIdentifier().map(|b| b.to_string()).unwrap_or_default();
    Some((app, name, bundle))
}

pub fn running(bundle: &str) -> Option<i32> {
    NSRunningApplication::runningApplicationsWithBundleIdentifier(&NSString::from_str(bundle)).iter().map(|a| a.processIdentifier()).find(|pid| *pid > 0)
}

pub fn is_ready(pid: i32) -> bool {
    app_of(pid).is_some_and(|(app, ..)| app.isFinishedLaunching())
}

pub fn wait_until(limit: Duration, mut done: impl FnMut() -> bool) -> bool {
    let until = Instant::now() + limit;
    loop {
        if done() {
            return true;
        }
        if Instant::now() > until {
            return false;
        }
        sleep(STEP);
    }
}

fn bring_forward(pid: i32, window: Option<&Element>) {
    if let Some(window) = window {
        window.set("AXMinimized", false);
        window.perform("AXRaise");
    }
    Element::app(pid).turn_on("AXFrontmost");
    if let Some((app, ..)) = app_of(pid) {
        app.activateWithOptions(NSApplicationActivationOptions::empty());
    }
}

fn in_dock(pid: i32) -> Option<Element> {
    let app = std::fs::canonicalize(app_of(pid)?.0.bundleURL()?.path()?.to_string()).ok()?;
    let place = |url: &str| std::fs::canonicalize(NSURL::URLWithString(&NSString::from_str(url))?.path()?.to_string()).ok();
    let parts = |e: &Element| e.get("AXChildren").map(|v| as_elements(&v)).unwrap_or_default();
    parts(&Element::app(running(DOCK)?)).iter().flat_map(parts).find(|item| item.address().and_then(|url| place(&url)).is_some_and(|path| path == app))
}

pub fn goes_to_its_space(pid: i32, there: impl Fn() -> bool) -> bool {
    let Some(icon) = in_dock(pid) else { return false };
    (0..DOCK_PRESSES).any(|_| {
        icon.perform("AXPress");
        wait_until(COME_FORWARD, &there)
    })
}

pub fn comes_forward(pid: i32, window: Option<&Element>, there: impl Fn() -> bool) -> bool {
    bring_forward(pid, window);
    if wait_until(COME_FORWARD, &there) {
        return true;
    }
    let bundle = app_of(pid).map(|(_, _, bundle)| bundle).unwrap_or_default();
    let opened = !bundle.is_empty() && Command::new("/usr/bin/open").args(["-b", &bundle]).output().is_ok_and(|o| o.status.success());
    if let Some(window) = window {
        window.perform("AXRaise");
    }
    (opened && wait_until(COME_FORWARD, &there)) || goes_to_its_space(pid, there)
}
