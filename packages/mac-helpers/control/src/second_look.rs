use mac_windows::accessibility::{Element, Lineage};
use mac_windows::closed::to_hands;
use mac_windows::geometry::{shortened, Rect};
use mac_windows::reading::{look, Sight};
use mac_windows::window::Node;

use crate::calls::Look;
use crate::listing::{around, names, needs_second_look};
use crate::place::{chat_lines, field_for, Line, Window};

const MAX_WORDS: usize = 200;
const MAX_HELD: usize = 8_000;

pub struct Looked {
    pub look: Look,
    pub lines: Vec<Line>,
    pub holds: Option<String>,
}

pub fn looks_final(element: &Element, line: &Lineage) -> bool {
    let in_page = || std::iter::once((element, &line.own)).chain(line.each().take_while(|(_, k)| k.role != "AXWebArea"));
    let link = in_page().find(|(_, k)| k.role == "AXLink").and_then(|(e, _)| e.address());
    needs_second_look(&line.own, &line.above, link.as_deref(), in_page().any(|(e, _)| e.may("AXPress")))
}

pub struct Shown {
    pub app: String,
    pub title: String,
    pub sight: Sight,
    pub nodes: Vec<Node>,
}

pub fn shown_now(ignored: &[i32]) -> Option<Shown> {
    look(ignored, to_hands).ok().map(|seen| Shown { app: seen.window.app, title: seen.window.title, sight: seen.sight, nodes: seen.nodes })
}

pub fn look_at(element: &Element, line: &Lineage, app: &str, by_enter: bool, seen: &Shown, typed: Option<(usize, &str)>) -> Option<Looked> {
    let n = (0..seen.nodes.len()).find(|n| seen.nodes[*n].role != "paragraph" && seen.sight.element(*n).is_some_and(|e| e.is(element)))?;
    let page = line.page().and_then(Element::address).unwrap_or_default();
    let title = &seen.title;
    let addresses: Vec<String> = line.each().filter(|(_, k)| k.role == "AXWebArea").filter_map(|(e, _)| e.address()).collect();
    let lines = chat_lines(&seen.nodes, n, by_enter, &Window { app: &seen.app, title, addresses: &addresses });
    let holds = field_for(&seen.nodes, n, by_enter).filter(|f| seen.nodes[*f].role != "AXSecureTextField").and_then(|f| match typed {
        Some((n, text)) if n == f => Some(text.to_string()),
        _ => seen.sight.element(f)?.text("AXValue"),
    }).map(|text| shortened(&text, MAX_HELD)).filter(|text| !text.is_empty());
    let look = Look {
        app: app.into(),
        window: shortened(&seen.title, MAX_WORDS),
        page: shortened(page.split(['?', '#']).next().unwrap_or_default(), MAX_WORDS),
        role: line.own.role.clone(),
        name: names(&seen.nodes)[n].text.clone(),
        around: around(&seen.nodes, n),
    };
    Some(Looked { look, lines, holds })
}

pub fn clickable_between(element: &Element, rect: &Rect) -> bool {
    let Some(hit) = Element::whole_screen().at(rect.x + rect.w / 2.0, rect.y + rect.h / 2.0).filter(|hit| !hit.is(element)) else { return false };
    let chain: Vec<Element> = std::iter::once(hit.clone()).chain(hit.parents()).collect();
    let presses = |e: &Element| ["", "AXButton", "AXLink"].contains(&e.kind().role.as_str()) || e.may("AXPress");
    match chain.iter().position(|e| e.is(element)) {
        Some(at) => chain[..at].iter().any(presses),
        None => !element.parents().any(|e| e.is(&hit)) && (element.parents().any(|e| e.kind().role == "AXWebArea") || chain.iter().any(presses)),
    }
}
