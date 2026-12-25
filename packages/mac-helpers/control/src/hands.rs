use std::collections::VecDeque;
use std::process::Command;
use std::thread::sleep;
use std::time::{Duration, Instant};

use mac_windows::accessibility::{as_element, as_elements, is_allowed, Element, Performed};
use mac_windows::closed::{to_hands, Closed};
use mac_windows::geometry::{shortened, Rect};
use mac_windows::reading::{front, look, owners, text_now, Place, Sight};
use mac_windows::window::{Node, Unseen};
use objc2::rc::Retained;
use objc2_app_kit::{NSApplicationActivationOptions, NSRunningApplication, NSWorkspace};
use objc2_foundation::{NSBundle, NSString};

use crate::calls::{Call, Direction, Target};
use crate::input;
use crate::listing::{element_id, listing, names, Name};

const KEEP: usize = 4;
const COME_FORWARD: Duration = Duration::from_millis(1500);
const STEP: Duration = Duration::from_millis(50);
const FOCUS_WAIT: Duration = Duration::from_millis(200);
const PAGE_SHARE: f64 = 0.8;
const SAME_FIELD: f64 = 12.0;
const MANY_LINES: &str = "AXTextArea";
const PASSWORD: &str = "AXSecureTextField";
const NOT_ALLOWED: &str = "macOS does not let Engine use other apps yet. Nothing was done. Tell the user: open System Settings, Privacy & Security, Accessibility, turn Engine on there (it may be listed as \"overlay\"), then try again.";
const HIDDEN: &str = "Nothing was done. Another window lies over this element: ask the user to move it, then call read_window again.";
const READ_AGAIN: &str = "Nothing was done. The window has changed since you read it: call read_window again.";

type Done = Result<String, String>;

struct Reading {
    id: u64,
    app: String,
    sight: Sight,
    nodes: Vec<Node>,
    names: Vec<Name>,
}

pub struct Hands {
    ignored: Vec<i32>,
    readings: VecDeque<Reading>,
    last: u64,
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

fn closed(pid: i32) -> Option<&'static str> {
    app_of(pid).and_then(|(_, _, bundle)| to_hands(&bundle)).map(Closed::why)
}

fn wait_until(mut done: impl FnMut() -> bool) -> bool {
    let until = Instant::now() + COME_FORWARD;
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

fn title(window: &Element) -> String {
    shortened(&window.text("AXTitle").unwrap_or_default(), 200)
}

fn reachable(held: &Held, rect: &Rect) -> Result<(), String> {
    let on_top = Element::whole_screen().at(rect.x + rect.w / 2.0, rect.y + rect.h / 2.0);
    if on_top.is_some_and(|e| e.belongs_to(held.sight.front.pid)) { Ok(()) } else { Err(HIDDEN.into()) }
}

fn click(held: &Held, rect: &Rect) -> Result<(), String> {
    reachable(held, rect)?;
    input::click(rect);
    Ok(())
}

impl Hands {
    pub fn new() -> Self {
        let ignored = std::iter::successors(Some(std::process::id() as i32), |pid| parent_of(*pid)).collect();
        Hands { ignored, readings: VecDeque::new(), last: 0 }
    }

    pub fn act(&mut self, call: Call) -> Done {
        if !is_allowed(true) {
            return Err(NOT_ALLOWED.into());
        }
        match call {
            Call::ListWindows(_) => Ok(self.list()),
            Call::ReadWindow(_) => self.read(),
            Call::SwitchTo { app, window } => self.switch_to(&app, window.as_deref()),
            Call::CloseWindow { app, window } => self.close(&app, window.as_deref()),
            Call::OpenApp { app } => self.open(&app),
            Call::Press(target) | Call::PressFinal(target) => self.press(&target),
            Call::TypeText { app, name, element, text, replace } => self.type_text(&Target { app, name, element }, &text, replace),
            Call::Scroll { app, name, element, direction, pages } => self.scroll(&Target { app, name, element }, direction, pages.unwrap_or(1)),
        }
    }

    fn list(&self) -> String {
        let mut out = String::new();
        for pid in owners(&self.ignored) {
            let Some((_, name, _)) = app_of(pid) else { continue };
            let windows = Element::app(pid).get("AXWindows").map(|v| as_elements(&v)).unwrap_or_default();
            let titles: Vec<String> = windows.iter().map(title).filter(|t| !t.is_empty()).map(|t| format!("{t:?}")).collect();
            out.push_str(&format!("{name:?}: {}\n", if titles.is_empty() { "a window without a title".into() } else { titles.join(", ") }));
        }
        if out.is_empty() { "No other app has a window open.".into() } else { out }
    }

    fn read(&mut self) -> Done {
        let seen = look(&self.ignored, to_hands).map_err(|why| match why {
            Unseen::NoPermission => NOT_ALLOWED.to_string(),
            Unseen::NoWindow => "No window is in front.".to_string(),
            Unseen::Closed(app) => app.why().to_string(),
        })?;
        self.last += 1;
        let names = names(&seen.nodes);
        let text = listing(self.last, &seen.nodes, &names);
        let limits = if seen.blind || seen.partial { "\nA part of this window could not be read. Do not guess what is there." } else { "" };
        let out = format!("App {:?}, window {:?}. Each line: element id, kind, name, value.\n{text}{limits}", seen.window.app, seen.window.title);
        self.readings.push_back(Reading { id: self.last, app: seen.window.app, sight: seen.sight, nodes: seen.nodes, names });
        while self.readings.len() > KEEP {
            self.readings.pop_front();
        }
        Ok(out)
    }

    fn find(&self, app: &str, window: Option<&str>) -> Result<(i32, Option<Element>), String> {
        let wanted = app.trim().to_lowercase();
        let found = owners(&self.ignored).into_iter().find(|pid| app_of(*pid).is_some_and(|(_, name, _)| name.to_lowercase() == wanted));
        let pid = found.ok_or("No open app has this name. Use a name from list_windows, or open_app.")?;
        let Some(part) = window.map(str::to_lowercase) else { return Ok((pid, None)) };
        let windows = Element::app(pid).get("AXWindows").map(|v| as_elements(&v)).unwrap_or_default();
        let chosen = windows.into_iter().find(|w| title(w).to_lowercase().contains(&part)).ok_or("This app has no window with this title. Use a title from list_windows.")?;
        Ok((pid, Some(chosen)))
    }

    fn close(&self, app: &str, window: Option<&str>) -> Done {
        let (pid, chosen) = self.find(app, window)?;
        if let Some(why) = closed(pid) {
            return Err(why.into());
        }
        let last_used = || ["AXFocusedWindow", "AXMainWindow"].iter().find_map(|name| Element::app(pid).get(name).and_then(as_element));
        let window = chosen.or_else(last_used).ok_or("This app has no window to close.")?;
        let button = window.get("AXCloseButton").and_then(as_element).ok_or("Nothing was closed. This window has no close button.")?;
        if button.perform("AXPress") == Performed::Unsupported {
            return Err("Nothing was closed. The window did not take the press.".into());
        }
        let gone = wait_until(|| window.rect().is_none());
        Ok(if gone { "The window is closed." } else { "The window is still open. The app may be asking whether to save. Call read_window to see it." }.into())
    }

    fn switch_to(&self, app: &str, window: Option<&str>) -> Done {
        let (pid, chosen) = self.find(app, window)?;
        if let Some(why) = closed(pid) {
            return Err(why.into());
        }
        bring_forward(pid, chosen.as_ref());
        let there = wait_until(|| front(&self.ignored).is_some_and(|f| f.pid == pid && chosen.as_ref().and_then(Element::rect).map_or(true, |r| r.close_to(&f.rect(), SAME_FIELD))));
        if there { Ok("It is in front now.".into()) } else { Err("The window did not come to the front.".into()) }
    }

    fn open(&self, app: &str) -> Done {
        #[allow(deprecated, reason = "no other call finds an app by its name")]
        let path = NSWorkspace::sharedWorkspace().fullPathForApplication(&NSString::from_str(app)).ok_or("No installed app has this name.")?;
        let bundle = NSBundle::bundleWithPath(&path).and_then(|b| b.bundleIdentifier()).map(|b| b.to_string()).unwrap_or_default();
        if let Some(why) = to_hands(&bundle) {
            return Err(why.why().into());
        }
        let opened = Command::new("/usr/bin/open").args(["-a", &path.to_string()]).output().is_ok_and(|o| o.status.success());
        if opened { Ok("The app is opening. Call read_window to see it.".into()) } else { Err("The app did not open.".into()) }
    }

    fn held(&self, target: &Target) -> Result<Held<'_>, String> {
        let (id, n) = element_id(&target.element).ok_or("This is not an element id. Call read_window and use an id from it.")?;
        let reading = self.readings.iter().find(|r| r.id == id).ok_or(READ_AGAIN)?;
        let (node, name) = reading.nodes.get(n).zip(reading.names.get(n)).ok_or(READ_AGAIN)?;
        let element = reading.sight.element(n).ok_or(READ_AGAIN)?;
        if reading.app != target.app || name.text != target.name {
            return Err("Nothing was done. The app or the name does not belong to this element id. Give both exactly as read_window gave them.".into());
        }
        if let Some(why) = closed(reading.sight.front.pid) {
            return Err(why.into());
        }
        if node.marks.contains(&"disabled") {
            return Err("Nothing was done. This element is turned off in the app right now.".into());
        }
        self.check_same(reading, name)?;
        if !reading.sight.is_in_front(&self.ignored) {
            bring_forward(reading.sight.front.pid, Some(reading.sight.window()));
            if !wait_until(|| reading.sight.is_in_front(&self.ignored)) {
                return Err("Nothing was done. The window did not come to the front.".into());
            }
        }
        Ok(Held { element, node, sight: &reading.sight, n })
    }

    fn check_same(&self, reading: &Reading, name: &Name) -> Result<(), String> {
        let Some(from) = name.from else { return Ok(()) };
        let (Some(node), Some(element)) = (reading.nodes.get(from), reading.sight.element(from)) else { return Err(READ_AGAIN.into()) };
        let before = if node.label.is_empty() { &node.value } else { &node.label };
        let now = text_now(element);
        let same = if node.role == "paragraph" { element.text("AXValue").is_some_and(|t| t.contains(before.trim_end_matches('…'))) } else { now == *before };
        if same { Ok(()) } else { Err(READ_AGAIN.into()) }
    }

    fn rect(&self, held: &Held) -> Result<Rect, String> {
        match held.sight.place(&[vec![held.n]], &self.ignored) {
            Place::At(rects) => rects.first().copied().ok_or_else(|| "Nothing was done. This element is scrolled out of sight.".into()),
            Place::Covered | Place::Gone => Err(READ_AGAIN.into()),
        }
    }

    fn press(&self, target: &Target) -> Done {
        let held = self.held(target)?;
        let rect = self.rect(&held)?;
        let pressed = if held.node.role == "paragraph" || !held.element.can("AXPress") { Performed::Unsupported } else { held.element.perform("AXPress") };
        if pressed == Performed::Unsure {
            return Ok("It may have been pressed: the app did not answer in time. Do not press it again before read_window shows that nothing has changed.".into());
        }
        if pressed == Performed::Unsupported {
            click(&held, &rect)?;
        }
        Ok("Pressed. Call read_window to see what changed before you say that it worked.".into())
    }

    fn type_text(&self, target: &Target, text: &str, replace: bool) -> Done {
        let held = self.held(target)?;
        if held.node.role == PASSWORD {
            return Err("Nothing was typed. This is a password field: ask the user to type it.".into());
        }
        let pid = held.sight.front.pid;
        held.element.turn_on("AXFocused");
        sleep(FOCUS_WAIT);
        if !self.has_focus(&held) {
            click(&held, &self.rect(&held)?)?;
            sleep(FOCUS_WAIT);
            if !self.has_focus(&held) {
                return Err("Nothing was typed. The field did not take the cursor.".into());
            }
        }
        if replace {
            input::select_all(pid);
        }
        let one_line;
        let text = if held.node.role == MANY_LINES {
            text
        } else {
            one_line = text.replace("\r\n", " ").replace(['\n', '\r'], " ");
            &one_line
        };
        input::type_text(pid, text);
        let first = text.lines().next().unwrap_or_default().trim();
        let there = held.element.text("AXValue").is_some_and(|v| v.contains(first));
        Ok(if there { "Typed. The text is in the field; nothing was sent." } else { "Typed, but it cannot be confirmed that the text is in the field. Call read_window to check." }.into())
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
        Ok("Scrolled. Call read_window to see what is there now.".into())
    }
}
