use std::cell::RefCell;
use std::collections::{HashSet, VecDeque};
use std::rc::Rc;
use std::thread::sleep;
use std::time::{Duration, Instant};

use objc2_app_kit::NSRunningApplication;
use objc2_core_foundation::{CFDictionary, CFNumber, CFRetained, CFString, CFType, CGRect};
use objc2_core_graphics::{kCGNullWindowID, kCGWindowAlpha, kCGWindowBounds, kCGWindowLayer, kCGWindowNumber, kCGWindowOwnerPID, CGRectMakeWithDictionaryRepresentation, CGWindowListCopyWindowInfo, CGWindowListOption};

use crate::accessibility::{as_element, as_elements, is_allowed, names, Element};
use crate::closed::Closed;
use crate::geometry::{lies_over, main_under, paragraphs, real_window, same_page, shortened, union, without_count, Rect};
use crate::silence::{blind, Blind, Told, Waited};
use crate::window::{takes_text, Kind, Node, Unseen, Window};

const MAX_NODES: usize = 1500;
const MAX_CHILDREN: usize = 1500;
const MAX_PARAGRAPHS: usize = 120;
const MAX_DEPTH: usize = 60;
pub const MAX_TEXT: usize = 600;
const READ_FOR: Duration = Duration::from_millis(2500);
const WAKE_FOR: Duration = Duration::from_millis(3000);
const WAKE_AGAIN_FOR: Duration = Duration::from_millis(500);
const WAKE_STEP: Duration = Duration::from_millis(250);
const SMALLEST: (f64, f64) = (120.0, 80.0);
const PANEL: (f64, f64) = (480.0, 320.0);
const SAME_PLACE: f64 = 3.0;

const ATTRIBUTES: [&str; 14] = [
    "AXRole",
    "AXSubrole",
    "AXTitle",
    "AXDescription",
    "AXPosition",
    "AXSize",
    "AXChildren",
    "AXVisibleRows",
    "AXPlaceholderValue",
    "AXFocused",
    "AXSelected",
    "AXEnabled",
    "AXHelp",
    "AXElementBusy",
];

const WITH_VALUE: [&str; 13] = [
    "AXStaticText",
    "AXTextField",
    "AXTextArea",
    "AXComboBox",
    "AXCheckBox",
    "AXRadioButton",
    "AXPopUpButton",
    "AXSlider",
    "AXHeading",
    "AXLevelIndicator",
    "AXProgressIndicator",
    "AXIncrementor",
    "AXDisclosureTriangle",
];

thread_local! {
    static TOLD_TO_SPEAK: RefCell<HashSet<i32>> = RefCell::default();
    static WOKEN: RefCell<HashSet<i32>> = RefCell::default();
    static WAITED: RefCell<Waited> = RefCell::default();
}

#[derive(Clone, Copy, PartialEq)]
pub struct Front {
    pub pid: i32,
    number: i64,
    rect: Rect,
    layer: f64,
}

struct Part {
    element: Element,
    over: Option<Element>,
    range: Option<(usize, usize)>,
    viewport: Option<Element>,
    page: Option<Rc<Page>>,
    told: Told,
}

struct Page {
    element: Element,
    address: Option<String>,
}

impl Page {
    fn was_left(&self) -> bool {
        match (&self.address, self.element.address()) {
            (Some(before), Some(now)) => !same_page(before, &now),
            (Some(_), None) => true,
            (None, _) => self.element.rect().is_none(),
        }
    }

    fn is_under(&self, app: &Element, rect: &Rect) -> bool {
        let mut here = app.at(rect.x + rect.w / 2.0, rect.y + rect.h / 2.0);
        let mut top = None;
        for _ in 0..MAX_DEPTH {
            let Some(element) = here else { break };
            here = element.get("AXParent").and_then(as_element);
            if element.text("AXRole").as_deref() == Some("AXWebArea") {
                top = Some(element);
            }
        }
        top.map_or(true, |t| t.is(&self.element))
    }
}

pub struct Sight {
    pub front: Front,
    window: Element,
    title: String,
    parts: Vec<Part>,
}

pub struct Seen {
    pub sight: Sight,
    pub window: Window,
    pub nodes: Vec<Node>,
    pub partial: bool,
    pub blind: bool,
    pub unread: Option<String>,
}

impl Front {
    pub fn rect(&self) -> Rect {
        self.rect
    }

    pub fn number(&self) -> i64 {
        self.number
    }

    pub fn is_same_window(&self, other: &Front) -> bool {
        self.number == other.number
    }
}

fn windows(options: CGWindowListOption) -> Vec<Front> {
    let Some(list) = CGWindowListCopyWindowInfo(options, kCGNullWindowID) else { return Vec::new() };
    let list: CFRetained<objc2_core_foundation::CFArray<CFDictionary<CFString, CFType>>> = unsafe { CFRetained::cast_unchecked(list) };
    let read = |info: &CFDictionary<CFString, CFType>| {
        let number = |key: &CFString| info.get(key).and_then(|v| v.downcast_ref::<CFNumber>().and_then(CFNumber::as_f64));
        let (layer, alpha, pid, id) = unsafe { (number(kCGWindowLayer)?, number(kCGWindowAlpha).unwrap_or(1.0), number(kCGWindowOwnerPID)? as i32, number(kCGWindowNumber)? as i64) };
        let rect = bounds(info)?;
        (alpha > 0.0 && rect.w >= SMALLEST.0 && rect.h >= SMALLEST.1).then_some(Front { pid, number: id, rect, layer })
    };
    list.iter().filter_map(|info| read(&info)).collect()
}

fn on_screen() -> Vec<Front> {
    windows(CGWindowListOption::OptionOnScreenOnly | CGWindowListOption::ExcludeDesktopElements)
}

fn windows_of(app: &Element) -> Vec<Element> {
    app.get("AXWindows").map(|v| as_elements(&v)).unwrap_or_default()
}

fn of_others(ignored: &[i32]) -> Vec<Front> {
    on_screen().into_iter().filter(|w| w.layer == 0.0 && !ignored.contains(&w.pid)).collect()
}

fn used_window(app: &Element) -> Option<Element> {
    app.get("AXFocusedWindow").and_then(as_element)
}

pub fn front(ignored: &[i32]) -> Option<Front> {
    let shown = of_others(ignored);
    let pid = shown.first()?.pid;
    let of_app: Vec<Front> = shown.into_iter().filter(|w| w.pid == pid).collect();
    let rects: Vec<Rect> = of_app.iter().map(Front::rect).collect();
    let app = Element::app(pid);
    let own = || known_windows(&app).iter().filter_map(Element::rect).collect();
    let top = real_window(&rects, own);
    let main = || {
        let blocks = known_windows(&app).iter().find(|w| is_at(w, rects.get(top)))?.blocks_its_app();
        if blocks { None } else { app.get("AXMainWindow").and_then(as_element)?.rect() }
    };
    of_app.get(main_under(&rects, top, main)).copied()
}

fn known_windows(app: &Element) -> Vec<Element> {
    used_window(app).into_iter().chain(windows_of(app)).collect()
}

fn is_at(window: &Element, rect: Option<&Rect>) -> bool {
    rect.is_some_and(|rect| window.rect().is_some_and(|r| r.close_to(rect, SAME_PLACE)))
}

fn lying_over(app: &Element, front: &Front) -> Vec<(Element, Rect)> {
    let shown: Vec<Rect> = on_screen().iter().take_while(|w| w.number != front.number).filter(|w| w.pid == front.pid && w.layer == 0.0 && lies_over(&w.rect, &front.rect)).map(Front::rect).collect();
    if shown.is_empty() {
        return Vec::new();
    }
    let known = known_windows(app);
    shown.iter().filter_map(|rect| Some((known.iter().find(|w| is_at(w, Some(rect)))?.clone(), *rect))).collect()
}

fn engine_window(engine: &[i32]) -> Option<Front> {
    let shown: Vec<Front> = on_screen().into_iter().filter(|w| engine.contains(&w.pid)).collect();
    let used = engine.iter().find_map(|pid| used_window(&Element::app(*pid))?.rect());
    let largest = || shown.iter().max_by(|a, b| (a.rect.w * a.rect.h).total_cmp(&(b.rect.w * b.rect.h)));
    let on_top = || shown.iter().find(|w| w.rect.w >= PANEL.0 && w.rect.h >= PANEL.1);
    used.and_then(|r| shown.iter().find(|w| w.rect.close_to(&r, SAME_PLACE))).or_else(on_top).or_else(largest).copied()
}

pub fn owners(ignored: &[i32]) -> Vec<i32> {
    let mut pids = Vec::new();
    for window in windows(CGWindowListOption::ExcludeDesktopElements).into_iter().filter(|w| w.layer == 0.0 && !ignored.contains(&w.pid)) {
        if !pids.contains(&window.pid) {
            pids.push(window.pid);
        }
    }
    pids
}

fn bounds(info: &CFDictionary<CFString, CFType>) -> Option<Rect> {
    let value = info.get(unsafe { kCGWindowBounds })?;
    let mut rect = CGRect::default();
    let read = unsafe { CGRectMakeWithDictionaryRepresentation(value.downcast_ref::<CFDictionary>(), &mut rect) };
    read.then_some(Rect { x: rect.origin.x, y: rect.origin.y, w: rect.size.width, h: rect.size.height })
}

pub fn text_now(element: &Element) -> String {
    let labelled = ["AXTitle", "AXDescription", "AXPlaceholderValue", "AXHelp"].iter().filter_map(|a| element.text(a)).find(|t| !t.trim().is_empty());
    shortened(&labelled.or_else(|| element.text("AXValue")).unwrap_or_default(), MAX_TEXT)
}

fn window_of(app: &Element, front: &Front) -> Option<Element> {
    let focused = used_window(app);
    let here = |w: &Element| w.rect().is_some_and(|r| r.close_to(&front.rect, SAME_PLACE));
    if let Some(w) = focused.as_ref().filter(|w| here(w)) {
        return Some(w.clone());
    }
    let all = windows_of(app);
    all.iter().find(|w| here(w)).cloned().or(focused).or_else(|| all.first().cloned())
}

pub fn look(ignored: &[i32], closed: fn(&str) -> Option<Closed>) -> Result<Seen, Unseen> {
    if !is_allowed(true) {
        return Err(Unseen::NoPermission);
    }
    read(front(ignored).ok_or(Unseen::NoWindow)?, closed)
}

pub fn look_at_engine(engine: &[i32]) -> Result<Seen, Unseen> {
    if !is_allowed(true) {
        return Err(Unseen::NoPermission);
    }
    read(engine_window(engine).ok_or(Unseen::NoWindow)?, |_| None)
}

fn read(front: Front, closed: fn(&str) -> Option<Closed>) -> Result<Seen, Unseen> {
    let running = NSRunningApplication::runningApplicationWithProcessIdentifier(front.pid);
    let bundle = running.as_ref().and_then(|a| a.bundleIdentifier()).map(|b| b.to_string()).unwrap_or_default();
    if let Some(why) = closed(&bundle) {
        return Err(Unseen::Closed(why));
    }
    let is_up = running.as_ref().is_some_and(|a| a.isFinishedLaunching());
    let app = Element::app(front.pid);
    let was_told = TOLD_TO_SPEAK.with_borrow(|told| told.contains(&front.pid));
    if !was_told && app.has_answered_to("AXManualAccessibility") && is_up {
        TOLD_TO_SPEAK.with_borrow_mut(|told| told.insert(front.pid));
    }
    let window = window_of(&app, &front).ok_or(Unseen::NoWindow)?;
    let over = lying_over(&app, &front);
    let mut read = Reading::of(&window, &over, &front);
    let may_help = |read: &Reading| read.blind().is_some_and(|b| WAITED.with_borrow(|waited| waited.may_help(front.number, read.address(), &b, Instant::now())));
    if may_help(&read) {
        if was_told {
            app.turn_on("AXManualAccessibility");
        }
        app.turn_on("AXEnhancedUserInterface");
        let wait = if WOKEN.with_borrow(|woken| woken.contains(&front.pid)) { WAKE_AGAIN_FOR } else { WAKE_FOR };
        let started = Instant::now();
        while may_help(&read) && started.elapsed() < wait {
            sleep(WAKE_STEP);
            read = Reading::of(&window, &over, &front);
        }
        if is_up {
            WOKEN.with_borrow_mut(|woken| woken.insert(front.pid));
            if let Some(still) = read.blind() {
                WAITED.with_borrow_mut(|waited| waited.did_not_help(front.number, read.address(), &still, Instant::now()));
            }
        }
    }
    let name = running.and_then(|a| a.localizedName()).map(|n| n.to_string());
    let blind = read.blind();
    let unread = match &blind {
        Some(Blind::SaysNothing) => Some("nothing said".into()),
        Some(Blind::Part(silent)) => Some(silent.name()),
        None => read.partial.then(|| "too much".into()),
    };
    let title = shortened(&window.text("AXTitle").unwrap_or_default(), MAX_TEXT);
    Ok(Seen {
        window: Window { app: name.unwrap_or_default(), title: title.clone(), rect: front.rect },
        sight: Sight { front, window, title, parts: read.parts },
        nodes: read.nodes,
        partial: read.partial,
        blind: blind.is_some(),
        unread,
    })
}

struct Reading {
    window: Rect,
    nodes: Vec<Node>,
    parts: Vec<Part>,
    partial: bool,
}

struct Next {
    element: Element,
    over: Option<Element>,
    parent: Option<usize>,
    clip: Rect,
    viewport: Option<Element>,
    page: Option<Rc<Page>>,
}

impl Reading {
    fn of(window: &Element, over: &[(Element, Rect)], front: &Front) -> Self {
        let mut read = Reading { window: front.rect, nodes: Vec::new(), parts: Vec::new(), partial: false };
        let attributes = names(&ATTRIBUTES);
        let until = Instant::now() + READ_FOR;
        let mut queue = VecDeque::from([Next { element: window.clone(), over: None, parent: None, clip: front.rect, viewport: None, page: None }]);
        queue.extend(over.iter().map(|(element, clip)| Next { element: element.clone(), over: Some(element.clone()), parent: None, clip: *clip, viewport: None, page: None }));
        while let Some(next) = queue.pop_front() {
            if read.nodes.len() >= MAX_NODES || Instant::now() > until {
                read.partial = true;
                break;
            }
            let Some(v) = next.element.get_all(&attributes) else { continue };
            let role = v.text(0);
            let subrole = v.text(1);
            if role == "AXColumn" || role == "AXScrollBar" {
                continue;
            }
            let whole = v.rect(4, 5).filter(|r| !r.is_empty());
            let visible = whole.and_then(|r| r.meet(&next.clip));
            if whole.is_some() && visible.is_none() {
                continue;
            }
            let around = next.parent.map_or(front.rect, |p| read.nodes[p].rect);
            if whole.is_some_and(|r| r.is_scrolled_out_of(&around)) && !v.is_true(9) && !takes_text(&role) {
                continue;
            }
            let mut parent = next.parent;
            let page = next.page.clone().or_else(|| (role == "AXWebArea").then(|| Rc::new(Page { element: next.element.clone(), address: next.element.address() })));
            if let Some(rect) = visible {
                let label = [2, 3, 8, 12].iter().map(|i| v.text(*i)).find(|t| !t.trim().is_empty()).unwrap_or_default();
                let marks = [("focused", v.is_true(9)), ("selected", v.is_true(10)), ("disabled", v.is_false(11))];
                let secret = subrole == "AXSecureTextField";
                let at = read.nodes.len();
                read.nodes.push(Node {
                    n: at,
                    parent,
                    role: if secret || (role == "AXGroup" && !subrole.is_empty()) { subrole.clone() } else { role.clone() },
                    label: shortened(&label, MAX_TEXT),
                    value: String::new(),
                    rect,
                    marks: marks.iter().filter(|(_, on)| *on).map(|(name, _)| *name).collect(),
                });
                read.parts.push(Part { element: next.element.clone(), over: next.over.clone(), range: None, viewport: next.viewport.clone(), page: page.clone(), told: Told { kind: Kind { role: role.clone(), subrole }, children: v.count(6), is_busy: v.is_true(13) } });
                if !secret && WITH_VALUE.contains(&role.as_str()) {
                    read.text_of(at, &role, &next.clip);
                }
                parent = Some(at);
            }
            let scrolls = role == "AXScrollArea";
            let clip = if scrolls { visible.unwrap_or(next.clip) } else { next.clip };
            let viewport = if scrolls { Some(next.element.clone()) } else { next.viewport.clone() };
            let rows = v.elements(7);
            let children = if rows.is_empty() { v.elements(6) } else { rows };
            read.partial |= children.len() > MAX_CHILDREN;
            queue.extend(children.into_iter().take(MAX_CHILDREN).map(|element| Next { element, over: next.over.clone(), parent, clip, viewport: viewport.clone(), page: page.clone() }));
        }
        read
    }

    fn text_of(&mut self, at: usize, role: &str, clip: &Rect) {
        let element = self.parts[at].element.clone();
        let over = self.parts[at].over.clone();
        let viewport = self.parts[at].viewport.clone();
        let page = self.parts[at].page.clone();
        let told = self.parts[at].told.clone();
        let seen = if role == "AXTextArea" { element.visible_text() } else { None };
        let Some((start, text)) = seen.or_else(|| element.text("AXValue").map(|t| (0, t))) else { return };
        let found = paragraphs(&text, start);
        if found.len() > 1 {
            let before = self.nodes.len();
            for p in found.iter().take(MAX_PARAGRAPHS) {
                let Some(whole) = element.rect_of_text(p.start, p.len) else { break };
                let Some(rect) = whole.meet(clip) else { continue };
                self.nodes.push(Node { n: self.nodes.len(), parent: Some(at), role: "paragraph".into(), label: String::new(), value: shortened(&p.text, MAX_TEXT), rect, marks: vec![] });
                self.parts.push(Part { element: element.clone(), over: over.clone(), range: Some((p.start, p.len)), viewport: viewport.clone(), page: page.clone(), told: told.clone() });
            }
            self.partial |= found.len() > MAX_PARAGRAPHS;
            if self.nodes.len() > before {
                return;
            }
        }
        self.nodes[at].value = shortened(&text, MAX_TEXT);
    }

    fn blind(&self) -> Option<Blind> {
        let told: Vec<Told> = self.parts.iter().map(|p| p.told.clone()).collect();
        blind(&self.window, &self.nodes, &told)
    }

    fn address(&self) -> Option<&str> {
        self.parts.iter().find_map(|p| p.page.as_ref())?.address.as_deref()
    }
}

pub enum Place {
    At(Vec<Rect>),
    Covered,
    Gone,
}

impl Sight {
    pub fn knows(&self, blocks: &[Vec<usize>]) -> bool {
        blocks.iter().flatten().all(|n| *n < self.parts.len())
    }

    pub fn is_in_front(&self, ignored: &[i32]) -> bool {
        if ignored.contains(&self.front.pid) {
            return on_screen().iter().any(|w| w.number == self.front.number);
        }
        let mine = |f: &Front| (f.pid, f.number) == (self.front.pid, self.front.number);
        of_others(ignored).first().is_some_and(mine) || front(ignored).is_some_and(|f| mine(&f))
    }

    pub fn shows_the_same_page(&self, other: &Sight) -> bool {
        let address = |sight: &Sight| sight.parts.iter().find_map(|p| p.page.as_ref()).map(|page| page.address.clone());
        (self.front.pid, self.front.number) == (other.front.pid, other.front.number) && without_count(&self.title) == without_count(&other.title) && address(self) == address(other)
    }

    pub fn window(&self) -> &Element {
        &self.window
    }

    pub fn element(&self, n: usize) -> Option<&Element> {
        self.parts.get(n).map(|p| &p.element)
    }

    pub fn was_left(&self, blocks: &[Vec<usize>]) -> bool {
        let parts: Vec<&Part> = blocks.iter().flatten().filter_map(|n| self.parts.get(*n)).collect();
        let Some(window) = self.window.rect() else { return true };
        let Some(page) = parts.iter().find_map(|p| p.page.as_ref()) else {
            return shortened(&self.window.text("AXTitle").unwrap_or_default(), MAX_TEXT) != self.title && parts.iter().all(|p| p.rect(&window).is_none());
        };
        let shown = parts.iter().filter(|p| p.page.is_some()).find_map(|p| p.rect(&window));
        page.was_left() || shown.is_some_and(|r| !page.is_under(&Element::app(self.front.pid), &r))
    }

    pub fn place(&self, blocks: &[Vec<usize>], ignored: &[i32]) -> Place {
        let Some(window) = self.window.rect() else { return Place::Gone };
        if !self.is_in_front(ignored) {
            return Place::Covered;
        }
        Place::At(blocks.iter().filter_map(|b| union(b.iter().filter_map(|n| self.parts[*n].rect(&window)))).collect())
    }
}

impl Part {
    fn rect(&self, window: &Rect) -> Option<Rect> {
        let whole = match self.range {
            Some((start, len)) => self.element.rect_of_text(start, len),
            None => self.element.rect(),
        }?;
        let seen = whole.meet(&self.over.as_ref().and_then(Element::rect).unwrap_or(*window))?;
        match self.viewport.as_ref().and_then(Element::rect) {
            Some(viewport) => seen.meet(&viewport),
            None => Some(seen),
        }
    }
}
