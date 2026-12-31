use std::cell::RefCell;
use std::collections::VecDeque;
use std::io::{stdout, Write};
use std::process::Command;
use std::thread::sleep;
use std::time::{Duration, Instant};

use mac_windows::accessibility::{as_element, as_elements, is_allowed, Element, Lineage, Performed};
use mac_windows::closed::{to_hands, Closed};
use mac_windows::geometry::{shortened, Rect};
use mac_windows::reading::{front, look, owners, text_now, Place, Seen, Sight};
use mac_windows::window::{takes_text, Holds, Node, Unseen};
use objc2_app_kit::NSWorkspace;
use objc2_foundation::{NSBundle, NSString};

use crate::calls::{StepIs, Answered, Call, Direction, Failed, Look, Target};
use crate::place::Line;
use crate::drafts::{Drafts, Field, Place as Spot};
use crate::forward::{app_of, comes_forward, goes_to_its_space, is_ready, running, wait_until};
use crate::input;
use crate::rpc::working_at;
use crate::second_look::{clickable_between, look_at, looks_final, Looked};
use crate::listing::{best_match, change, element_id, is_in_page, is_own_field, is_typed_already, listing, hold, names, only_goes_to_the_web, only_looks_up, same_name, same_text, titled, Around, Change, Hold, Match, Name, MANY_LINES};

mod planned;
mod sending;

const TURNED_OFF: &str = "Nothing was done. This element is turned off in the app right now.";
const KEEP: usize = 4;
const COME_FORWARD: Duration = Duration::from_millis(1500);
const OPEN_FOR: Duration = Duration::from_secs(5);
const SETTLE: Duration = Duration::from_millis(250);
const CHANGE_FOR: Duration = Duration::from_millis(1000);
const FRAME_GOES: Duration = Duration::from_millis(600);
const FOCUS_WAIT: Duration = Duration::from_millis(600);
const PAGE_SHARE: f64 = 0.8;
const SAME_FIELD: f64 = 12.0;
const PASSWORD: &str = "AXSecureTextField";
const NOT_ALLOWED: &str = "macOS does not let Engine use other apps yet. Nothing was done. Tell the user: open System Settings, Privacy & Security, Accessibility, turn Engine on there (it may be listed as \"overlay\"), then try again.";
const HIDDEN: &str = "Nothing was done. Another window lies over this element: ask the user to move it, then call read_window again.";
const CHANGED: &str = "Nothing was done. The window has changed since you read it.";
const ACT_WITHIN: Duration = Duration::from_secs(20);
const TOO_LATE: &str = "Nothing was done. The app answers too slowly right now: call read_window and try again.";
const READY_FOR: Duration = Duration::from_millis(2000);
const ELSEWHERE: &str = "Nothing was done. The app is open, but its window did not come to the front: it is on another desktop or hidden, and macOS did not switch to it. Say that to the user and ask them to click the app in the Dock; then go on. macOS switches by itself when \"When switching to an application, switch to a Space with open windows for the application\" is on in System Settings, Desktop & Dock.";
const NOT_HERE: &str = "The app is in front, but no window with this title is on this desktop. It may be on another desktop, where Engine cannot take it from: tell the user and ask them to go there, or go on in the window that is here if it will do.";
const TAKEN: &str = "Typed, and Tab was pressed so that the field takes it. The app may have chosen a suggestion: check that it is exactly the one the user meant before you go on.";
const TAKEN_AS_IS: &str = "The text was in the field already, so nothing was typed; Tab was pressed so that the field takes it. Check that it took exactly the one the user meant before you go on.";
const FILE_PANELS: [&str; 2] = ["open-panel", "save-panel"];
const LISTED_CHARS: usize = 200;
const MAX_SHOWN: usize = 4_000;
const UNTITLED: &str = "a window without a title";
const NO_APP: &str = "No installed app has this name.";
const APP_FOLDERS: [&str; 4] = ["/Applications", "/System/Applications", "/System/Applications/Utilities", "/Applications/Utilities"];

type Done = Result<Did, Failed>;

enum Did {
    Said(String),
    Acted(&'static str, i32),
    Unsure(&'static str, i32),
}

fn failed<T>(code: &'static str, why: impl Into<String>) -> Result<T, Failed> {
    Err(Failed::new(code, why))
}

fn changed() -> Failed {
    Failed::new("window_changed", CHANGED)
}

fn off_limits(why: Closed) -> Failed {
    Failed::new("app_off_limits", why.why())
}

struct Reading {
    id: u64,
    app: String,
    sight: Sight,
    nodes: Vec<Node>,
    names: Vec<Name>,
    whole: bool,
}

pub struct Hands {
    ignored: Vec<i32>,
    readings: VecDeque<Reading>,
    last: u64,
    written: RefCell<Drafts<Element>>,
    on: RefCell<Option<String>>,
    look: RefCell<Option<Look>>,
    looked: RefCell<Option<(Element, Look)>>,
    lines: RefCell<Vec<Line>>,
    holds: RefCell<Option<String>>,
    asked_at: Instant,
    same_page: Option<bool>,
    left: Option<planned::Left>,
    is_on_now: bool,
    before: Option<Vec<Node>>,
    went_out: bool,
}

#[derive(Clone, Copy, PartialEq)]
enum Press {
    Asked,
    Checked,
    Allowed,
}

impl Field for Element {
    fn holds(&self) -> Holds {
        Element::holds(self, "AXValue")
    }
    fn is_gone(&self) -> bool {
        Element::holds(self, "AXRole") == Holds::Gone
    }
    fn same(&self, other: &Self) -> bool {
        self.is(other)
    }
}

struct Held<'a> {
    element: &'a Element,
    node: &'a Node,
    sight: &'a Sight,
    n: usize,
}

fn parent_of(pid: i32) -> Option<i32> {
    let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
    let read = unsafe { libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 0, std::ptr::from_mut(&mut info).cast(), size) };
    (read == size && info.pbi_ppid > 1).then_some(info.pbi_ppid as i32)
}

fn allowed(pid: i32) -> Result<(), Failed> {
    app_of(pid).and_then(|(_, _, bundle)| to_hands(&bundle)).map_or(Ok(()), |why| Err(off_limits(why)))
}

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

fn tell_place(rect: Option<&Rect>) {
    let mut out = stdout().lock();
    let _ = writeln!(out, "{}", working_at(rect)).and_then(|()| out.flush());
}

fn is_on_top(held: &Held, rect: &Rect) -> bool {
    Element::whole_screen().at(rect.x + rect.w / 2.0, rect.y + rect.h / 2.0).is_some_and(|e| e.belongs_to(held.sight.front.pid))
}

fn reachable(held: &Held, rect: &Rect) -> Result<(), Failed> {
    tell_place(None);
    if wait_until(FRAME_GOES, || is_on_top(held, rect)) { Ok(()) } else { failed("covered", HIDDEN) }
}

fn click(held: &Held, rect: &Rect) -> Result<(), Failed> {
    let place = held.element.rect();
    tell_place(None);
    if !wait_until(FRAME_GOES, || is_on_top(held, rect) && !clickable_between(held.element, rect)) {
        if !is_on_top(held, rect) {
            return failed("covered", HIDDEN);
        }
        return failed("another_part", "Nothing was pressed. Another button or link lies in the middle of this element: take that one by its own id.");
    }
    if held.element.rect() != place {
        return Err(changed());
    }
    input::click(rect);
    Ok(())
}

fn text_at_cursor_in_page(pid: i32) -> bool {
    let app = Element::app(pid);
    let Some(field) = app.get("AXFocusedUIElement").and_then(as_element) else { return app.holds("AXFocusedUIElement") == Holds::Silent };
    let Some(Lineage { own, above, .. }) = field.lineage() else { return true };
    takes_text(&own.role) && is_in_page(&above) && !only_looks_up(&own, &above) && matches!(field.holds("AXValue"), Holds::Text | Holds::Silent)
}

impl Hands {
    pub fn new() -> Self {
        Element::whole_screen();
        let ignored = std::iter::successors(Some(std::process::id() as i32), |pid| parent_of(*pid)).collect();
        Hands { ignored, readings: VecDeque::new(), last: 0, written: RefCell::new(Drafts::new()), on: RefCell::default(), look: RefCell::default(), looked: RefCell::default(), lines: RefCell::default(), holds: RefCell::default(), asked_at: Instant::now(), same_page: None, left: None, is_on_now: false, before: None, went_out: false }
    }

    pub fn act(&mut self, call: Call, asked_at: Instant) -> Answered {
        self.asked_at = asked_at;
        self.on.take();
        self.look.take();
        self.lines.take();
        self.holds.take();
        self.same_page = None;
        self.is_on_now = false;
        self.before = None;
        self.went_out = false;
        let result = if let Call::InPlan(step, order) = call {
            self.step(*step, order)
        } else {
            self.left = None;
            self.done(call)
        };
        Answered { result, on: self.on.take(), look: self.look.take(), lines: self.lines.take(), holds: self.holds.take(), same_page: self.same_page, went_out: self.went_out }
    }

    fn done(&mut self, call: Call) -> Result<String, Failed> {
        if !is_allowed(true) {
            return failed("no_permission", NOT_ALLOWED);
        }
        let held_in = match &call {
            Call::Press(Target { element, .. }) | Call::PressChecked(Target { element, .. }) | Call::PressFinal(Target { element, .. }) | Call::PressEnter(Target { element, .. }) | Call::PressEnterFinal { element, .. } | Call::PressSamePlace { element, .. } | Call::TypeText { element, .. } | Call::Scroll { element, .. } => self.held_in(element),
            _ => None,
        };
        let done = self.carry_out(call);
        self.told(done, held_in)
    }

    fn held_in(&self, element: &str) -> Option<i32> {
        element_id(element).and_then(|(id, _)| self.readings.iter().find(|r| r.id == id)).map(|r| r.sight.front.pid)
    }

    fn carry_out(&mut self, call: Call) -> Done {
        match call {
            Call::ListWindows(_) => Ok(Did::Said(self.list())),
            Call::ReadWindow(_) => self.read().map(Did::Said),
            Call::SwitchTo { app, window } => self.switch_to(&app, window.as_deref()),
            Call::CloseWindow { app, window } => self.close(&app, window.as_deref()),
            Call::OpenApp { app } => self.open(&app),
            Call::Press(target) => self.press(&target, Press::Asked),
            Call::PressChecked(target) => self.press(&target, Press::Checked),
            Call::PressFinal(target) => self.press(&target, Press::Allowed),
            Call::PressEnter(target) => self.press_enter(&target, None),
            Call::PressEnterFinal { app, name, element, text } => self.press_enter(&Target { app, name, element }, Some(&text)),
            Call::LookFinal { app, name, element, text } => self.look_final(&Target { app, name, element }, text.is_some()),
            Call::PressSamePlace { app, name, element, text, place } => self.press_same_place(&Target { app, name, element }, text.as_deref(), &place),
            Call::TypeText { app, name, element, text, replace, take } => self.type_text(&Target { app, name, element }, &text, replace, take),
            Call::Scroll { app, name, element, direction, pages } => self.scroll(&Target { app, name, element }, direction, pages.unwrap_or(1)),
            Call::InPlan(step, _) => self.carry_out(*step),
        }
    }

    fn told(&mut self, done: Done, held_in: Option<i32>) -> Result<String, Failed> {
        match done {
            Ok(Did::Said(text)) => Ok(text),
            Ok(Did::Acted(what, pid) | Did::Unsure(what, pid)) => Ok(format!("{what} {}", self.after(pid))),
            Err(Failed { code: "window_changed", why }) => {
                let same_app = held_in.is_some() && front(&self.ignored).map(|f| f.pid) == held_in;
                let now = if same_app { self.read().map_or_else(|e| e.why, |text| format!("This is how it looks now.\n{text}")) } else { "Call read_window to see what is in front now.".into() };
                failed("window_changed", format!("{why} {now}"))
            }
            Err(why) => Err(why),
        }
    }

    fn in_time(&self) -> Result<(), Failed> {
        if self.asked_at.elapsed() < ACT_WITHIN { Ok(()) } else { failed("too_late", TOO_LATE) }
    }

    fn after(&mut self, pid: i32) -> String {
        let before = self.before.take().or_else(|| self.readings.back().filter(|r| r.sight.front.pid == pid).map(|r| r.nodes.clone()));
        let since = Instant::now();
        sleep(SETTLE);
        loop {
            if let Some(other) = front(&self.ignored).filter(|f| f.pid != pid) {
                let name = app_of(other.pid).map(|(_, name, _)| name).unwrap_or_default();
                return format!("Another app is in front now: {name:?}. Call read_window if you need to see it, or switch_to to go back.");
            }
            let (reading, text) = match self.see() {
                Ok(seen) => seen,
                Err(e) => return format!("The window cannot be read after it: {}", e.why),
            };
            let changed = before.as_ref().map_or(Change::Seen, |b| change(b, &reading.nodes, reading.whole));
            if changed != Change::Seen && since.elapsed() < CHANGE_FOR {
                sleep(SETTLE);
                continue;
            }
            self.keep(reading);
            let what = match changed {
                Change::Seen => "This is how the window looks now; if it is still loading, call read_window a little later.",
                Change::Nothing => "Nothing in the window has changed so far. This is how it looks.",
                Change::Unsure => "A part of the window cannot be read, so it is not known whether something changed there. Do not do the same again. This is how it looks.",
            };
            return format!("{what}\n{text}");
        }
    }

    fn list(&self) -> String {
        let mut out = String::new();
        for pid in owners(&self.ignored) {
            let Some((_, name, _)) = app_of(pid) else { continue };
            let windows = Element::app(pid).get("AXWindows").map(|v| as_elements(&v)).unwrap_or_default();
            let titles: Vec<String> = windows.iter().map(title).map(|t| if t.is_empty() { UNTITLED.into() } else { format!("{t:?}") }).collect();
            out.push_str(&format!("{name:?}: {}\n", if titles.is_empty() { UNTITLED.into() } else { titles.join(", ") }));
        }
        if out.is_empty() { "No other app has a window open.".into() } else { out }
    }

    fn read(&mut self) -> Result<String, Failed> {
        let (reading, text) = self.see()?;
        self.keep(reading);
        Ok(text)
    }

    fn see(&mut self) -> Result<(Reading, String), Failed> {
        let Seen { sight, window, nodes, partial, blind } = look(&self.ignored, to_hands).map_err(|why| match why {
            Unseen::NoPermission => Failed::new("no_permission", NOT_ALLOWED),
            Unseen::NoWindow => Failed::new("no_window", "No window is in front."),
            Unseen::Closed(app) => off_limits(app),
        })?;
        self.last += 1;
        let names = names(&nodes);
        let text = listing(self.last, &nodes, &names);
        let limits = if blind || partial { "\nA part of this window could not be read. Do not guess what is there." } else { "" };
        let typed = nodes.iter().find(|node| node.marks.contains(&"focused") && takes_text(&node.role)).and_then(|node| Some((node.n, sight.element(node.n)?.text("AXValue")?)));
        let whole = typed.filter(|(_, v)| (LISTED_CHARS + 1..=MAX_SHOWN).contains(&v.chars().count())).map(|(n, v)| format!("\nThe whole text in {}-{n}: {v:?}", self.last)).unwrap_or_default();
        let out = format!("App {:?}, window {:?}. Each line: element id, kind, name, value.\n{text}{whole}{limits}", window.app, window.title);
        Ok((Reading { id: self.last, app: window.app, sight, nodes, names, whole: !(blind || partial) }, out))
    }

    fn keep(&mut self, reading: Reading) {
        self.readings.push_back(reading);
        while self.readings.len() > KEEP {
            self.readings.pop_front();
        }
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

    fn close(&self, app: &str, window: Option<&str>) -> Done {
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

    fn switch_to(&self, app: &str, window: Option<&str>) -> Done {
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
        let there = || front(&self.ignored).is_some_and(|f| f.pid == pid && chosen.as_ref().and_then(Element::rect).map_or(true, |r| r.close_to(&f.rect(), SAME_FIELD)));
        if comes_forward(pid, chosen.as_ref(), there) {
            return Ok(Did::Acted("It is in front now.", pid));
        }
        if front(&self.ignored).is_some_and(|f| f.pid == pid) {
            return Ok(Did::Acted("The app is in front, but with another of its windows. If this one will do, go on here.", pid));
        }
        failed("not_in_front", ELSEWHERE)
    }

    fn open(&self, app: &str) -> Done {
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

    fn held(&self, target: &Target) -> Result<Held<'_>, Failed> {
        let (id, n) = element_id(&target.element).ok_or_else(|| Failed::new("bad_element_id", "This is not an element id. Use an id from the last answer that shows the window, or call read_window."))?;
        let reading = self.readings.iter().find(|r| r.id == id).ok_or_else(changed)?;
        let (node, name) = reading.nodes.get(n).zip(reading.names.get(n)).ok_or_else(changed)?;
        let element = reading.sight.element(n).ok_or_else(changed)?;
        if !same_name(&target.app, &reading.app) || !same_name(&target.name, &name.text) {
            return failed("name_mismatch", format!("Nothing was done. The element {} is {:?} in the app {:?}. If it is the one you mean, give exactly these names; otherwise take another id.", target.element.trim(), name.text, reading.app));
        }
        allowed(reading.sight.front.pid)?;
        if node.marks.contains(&"disabled") && !self.is_on_now {
            return failed("turned_off", TURNED_OFF);
        }
        self.check_same(reading, name)?;
        let there = || reading.sight.is_in_front(&self.ignored);
        if !there() && front(&self.ignored).is_some_and(|f| f.pid == reading.sight.front.pid) {
            return Err(changed());
        }
        if !there() && !comes_forward(reading.sight.front.pid, Some(reading.sight.window()), there) {
            return failed("not_in_front", ELSEWHERE);
        }
        Ok(Held { element, node, sight: &reading.sight, n })
    }

    fn check_same(&self, reading: &Reading, name: &Name) -> Result<(), Failed> {
        let Some(from) = name.from else { return Ok(()) };
        let (Some(node), Some(element)) = (reading.nodes.get(from), reading.sight.element(from)) else { return Err(changed()) };
        let before = if node.label.is_empty() { &node.value } else { &node.label };
        let now = text_now(element);
        let same = if node.role == "paragraph" { element.text("AXValue").is_some_and(|t| t.contains(before.trim_end_matches('…'))) } else { now == *before };
        if same { Ok(()) } else { Err(changed()) }
    }

    fn rect(&self, held: &Held) -> Result<Rect, Failed> {
        match held.sight.place(&[vec![held.n]], &self.ignored) {
            Place::At(rects) => rects.first().copied().ok_or_else(|| Failed::new("out_of_sight", "Nothing was done. This element is scrolled out of sight: scroll to it first.")),
            Place::Covered | Place::Gone => Err(changed()),
        }
    }

    fn touches(&self, held: &Held) {
        let role = held.element.kind().role;
        let in_page = held.element.parents().any(|e| e.kind().role == "AXWebArea");
        self.on.replace(Some(if in_page { format!("{role} in page") } else { role }));
        tell_place(self.rect(held).ok().as_ref());
    }

    fn hold(&self, held: &Held, line: &Lineage) -> Hold {
        let element = held.element;
        let leaves = |e: &Element| ["AXCancelButton", "AXCloseButton"].iter().filter_map(|b| e.get(b).and_then(as_element)).any(|b| b.is(element));
        let above = &line.above;
        let panel = line.each().find(|(_, k)| ["AXSheet", "AXWindow"].contains(&k.role.as_str())).and_then(|(e, _)| e.text("AXIdentifier"));
        if panel.is_some_and(|id| FILE_PANELS.contains(&id.as_str())) || line.parents.iter().any(leaves) {
            return Hold::Free;
        }
        let around = Around {
            written: self.written.borrow_mut().wait_at(&Spot { window: line.window().unwrap_or(held.sight.window()), page: line.page(), in_toolbar: above.iter().any(|k| k.role == "AXToolbar") }),
            at_cursor: is_in_page(above) && !element.has("AXExpanded") && text_at_cursor_in_page(held.sight.front.pid),
            asked: line.each().any(|(e, k)| k.subrole == "AXDialog" && e.may_be_on("AXModal")),
            pressable: line.each().take_while(|(_, k)| !["AXWebArea", "AXWindow"].contains(&k.role.as_str())).any(|(e, _)| e.may("AXPress")),
        };
        hold(&line.own, above, &around)
    }

    fn press(&self, target: &Target, how: Press) -> Done {
        let held = self.held(target)?;
        self.touches(&held);
        let line = held.element.lineage();
        let hold = match &line {
            _ if how == Press::Allowed => Hold::Free,
            Some(line) => self.hold(&held, line),
            None => return failed("unknown_place", "Nothing was pressed. The app did not tell in time what this element belongs to. Call read_window and try once more; if it stays so, use press_final."),
        };
        if hold == Hold::Asks {
            return failed("may_send", "Nothing was pressed. Text is waiting in a field, so this press may send it: use press_final.");
        }
        let rect = self.rect(&held)?;
        if how == Press::Checked || hold == Hold::Looks || (how == Press::Asked && line.as_ref().is_some_and(|line| looks_final(held.element, line))) {
            let look = line.as_ref().and_then(|line| look_at(held.element, line, &target.app, false, &self.ignored)).map(|seen| seen.look);
            let same = how == Press::Checked && self.looked.take().is_some_and(|(element, seen)| element.is(held.element) && look.as_ref() == Some(&seen));
            if !same {
                self.looked.replace(look.clone().filter(|_| how == Press::Asked).map(|look| (held.element.clone(), look)));
                self.look.replace(look.filter(|_| how == Press::Asked));
                return failed("second_look", "Nothing was pressed. This press may do something that cannot be taken back: use press_final.");
            }
        }
        self.in_time()?;
        let pressed = if held.node.role == "paragraph" || !held.element.can("AXPress") { Performed::Unsupported } else { held.element.perform("AXPress") };
        if pressed == Performed::Unsupported {
            click(&held, &rect)?;
        }
        if how == Press::Allowed {
            self.written.borrow_mut().allowed_in(line.as_ref().and_then(Lineage::window).unwrap_or(held.sight.window()));
        }
        if pressed == Performed::Unsure {
            return Ok(Did::Unsure("It may have been pressed: the app did not answer in time. Do not press it again unless the window shows that nothing has changed.", held.sight.front.pid));
        }
        Ok(Did::Acted("Pressed. Look at what changed before you say that it worked.", held.sight.front.pid))
    }

    fn type_text(&self, target: &Target, text: &str, replace: bool, take: bool) -> Done {
        let held = self.held(target)?;
        if held.node.role == PASSWORD {
            return failed("password_field", "Nothing was typed. This is a password field: ask the user to type it.");
        }
        let pid = held.sight.front.pid;
        self.touches(&held);
        self.focus(&held)?;
        let line = held.element.lineage();
        let is_own = line.as_ref().is_some_and(|l| is_own_field(&l.above));
        let one_line;
        let text = if held.node.role == MANY_LINES && is_own {
            text
        } else {
            one_line = text.replace("\r\n", " ").replace(['\n', '\r'], " ");
            &one_line
        };
        self.in_time()?;
        let is_there = take && !replace && held.element.text("AXValue").is_some_and(|v| is_typed_already(&v, text));
        if !is_there {
            if replace {
                input::select_all(pid);
            }
            input::type_text(pid, text);
        }
        let first = text.lines().next().unwrap_or_default().trim();
        let value = held.element.text("AXValue");
        if !line.as_ref().is_some_and(|l| only_looks_up(&l.own, &l.above)) {
            let window = line.as_ref().and_then(Lineage::window);
            let is_document = held.node.role == MANY_LINES && is_own && window.and_then(|w| w.text("AXDocument")).is_some_and(|d| d.starts_with("file:"));
            self.written.borrow_mut().wrote(held.element.clone(), window.cloned(), line.as_ref().and_then(Lineage::page).cloned(), is_document);
        }
        let there = value.is_some_and(|v| v.contains(first));
        if take {
            if !there || held.node.role == MANY_LINES || !self.has_focus(&held) {
                return Ok(Did::Unsure("Typed, but the field was not asked to take it: it is a field of several lines, lost the cursor, or does not show the text. Check what is in it.", pid));
            }
            input::tab(pid);
            self.written.borrow_mut().taken(held.element);
            return Ok(Did::Unsure(if is_there { TAKEN_AS_IS } else { TAKEN }, pid));
        }
        if !there {
            return Ok(Did::Unsure("Typed, but it cannot be confirmed that the text is in the field: check it.", pid));
        }
        Ok(Did::Acted("Typed. The text is in the field; nothing was sent. If the user asked to send it, call press_enter_final or press_final now: Engine asks them if that is needed. Never ask with words instead.", pid))
    }

    fn press_enter(&self, target: &Target, shown: Option<&str>) -> Done {
        let held = self.held(target)?;
        if held.node.role == PASSWORD {
            return failed("password_field", "Nothing was pressed. This is a password field: the user has to do this step.");
        }
        self.touches(&held);
        let line = held.element.lineage();
        if shown.is_none() && !line.as_ref().is_some_and(|l| only_looks_up(&l.own, &l.above)) {
            return failed("may_send", "Nothing was pressed. Enter in this field may send something: use press_enter_final. If the field only has to take what is typed, such as a recipient, call type_text again with the same text and take: it is not typed twice.");
        }
        self.focus(&held)?;
        let typed = held.element.text("AXValue").ok_or_else(|| Failed::new("unreadable", "Nothing was pressed. The field does not tell what is in it: the user has to press Enter."))?;
        match shown {
            Some(text) if !same_text(text, &typed) => {
                return if typed.chars().count() > MAX_SHOWN { failed("too_long", "Nothing was pressed. The text is too long to show on a card: the user has to press Enter.") } else { failed("text_changed", format!("Nothing was pressed. The field holds another text than the one given here. It holds: {typed:?}")) };
            }
            None if !only_goes_to_the_web(&typed) => return failed("not_the_web", "Nothing was pressed. The field is empty, or holds something else than a web address or words to search for."),
            _ => {}
        }
        if !held.sight.is_in_front(&self.ignored) || !self.has_focus(&held) {
            return failed("no_cursor", "Nothing was pressed. The field lost the cursor.");
        }
        self.in_time()?;
        let pid = held.sight.front.pid;
        input::enter(pid);
        if shown.is_some() {
            self.written.borrow_mut().allowed_in(line.as_ref().and_then(Lineage::window).unwrap_or(held.sight.window()));
        }
        Ok(Did::Acted("Enter is pressed. Look at what changed before you say that it worked.", pid))
    }

    fn focus(&self, held: &Held) -> Result<(), Failed> {
        let is_field = takes_text(&held.element.kind().role) || held.element.get("AXHighestEditableAncestor").and_then(as_element).is_some_and(|e| e.is(held.element));
        if !is_field {
            return failed("not_a_field", "Nothing was done. This is not a field that takes text: take the id of a text field.");
        }
        if self.has_focus(held) {
            return Ok(());
        }
        held.element.turn_on("AXFocused");
        if wait_until(FOCUS_WAIT, || self.has_focus(held)) {
            return Ok(());
        }
        click(held, &self.rect(held)?)?;
        if wait_until(FOCUS_WAIT, || self.has_focus(held)) { Ok(()) } else { failed("no_cursor", "Nothing was done. The field did not take the cursor.") }
    }

    fn has_focus(&self, held: &Held) -> bool {
        let Some(focused) = Element::app(held.sight.front.pid).get("AXFocusedUIElement").and_then(as_element) else { return false };
        if focused.text("AXSubrole").as_deref() == Some(PASSWORD) {
            return false;
        }
        let same = |a: Rect, b: Rect| a.close_to(&b, SAME_FIELD) || a.meet(&b).is_some_and(|m| m.close_to(&a, SAME_FIELD));
        focused.rect().zip(held.element.rect()).is_some_and(|(a, b)| same(a, b))
    }

    fn scroll(&self, target: &Target, direction: Direction, pages: u32) -> Done {
        let held = self.held(target)?;
        let rect = self.rect(&held)?;
        let view = held.sight.window().rect().map_or(rect.h, |w| w.h) * PAGE_SHARE;
        let pixels = if direction == Direction::Down { -view } else { view };
        reachable(&held, &rect)?;
        self.in_time()?;
        input::wheel(&rect, pixels as i32, pages);
        Ok(Did::Acted("Scrolled.", held.sight.front.pid))
    }
}
