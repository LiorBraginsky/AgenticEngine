use std::process::Command;

use mac_windows::accessibility::{as_elements, Performed};
use mac_windows::geometry::{lies_over, shortened};
use mac_windows::reading::owners;
use objc2_app_kit::NSWorkspace;
use objc2_foundation::{NSBundle, NSString};

use super::*;
use crate::forward::{goes_to_its_space, is_ready, running};
use crate::listing::{app_line, best_match, titled, Match};

const COME_FORWARD: Duration = Duration::from_millis(1500);
const OPEN_FOR: Duration = Duration::from_secs(5);
const READY_FOR: Duration = Duration::from_millis(2000);
const NOT_HERE: &str = "The app is in front, but no window with this title is on this desktop. It may be on another desktop, where Engine cannot take it from: tell the user and ask them to go there, or go on in the window that is here if it will do.";
const UNTITLED: &str = "a window without a title";
const NO_APP: &str = "No installed app has this name.";
const APP_FOLDERS: [&str; 4] = ["/Applications", "/System/Applications", "/System/Applications/Utilities", "/Applications/Utilities"];

fn installed_as(name: &str) -> Option<String> {
    #[allow(deprecated, reason = "no other call finds an app by its name")]
    NSWorkspace::sharedWorkspace().fullPathForApplication(&NSString::from_str(name)).map(|path| path.to_string())
}

fn installed(name: &str) -> Result<String, Failed> {
    if let Some(path) = installed_as(name) {
        return Ok(path);
    }
    let own = std::env::var("HOME").map(|home| format!("{home}/Applications"));
    let apps: Vec<(String, String)> = APP_FOLDERS
        .iter()
        .map(ToString::to_string)
        .chain(own)
        .filter_map(|folder| std::fs::read_dir(folder).ok())
        .flat_map(|entries| entries.filter_map(Result::ok))
        .filter_map(|entry| Some((entry.file_name().to_str()?.strip_suffix(".app")?.to_string(), entry.path().to_str()?.to_string())))
        .collect();
    let names: Vec<String> = apps.iter().map(|(name, _)| name.clone()).collect();
    match best_match(name, &names) {
        Match::One(n) | Match::Like(n) => Ok(apps[n].1.clone()),
        Match::Many(found) => failed("several_apps", format!("Several apps fit this name: {}. Give one of them.", listed(&names, &found))),
        Match::None => failed("no_such_app", NO_APP),
    }
}

fn listed(names: &[String], which: &[usize]) -> String {
    which.iter().map(|n| format!("{:?}", names[*n])).collect::<Vec<_>>().join(", ")
}

fn title(window: &Element) -> String {
    shortened(&window.text("AXTitle").unwrap_or_default(), 200)
}

impl Hands {
    pub(super) fn list(&self) -> String {
        let mut out = String::new();
        let shown = front(&self.ignored).map(|f| f.pid);
        let untitled = [UNTITLED.to_string()];
        for pid in owners(&self.ignored) {
            let Some((_, name, _)) = app_of(pid) else { continue };
            let windows = Element::app(pid).get("AXWindows").map(|v| as_elements(&v)).unwrap_or_default();
            let titles: Vec<String> = windows.iter().map(title).map(|t| if t.is_empty() { UNTITLED.into() } else { format!("{t:?}") }).collect();
            out.push_str(&app_line(&name, if titles.is_empty() { &untitled } else { &titles }, shown == Some(pid)));
        }
        if out.is_empty() { "No other app has a window open.".into() } else { out }
    }

    fn find(&self, app: &str, window: Option<&str>, loosely: bool, any: bool) -> Result<(i32, Option<Element>), Failed> {
        let (pids, names): (Vec<i32>, Vec<String>) = owners(&self.ignored).into_iter().filter_map(|pid| Some((pid, app_of(pid)?.1))).unzip();
        let pid = match best_match(app, &names) {
            Match::One(n) => pids[n],
            Match::Like(n) if loosely => pids[n],
            Match::Like(n) => return failed("app_not_open", format!("No open app has exactly this name. Did you mean {:?}? If so, give that name.", names[n])),
            Match::Many(found) => return failed("several_apps", format!("Several open apps fit this name: {}. Give one of them.", listed(&names, &found))),
            Match::None => return failed("app_not_open", "No open app has this name. Use a name from list_windows, or open_app."),
        };
        let Some(part) = window.map(|w| w.trim().to_lowercase()).filter(|w| !w.is_empty()) else { return Ok((pid, None)) };
        let windows = Element::app(pid).get("AXWindows").map(|v| as_elements(&v)).unwrap_or_default();
        if windows.is_empty() && part == UNTITLED {
            return Ok((pid, None));
        }
        let titles: Vec<String> = windows.iter().map(|w| Some(title(w)).filter(|t| !t.is_empty()).unwrap_or_else(|| UNTITLED.into())).collect();
        let found = titled(&part, &titles);
        match found[..] {
            [] => failed("no_such_window", "This app has no window with this title. Use a title from list_windows."),
            [_, _, ..] if !any => failed("several_windows", format!("Several windows fit this title: {}. Nothing was done: the user has to choose.", listed(&titles, &found))),
            [first, ..] => {
                let shown = front(&self.ignored).filter(|f| f.pid == pid).map(|f| f.rect());
                let behind = found.iter().find(|n| windows[**n].rect().zip(shown).is_some_and(|(a, b)| !a.close_to(&b, SAME_FIELD)));
                Ok((pid, windows.get(*behind.unwrap_or(&first)).cloned()))
            }
        }
    }

    pub(super) fn close(&self, app: &str, window: Option<&str>) -> Done {
        let (pid, chosen) = self.find(app, window, false, false)?;
        allowed(pid)?;
        if window.is_some() && chosen.is_none() {
            return failed("no_such_window", "Nothing was closed. This app does not show which windows it has.");
        }
        let last_used = || ["AXFocusedWindow", "AXMainWindow"].iter().find_map(|name| Element::app(pid).get(name).and_then(as_element));
        let window = chosen.or_else(last_used).ok_or_else(|| Failed::new("no_such_window", "This app has no window to close."))?;
        let button = window.get("AXCloseButton").and_then(as_element).ok_or_else(|| Failed::new("no_close_button", "Nothing was closed. This window has no close button."))?;
        self.in_time()?;
        if button.perform("AXPress") == Performed::Unsupported {
            return failed("press_refused", "Nothing was closed. The window did not take the press.");
        }
        let gone = wait_until(COME_FORWARD, || window.rect().is_none());
        Ok(if gone { Did::Said("The window is closed.".into()) } else { Did::Acted("The window is still open. The app may be asking whether to save.", pid) })
    }

    pub(super) fn switch_to(&self, app: &str, window: Option<&str>) -> Done {
        self.in_time()?;
        let (pid, chosen) = match self.find(app, window, false, true) {
            Err(Failed { code: "app_not_open", .. }) if window.is_none() && installed_as(app).is_some() => return self.open(app),
            Err(Failed { code: "app_not_open", .. }) => match self.find(app, window, true, true) {
                Err(Failed { code: "app_not_open", .. }) if window.is_none() => return self.open(app),
                found => found?,
            },
            Err(Failed { code: "no_such_window", .. }) => {
                let (pid, _) = self.find(app, None, false, true)?;
                allowed(pid)?;
                if !comes_forward(pid, None, || front(&self.ignored).is_some_and(|f| f.pid == pid)) {
                    return failed("not_in_front", ELSEWHERE);
                }
                self.find(app, window, false, true).map_err(|why| if why.code == "no_such_window" { Failed::new("no_such_window", NOT_HERE) } else { why })?
            }
            found => found?,
        };
        allowed(pid)?;
        let is_used = |w: &Element| Element::app(pid).get("AXFocusedWindow").and_then(as_element).is_some_and(|used| used.is(w));
        let is_shown = |w: &Element, f: &Rect| w.rect().map_or(true, |r| r.close_to(f, SAME_FIELD) || lies_over(&r, f) && is_used(w));
        let there = || front(&self.ignored).is_some_and(|f| f.pid == pid && chosen.as_ref().map_or(true, |w| is_shown(w, &f.rect())));
        if comes_forward(pid, chosen.as_ref(), there) {
            return Ok(Did::Acted("It is in front now.", pid));
        }
        if front(&self.ignored).is_some_and(|f| f.pid == pid) {
            return Ok(Did::Acted("The app is in front, but with another of its windows. If this one will do, go on here.", pid));
        }
        failed("not_in_front", ELSEWHERE)
    }

    pub(super) fn open(&self, app: &str) -> Done {
        self.in_time()?;
        let path = installed(app)?;
        let bundle = NSBundle::bundleWithPath(&NSString::from_str(&path)).and_then(|b| b.bundleIdentifier()).map(|b| b.to_string()).unwrap_or_default();
        if let Some(why) = to_hands(&bundle) {
            return Err(off_limits(why));
        }
        if !Command::new("/usr/bin/open").args(["-a", &path]).output().is_ok_and(|o| o.status.success()) {
            return failed("not_opened", "The app did not open.");
        }
        let there = || front(&self.ignored).is_some_and(|f| app_of(f.pid).is_some_and(|(_, _, b)| b == bundle));
        let asked = Instant::now();
        wait_until(OPEN_FOR, || there() || (asked.elapsed() > READY_FOR && running(&bundle).is_some_and(is_ready)));
        match running(&bundle) {
            Some(pid) if there() || (is_ready(pid) && goes_to_its_space(pid, there)) => Ok(Did::Acted("The app is open and in front.", pid)),
            Some(pid) if is_ready(pid) && owners(&self.ignored).contains(&pid) => failed("not_in_front", ELSEWHERE),
            _ => Ok(Did::Said("The app is starting, but it shows no window yet. Call read_window to see it.".into())),
        }
    }
}
