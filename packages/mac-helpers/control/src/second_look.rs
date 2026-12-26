use mac_windows::accessibility::Element;
use mac_windows::closed::to_hands;
use mac_windows::geometry::{shortened, Rect};
use mac_windows::reading::look;
use mac_windows::window::Kind;

use crate::calls::Look;
use crate::listing::{around, needs_second_look, names};

const MAX_WORDS: usize = 200;

pub fn page_of(element: &Element) -> Option<Element> {
    element.parents().filter(|e| e.text("AXRole").as_deref() == Some("AXWebArea")).last()
}

pub fn looks_final(element: &Element) -> bool {
    let parents: Vec<Element> = element.parents().collect();
    let above: Vec<Kind> = parents.iter().map(Element::kind).collect();
    let in_page = || std::iter::once(element).chain(parents.iter().zip(&above).take_while(|(_, k)| k.role != "AXWebArea").map(|(e, _)| e));
    let link = in_page().find(|e| e.kind().role == "AXLink").and_then(Element::address);
    needs_second_look(&element.kind(), &above, link.as_deref(), in_page().any(|e| e.can("AXPress")))
}

pub fn look_at(element: &Element, app: &str, ignored: &[i32]) -> Option<Look> {
    let seen = look(ignored, to_hands).ok()?;
    let n = (0..seen.nodes.len()).find(|n| seen.nodes[*n].role != "paragraph" && seen.sight.element(*n).is_some_and(|e| e.is(element)))?;
    let page = page_of(element).and_then(|p| p.address()).unwrap_or_default();
    Some(Look {
        app: app.into(),
        window: shortened(&seen.window.title, MAX_WORDS),
        page: shortened(page.split(['?', '#']).next().unwrap_or_default(), MAX_WORDS),
        role: element.kind().role,
        name: names(&seen.nodes)[n].text.clone(),
        around: around(&seen.nodes, n),
    })
}

pub fn clickable_between(element: &Element, rect: &Rect) -> bool {
    let Some(hit) = Element::whole_screen().at(rect.x + rect.w / 2.0, rect.y + rect.h / 2.0).filter(|hit| !hit.is(element)) else { return false };
    let chain: Vec<Element> = std::iter::once(hit.clone()).chain(hit.parents()).collect();
    let presses = |e: &Element| ["AXButton", "AXLink"].contains(&e.kind().role.as_str()) || e.can("AXPress");
    match chain.iter().position(|e| e.is(element)) {
        Some(at) => chain[..at].iter().any(presses),
        None => !element.parents().any(|e| e.is(&hit)) && (page_of(element).is_some() || chain.iter().any(presses)),
    }
}
