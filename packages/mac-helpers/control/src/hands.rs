use std::cell::RefCell;
use std::collections::VecDeque;
use std::io::{stdout, Write};
use std::thread::sleep;
use std::time::{Duration, Instant};

use mac_windows::accessibility::{as_element, is_allowed, Element, Lineage};
use mac_windows::closed::{to_hands, Closed};
use mac_windows::geometry::Rect;
use mac_windows::reading::{Front, front, look, text_now, Place, Seen, Sight};
use mac_windows::window::{takes_text, Holds, Node, Unseen};

use crate::calls::{Answered, Call, Failed, Look, StepIs, Target};
use crate::drafts::{Drafts, Field};
use crate::forward::{app_of, comes_forward, wait_until};
use crate::input;
use crate::edits::Where;
use crate::listing::{LISTED_CHARS, MAX_SHOWN, change, element_id, listing, names, only_looks_up, same_name, Change, Name};
use crate::page::went_out;
use crate::place::Line;
use crate::rpc::{foreseen, working_at, InFront, Moved};
use crate::second_look::Shown;

mod planned;
mod pressing;
mod sending;
mod typing;
mod windows;

const TURNED_OFF: &str = "Nothing was done. This element is turned off in the app right now.";
const KEEP: usize = 4;
const SETTLE: Duration = Duration::from_millis(250);
const POLL: Duration = Duration::from_millis(60);
const CHANGE_FOR: Duration = Duration::from_millis(1000);
const SAME_FIELD: f64 = 12.0;
const NOT_ALLOWED: &str = "macOS does not let Engine use other apps yet. Nothing was done. Tell the user: open System Settings, Privacy & Security, Accessibility, turn Engine on there, then try again.";
const CHANGED: &str = "Nothing was done. The window has changed since you read it.";
const ACT_WITHIN: Duration = Duration::from_secs(20);
const TOO_LATE: &str = "Nothing was done. The app answers too slowly right now: call read_window and try again.";
const ELSEWHERE: &str = "Nothing was done. The app is open, but its window did not come to the front: it is on another desktop or hidden, and macOS did not switch to it. Say that to the user and ask them to click the app in the Dock; then go on. macOS switches by itself when \"When switching to an application, switch to a Space with open windows for the application\" is on in System Settings, Desktop & Dock.";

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
    title: String,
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
    looked: RefCell<Option<(Element, Look)>>,
    asked_at: Instant,
    left: Option<planned::Left>,
    unread: Option<String>,
}

#[derive(Default)]
struct ThisCall {
    on: Option<String>,
    app: Option<String>,
    moved: Option<Moved>,
    look: Option<Look>,
    lines: Vec<Line>,
    holds: Option<String>,
    same_page: Option<bool>,
    went_out: bool,
    stopped: Option<&'static str>,
    unread: Option<String>,
    before: Option<Vec<Node>>,
    just_read: Option<(Shown, Instant)>,
    sent_from: Option<Sent>,
    is_on_now: bool,
    replaced: String,
}

struct Sent {
    reading: u64,
    field: usize,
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
    fn value(&self) -> Option<String> {
        self.text("AXValue")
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

fn bundle_of(pid: i32) -> Option<String> {
    app_of(pid).map(|(_, _, bundle)| bundle)
}

fn in_front(f: &Front) -> InFront {
    InFront { app: name_of(f.pid).unwrap_or_default(), window: f.number() }
}

fn name_of(pid: i32) -> Option<String> {
    app_of(pid).map(|(_, name, _)| name)
}

fn allowed(pid: i32) -> Result<(), Failed> {
    app_of(pid).and_then(|(_, _, bundle)| to_hands(&bundle)).map_or(Ok(()), |why| Err(off_limits(why)))
}

fn tell_place(rect: Option<&Rect>) {
    tell(&working_at(rect));
}

fn tell(what: &serde_json::Value) {
    let mut out = stdout().lock();
    let _ = writeln!(out, "{what}").and_then(|()| out.flush());
}

impl Hands {
    pub fn new() -> Self {
        Element::whole_screen();
        let ignored = std::iter::successors(Some(std::process::id() as i32), |pid| parent_of(*pid)).collect();
        Hands { ignored, readings: VecDeque::new(), last: 0, written: RefCell::new(Drafts::new()), looked: RefCell::default(), asked_at: Instant::now(), left: None, unread: None }
    }

    pub fn act(&mut self, call: Call, asked_at: Instant) -> Answered {
        self.asked_at = asked_at;
        self.unread = None;
        let mut this = ThisCall::default();
        let result = if let Call::InPlan(step, order) = call {
            self.step(*step, order, &mut this)
        } else {
            self.left = None;
            self.done(call, &mut this)
        };
        let ThisCall { on, app, moved, look, lines, holds, same_page, went_out, stopped, unread, .. } = this;
        Answered { result, on, app, moved, look, lines, holds, same_page, went_out, stopped, unread: unread.or_else(|| self.unread.take()) }
    }

    fn done(&mut self, call: Call, this: &mut ThisCall) -> Result<String, Failed> {
        if !is_allowed(true) {
            return failed("no_permission", NOT_ALLOWED);
        }
        let held_in = match &call {
            Call::LookFinal { .. } => None,
            call => call.target().and_then(|target| self.held_in(&target.element)),
        };
        let done = self.carry_out(call, this);
        self.told(done, held_in, this)
    }

    fn held_in(&self, element: &str) -> Option<i32> {
        element_id(element).and_then(|(id, _)| self.readings.iter().find(|r| r.id == id)).map(|r| r.sight.front.pid)
    }

    fn carry_out(&mut self, call: Call, this: &mut ThisCall) -> Done {
        match call {
            Call::ListWindows(_) => Ok(Did::Said(self.list())),
            Call::ReadWindow(_) => self.read().map(Did::Said),
            Call::SwitchTo { app, window } => self.moving(this, |hands| hands.switch_to(&app, window.as_deref())),
            Call::CloseWindow { app, window } => self.close(&app, window.as_deref()),
            Call::OpenApp { app } => self.moving(this, |hands| hands.open(&app)),
            Call::Press(target) => self.press(&target, Press::Asked, this),
            Call::PressChecked(target) => self.press(&target, Press::Checked, this),
            Call::PressFinal(target) => self.press(&target, Press::Allowed, this),
            Call::PressEnter(target) => self.press_enter(&target, None, this),
            Call::PressEnterFinal { app, name, element, text } => self.press_enter(&Target { app, name, element }, Some(&text), this),
            Call::LookFinal { app, name, element, text } => self.look_final(&Target { app, name, element }, text.is_some(), this),
            Call::PressSamePlace { app, name, element, text, place } => self.press_same_place(&Target { app, name, element }, text.as_deref(), &place, this),
            Call::TypeText { app, name, element, text, replace, at_end, old_text, take } => {
                let at = old_text.as_deref().map_or(if replace { Where::All } else if at_end { Where::End } else { Where::Cursor }, Where::InPlaceOf);
                self.type_text(&Target { app, name, element }, &text, at, take, this)
            }
            Call::Scroll { app, name, element, direction, pages } => self.scroll(&Target { app, name, element }, direction, pages.unwrap_or(1), this),
            Call::InPlan(step, _) => self.carry_out(*step, this),
        }
    }

    fn moving(&self, this: &mut ThisCall, go: impl FnOnce(&Self) -> Done) -> Done {
        let before = front(&self.ignored);
        let done = go(self)?;
        let now = front(&self.ignored);
        let there = match done {
            Did::Acted(_, pid) | Did::Unsure(_, pid) => now.filter(|f| f.pid == pid),
            Did::Said(_) => now.filter(|f| before.map_or(true, |b| b.pid != f.pid)),
        };
        this.app = there.and_then(|f| bundle_of(f.pid));
        this.moved = before.filter(|b| !there.is_some_and(|f| f.is_same_window(b))).map(|b| Moved { from: in_front(&b), to: there.as_ref().map(in_front) });
        Ok(done)
    }

    fn told(&mut self, done: Done, held_in: Option<i32>, this: &mut ThisCall) -> Result<String, Failed> {
        match done {
            Ok(Did::Said(text)) => Ok(text),
            Ok(Did::Acted(what, pid) | Did::Unsure(what, pid)) => Ok(format!("{what}{} {}", std::mem::take(&mut this.replaced), self.after(pid, this))),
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

    fn after(&mut self, pid: i32, this: &mut ThisCall) -> String {
        let before = this.before.take().or_else(|| self.readings.back().filter(|r| r.sight.front.pid == pid).map(|r| r.nodes.clone()));
        let sent = this.sent_from.take();
        let pause = if sent.is_some() { POLL } else { SETTLE };
        let since = Instant::now();
        sleep(pause);
        loop {
            if let Some(other) = front(&self.ignored).filter(|f| f.pid != pid) {
                let name = name_of(other.pid).unwrap_or_default();
                return format!("Another app is in front now: {name:?}. Call read_window if you need to see it, or switch_to to go back.");
            }
            let (reading, text) = match self.see() {
                Ok(seen) => seen,
                Err(e) => return format!("The window cannot be read after it: {}", e.why),
            };
            this.went_out = sent.as_ref().zip(before.as_ref()).is_some_and(|(sent, before)| {
                let there = self.readings.iter().find(|r| r.id == sent.reading).is_some_and(|seen| reading.sight.shows_the_same_page(&seen.sight));
                there && went_out(before, sent.field, &reading.nodes)
            });
            if sent.is_some() && !this.went_out && since.elapsed() < CHANGE_FOR {
                sleep(pause);
                continue;
            }
            let changed = before.as_ref().map_or(Change::Seen, |b| change(b, &reading.nodes, reading.whole));
            if changed != Change::Seen && since.elapsed() < CHANGE_FOR {
                sleep(pause);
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

    fn read(&mut self) -> Result<String, Failed> {
        let (reading, text) = self.see()?;
        self.keep(reading);
        Ok(text)
    }

    fn see(&mut self) -> Result<(Reading, String), Failed> {
        let Seen { sight, window, nodes, partial, blind, unread } = look(&self.ignored, to_hands).map_err(|why| match why {
            Unseen::NoPermission => Failed::new("no_permission", NOT_ALLOWED),
            Unseen::NoWindow => Failed::new("no_window", "No window is in front."),
            Unseen::Closed(app) => off_limits(app),
        })?;
        self.last += 1;
        self.unread = unread;
        let names = names(&nodes);
        let text = listing(self.last, &nodes, &names);
        let limits = if blind || partial { "\nA part of this window could not be read. Do not guess what is there." } else { "" };
        let typed = nodes.iter().find(|node| node.marks.contains(&"focused") && takes_text(&node.role)).and_then(|node| Some((node.n, sight.element(node.n)?.text("AXValue")?)));
        let whole = typed.filter(|(_, v)| (LISTED_CHARS + 1..=MAX_SHOWN).contains(&v.chars().count())).map(|(n, v)| format!("\nThe whole text in {}-{n}: {v:?}", self.last)).unwrap_or_default();
        let out = format!("App {:?}, window {:?}. Each line: element id, kind, name, value.\n{text}{whole}{limits}", window.app, window.title);
        Ok((Reading { id: self.last, app: window.app, title: window.title, sight, nodes, names, whole: !(blind || partial) }, out))
    }

    fn keep(&mut self, reading: Reading) {
        self.readings.push_back(reading);
        while self.readings.len() > KEEP {
            self.readings.pop_front();
        }
    }

    fn held(&self, target: &Target, this: &ThisCall) -> Result<Held<'_>, Failed> {
        let (id, n) = element_id(&target.element).ok_or_else(|| Failed::new("bad_element_id", "This is not an element id. Use an id from the last answer that shows the window, or call read_window."))?;
        let reading = self.readings.iter().find(|r| r.id == id).ok_or_else(changed)?;
        let (node, name) = reading.nodes.get(n).zip(reading.names.get(n)).ok_or_else(changed)?;
        let element = reading.sight.element(n).ok_or_else(changed)?;
        if !same_name(&target.app, &reading.app) || !same_name(&target.name, &name.text) {
            return failed("name_mismatch", format!("Nothing was done. The element {} is {:?} in the app {:?}. If it is the one you mean, give exactly these names; otherwise take another id.", target.element.trim(), name.text, reading.app));
        }
        allowed(reading.sight.front.pid)?;
        if node.marks.contains(&"disabled") && !this.is_on_now {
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

    fn shown(&self, held: &Held) -> String {
        let nodes = self.readings.iter().find(|r| std::ptr::eq(&r.sight, held.sight)).map_or(&[][..], |r| &r.nodes);
        let lines = nodes.iter().filter(|node| node.parent == Some(held.n) && node.role == "paragraph").map(|node| node.value.as_str());
        std::iter::once(held.node.value.as_str()).chain(lines).collect::<Vec<_>>().join("\n")
    }

    fn touches(&self, held: &Held, this: &mut ThisCall) {
        let role = held.element.kind().role;
        let in_page = held.element.parents().any(|e| e.kind().role == "AXWebArea");
        this.on = Some(if in_page { format!("{role} in page") } else { role });
        this.app = bundle_of(held.sight.front.pid);
        tell_place(self.rect(held).ok().as_ref());
    }
}
