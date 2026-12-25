use std::cell::RefCell;
use std::collections::VecDeque;
use std::process::Command;
use std::thread::sleep;
use std::time::{Duration, Instant};

use mac_windows::accessibility::{as_element, as_elements, is_allowed, Element, Performed};
use mac_windows::closed::{to_hands, Closed};
use mac_windows::geometry::{shortened, Rect};
use mac_windows::reading::{front, look, owners, text_now, Place, Seen, Sight};
use mac_windows::window::{Holds, Kind, Node, Unseen};
use objc2::rc::Retained;
use objc2_app_kit::{NSApplicationActivationOptions, NSRunningApplication, NSWorkspace};
use objc2_foundation::{NSBundle, NSString};

use crate::calls::{Answered, Call, Direction, Failed, Look, Target};
use crate::drafts::{Drafts, Field, Place as Spot};
use crate::input;
use crate::listing::{around, best_match, change, element_id, is_in_page, is_own_field, listing, may_send, names, needs_second_look, only_goes_to_the_web, only_looks_up, same_name, same_text, titled, Around, Change, Match, Name, MANY_LINES};

const KEEP: usize = 4;
const COME_FORWARD: Duration = Duration::from_millis(1500);
const OPEN_FOR: Duration = Duration::from_secs(5);
const SETTLE: Duration = Duration::from_millis(250);
const CHANGE_FOR: Duration = Duration::from_millis(1000);
const STEP: Duration = Duration::from_millis(50);
const FOCUS_WAIT: Duration = Duration::from_millis(600);
const PAGE_SHARE: f64 = 0.8;
const SAME_FIELD: f64 = 12.0;
const PASSWORD: &str = "AXSecureTextField";
const NOT_ALLOWED: &str = "macOS does not let Engine use other apps yet. Nothing was done. Tell the user: open System Settings, Privacy & Security, Accessibility, turn Engine on there (it may be listed as \"overlay\"), then try again.";
const HIDDEN: &str = "Nothing was done. Another window lies over this element: ask the user to move it, then call read_window again.";
const CHANGED: &str = "Nothing was done. The window has changed since you read it.";
const EDITABLE: [&str; 3] = ["AXTextField", "AXTextArea", "AXComboBox"];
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

fn app_of(pid: i32) -> Option<(Retained<NSRunningApplication>, String, String)> {
    let app = NSRunningApplication::runningApplicationWithProcessIdentifier(pid)?;
    let name = app.localizedName().map(|n| n.to_string()).unwrap_or_default();
    let bundle = app.bundleIdentifier().map(|b| b.to_string()).unwrap_or_default();
    Some((app, name, bundle))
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

fn wait_until(limit: Duration, mut done: impl FnMut() -> bool) -> bool {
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

fn comes_forward(pid: i32, window: Option<&Element>, there: impl Fn() -> bool) -> bool {
    bring_forward(pid, window);
    if wait_until(COME_FORWARD, &there) {
        return true;
    }
    let Some((_, _, bundle)) = app_of(pid).filter(|(_, _, bundle)| !bundle.is_empty()) else { return false };
    let opened = Command::new("/usr/bin/open").args(["-b", &bundle]).output().is_ok_and(|o| o.status.success());
    if let Some(window) = window {
        window.perform("AXRaise");
    }
    opened && wait_until(COME_FORWARD, &there)
}

fn title(window: &Element) -> String {
    shortened(&window.text("AXTitle").unwrap_or_default(), 200)
}

fn reachable(held: &Held, rect: &Rect) -> Result<(), Failed> {
    let on_top = Element::whole_screen().at(rect.x + rect.w / 2.0, rect.y + rect.h / 2.0);
    if on_top.is_some_and(|e| e.belongs_to(held.sight.front.pid)) { Ok(()) } else { failed("covered", HIDDEN) }
}

fn click(held: &Held, rect: &Rect) -> Result<(), Failed> {
    reachable(held, rect)?;
    input::click(rect);
    Ok(())
}

fn page_of(element: &Element) -> Option<Element> {
    element.parents().filter(|e| e.text("AXRole").as_deref() == Some("AXWebArea")).last()
}

fn looks_final(element: &Element) -> bool {
    let parents: Vec<Element> = element.parents().collect();
    let above: Vec<Kind> = parents.iter().map(Element::kind).collect();
    let in_page = || std::iter::once(element).chain(parents.iter().zip(&above).take_while(|(_, k)| k.role != "AXWebArea").map(|(e, _)| e));
    let link = in_page().find(|e| e.kind().role == "AXLink").and_then(Element::address);
    needs_second_look(&element.kind(), &above, link.as_deref(), in_page().any(|e| e.can("AXPress")))
}

fn text_at_cursor_in_page(pid: i32) -> bool {
    let app = Element::app(pid);
    let Some(field) = app.get("AXFocusedUIElement").and_then(as_element) else { return app.holds("AXFocusedUIElement") == Holds::Silent };
    let (kind, above) = (field.kind(), field.above());
    EDITABLE.contains(&kind.role.as_str()) && is_in_page(&above) && !only_looks_up(&kind, &above) && matches!(field.holds("AXValue"), Holds::Text | Holds::Silent)
}

impl Hands {
    pub fn new() -> Self {
        let ignored = std::iter::successors(Some(std::process::id() as i32), |pid| parent_of(*pid)).collect();
        Hands { ignored, readings: VecDeque::new(), last: 0, written: RefCell::new(Drafts::new()), on: RefCell::default(), look: RefCell::default() }
    }

    pub fn act(&mut self, call: Call) -> Answered {
        self.on.take();
        self.look.take();
        let result = self.done(call);
        Answered { result, on: self.on.take(), look: self.look.take() }
    }

    fn done(&mut self, call: Call) -> Result<String, Failed> {
        if !is_allowed(true) {
            return failed("no_permission", NOT_ALLOWED);
        }
        let held_in = match &call {
            Call::Press(Target { element, .. }) | Call::PressChecked(Target { element, .. }) | Call::PressFinal(Target { element, .. }) | Call::PressEnter(Target { element, .. }) | Call::PressEnterFinal { element, .. } | Call::TypeText { element, .. } | Call::Scroll { element, .. } => {
                element_id(element).and_then(|(id, _)| self.readings.iter().find(|r| r.id == id)).map(|r| r.sight.front.pid)
            }
            _ => None,
        };
        let done = match call {
            Call::ListWindows(_) => Ok(Did::Said(self.list())),
            Call::ReadWindow(_) => return self.read(),
            Call::SwitchTo { app, window } => self.switch_to(&app, window.as_deref()),
            Call::CloseWindow { app, window } => self.close(&app, window.as_deref()),
            Call::OpenApp { app } => self.open(&app),
            Call::Press(target) => self.press(&target, Press::Asked),
            Call::PressChecked(target) => self.press(&target, Press::Checked),
            Call::PressFinal(target) => self.press(&target, Press::Allowed),
            Call::PressEnter(target) => self.press_enter(&target, None),
            Call::PressEnterFinal { app, name, element, text } => self.press_enter(&Target { app, name, element }, Some(&text)),
            Call::TypeText { app, name, element, text, replace } => self.type_text(&Target { app, name, element }, &text, replace),
            Call::Scroll { app, name, element, direction, pages } => self.scroll(&Target { app, name, element }, direction, pages.unwrap_or(1)),
        };
        match done {
            Ok(Did::Said(text)) => Ok(text),
            Ok(Did::Acted(what, pid)) => Ok(format!("{what} {}", self.after(pid))),
            Err(Failed { code: "window_changed", why }) => {
                let same_app = held_in.is_some() && front(&self.ignored).map(|f| f.pid) == held_in;
                let now = if same_app { self.read().map_or_else(|e| e.why, |text| format!("This is how it looks now.\n{text}")) } else { "Call read_window to see what is in front now.".into() };
                failed("window_changed", format!("{why} {now}"))
            }
            Err(why) => Err(why),
        }
    }

    fn after(&mut self, pid: i32) -> String {
        let before = self.readings.back().filter(|r| r.sight.front.pid == pid).map(|r| r.nodes.clone());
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
        let typed = nodes.iter().find(|node| node.marks.contains(&"focused") && EDITABLE.contains(&node.role.as_str())).and_then(|node| Some((node.n, sight.element(node.n)?.text("AXValue")?)));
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
            [first, ..] => Ok((pid, windows.get(first).cloned())),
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
        if button.perform("AXPress") == Performed::Unsupported {
            return failed("press_refused", "Nothing was closed. The window did not take the press.");
        }
        let gone = wait_until(COME_FORWARD, || window.rect().is_none());
        Ok(if gone { Did::Said("The window is closed.".into()) } else { Did::Acted("The window is still open. The app may be asking whether to save.", pid) })
    }

    fn switch_to(&self, app: &str, window: Option<&str>) -> Done {
        let (pid, chosen) = match self.find(app, window, false, true) {
            Err(Failed { code: "app_not_open", .. }) if window.is_none() && installed_as(app).is_some() => return self.open(app),
            Err(Failed { code: "app_not_open", .. }) => match self.find(app, window, true, true) {
                Err(Failed { code: "app_not_open", .. }) if window.is_none() => return self.open(app),
                found => found?,
            },
            found => found?,
        };
        allowed(pid)?;
        let there = comes_forward(pid, chosen.as_ref(), || front(&self.ignored).is_some_and(|f| f.pid == pid && chosen.as_ref().and_then(Element::rect).map_or(true, |r| r.close_to(&f.rect(), SAME_FIELD))));
        if there { Ok(Did::Acted("It is in front now.", pid)) } else { failed("not_in_front", "The window did not come to the front.") }
    }

    fn open(&self, app: &str) -> Done {
        let path = installed(app)?;
        let bundle = NSBundle::bundleWithPath(&NSString::from_str(&path)).and_then(|b| b.bundleIdentifier()).map(|b| b.to_string()).unwrap_or_default();
        if let Some(why) = to_hands(&bundle) {
            return Err(off_limits(why));
        }
        if !Command::new("/usr/bin/open").args(["-a", &path]).output().is_ok_and(|o| o.status.success()) {
            return failed("not_opened", "The app did not open.");
        }
        let mut pid = None;
        wait_until(OPEN_FOR, || {
            pid = front(&self.ignored).map(|f| f.pid).filter(|pid| app_of(*pid).is_some_and(|(_, _, b)| b == bundle));
            pid.is_some()
        });
        Ok(pid.map_or_else(|| Did::Said("The app is starting, but it shows no window yet. Call read_window to see it.".into()), |pid| Did::Acted("The app is open and in front.", pid)))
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
        if node.marks.contains(&"disabled") {
            return failed("turned_off", "Nothing was done. This element is turned off in the app right now.");
        }
        self.check_same(reading, name)?;
        let there = || reading.sight.is_in_front(&self.ignored);
        if !there() && !comes_forward(reading.sight.front.pid, Some(reading.sight.window()), there) {
            return failed("not_in_front", "Nothing was done. The window did not come to the front.");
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
        self.on.replace(Some(if is_in_page(&held.element.above()) { format!("{role} in page") } else { role }));
    }

    fn sends(&self, held: &Held) -> bool {
        let element = held.element;
        let parents: Vec<Element> = element.parents().collect();
        let leaves = |e: &Element| ["AXCancelButton", "AXCloseButton"].iter().filter_map(|b| e.get(b).and_then(as_element)).any(|b| b.is(element));
        let above: Vec<Kind> = parents.iter().map(Element::kind).collect();
        let panel = parents.iter().zip(&above).find(|(_, k)| ["AXSheet", "AXWindow"].contains(&k.role.as_str())).and_then(|(e, _)| e.text("AXIdentifier"));
        if panel.is_some_and(|id| FILE_PANELS.contains(&id.as_str())) || parents.iter().any(leaves) {
            return false;
        }
        let around = Around {
            written: self.written.borrow_mut().wait_at(&Spot { window: held.sight.window(), page: page_of(element).as_ref(), in_toolbar: above.iter().any(|k| k.role == "AXToolbar") }),
            at_cursor: is_in_page(&above) && !element.has("AXExpanded") && text_at_cursor_in_page(held.sight.front.pid),
            asked: parents.iter().zip(&above).any(|(e, k)| k.subrole == "AXDialog" && e.is_on("AXModal")),
            pressable: parents.iter().zip(&above).take_while(|(_, k)| !["AXWebArea", "AXWindow"].contains(&k.role.as_str())).any(|(e, _)| e.can("AXPress")),
        };
        may_send(&element.kind(), &above, &around)
    }

    fn look_at(&self, held: &Held, target: &Target) -> Look {
        let nodes = self.readings.iter().find(|r| std::ptr::eq(&r.sight, held.sight)).map(|r| around(&r.nodes, held.n)).unwrap_or_default();
        let page = page_of(held.element).and_then(|p| p.address()).unwrap_or_default();
        Look { app: target.app.clone(), window: title(held.sight.window()), page: shortened(page.split(['?', '#']).next().unwrap_or_default(), 200), role: held.element.kind().role, name: target.name.clone(), around: nodes }
    }

    fn press(&self, target: &Target, how: Press) -> Done {
        let held = self.held(target)?;
        self.touches(&held);
        if how != Press::Allowed && self.sends(&held) {
            return failed("may_send", "Nothing was pressed. Text is waiting in a field, or the app is asking something, so this press may send or confirm it: use press_final, it asks the user.");
        }
        let rect = self.rect(&held)?;
        if how == Press::Asked && looks_final(held.element) {
            self.look.replace(Some(self.look_at(&held, target)));
            return failed("second_look", "Nothing was pressed. This press may do something that cannot be taken back: use press_final, it asks the user.");
        }
        if how == Press::Allowed {
            self.written.borrow_mut().allowed_in(held.sight.window());
        }
        let pressed = if held.node.role == "paragraph" || !held.element.can("AXPress") { Performed::Unsupported } else { held.element.perform("AXPress") };
        if pressed == Performed::Unsure {
            return Ok(Did::Acted("It may have been pressed: the app did not answer in time. Do not press it again unless the window shows that nothing has changed.", held.sight.front.pid));
        }
        if pressed == Performed::Unsupported {
            click(&held, &rect)?;
        }
        Ok(Did::Acted("Pressed. Look at what changed before you say that it worked.", held.sight.front.pid))
    }

    fn type_text(&self, target: &Target, text: &str, replace: bool) -> Done {
        let held = self.held(target)?;
        if held.node.role == PASSWORD {
            return failed("password_field", "Nothing was typed. This is a password field: ask the user to type it.");
        }
        let pid = held.sight.front.pid;
        self.touches(&held);
        if !EDITABLE.contains(&held.element.kind().role.as_str()) && held.element.get("AXHighestEditableAncestor").is_none() {
            return failed("not_a_field", "Nothing was typed. This is not a field that takes text: take the id of a text field.");
        }
        self.focus(&held)?;
        if replace {
            input::select_all(pid);
        }
        let one_line;
        let above = held.element.above();
        let text = if held.node.role == MANY_LINES && is_own_field(&above) {
            text
        } else {
            one_line = text.replace("\r\n", " ").replace(['\n', '\r'], " ");
            &one_line
        };
        input::type_text(pid, text);
        let first = text.lines().next().unwrap_or_default().trim();
        let value = held.element.text("AXValue");
        if !only_looks_up(&held.element.kind(), &above) {
            let window = held.sight.window();
            let is_document = held.node.role == MANY_LINES && is_own_field(&above) && window.text("AXDocument").is_some_and(|d| d.starts_with("file:"));
            self.written.borrow_mut().wrote(held.element.clone(), window.clone(), page_of(held.element), is_document);
        }
        let there = value.is_some_and(|v| v.contains(first));
        Ok(Did::Acted(if there { "Typed. The text is in the field; nothing was sent." } else { "Typed, but it cannot be confirmed that the text is in the field: check it." }, pid))
    }

    fn press_enter(&self, target: &Target, shown: Option<&str>) -> Done {
        let held = self.held(target)?;
        if held.node.role == PASSWORD {
            return failed("password_field", "Nothing was pressed. This is a password field: the user has to do this step.");
        }
        self.touches(&held);
        if shown.is_none() && !only_looks_up(&held.element.kind(), &held.element.above()) {
            return failed("may_send", "Nothing was pressed. Enter in this field may send something: use press_enter_final, it asks the user.");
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
        let pid = held.sight.front.pid;
        input::enter(pid);
        if shown.is_some() {
            self.written.borrow_mut().allowed_in(held.sight.window());
        }
        Ok(Did::Acted("Enter is pressed. Look at what changed before you say that it worked.", pid))
    }

    fn focus(&self, held: &Held) -> Result<(), Failed> {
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
        input::wheel(&rect, pixels as i32, pages);
        Ok(Did::Acted("Scrolled.", held.sight.front.pid))
    }
}
