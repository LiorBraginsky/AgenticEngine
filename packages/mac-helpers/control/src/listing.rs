use mac_windows::geometry::{has_hidden, shortened};
use mac_windows::window::{takes_text, Kind, Node};

const MAX_NAME: usize = 100;
pub const LISTED_CHARS: usize = 200;
pub const MAX_SHOWN: usize = 4_000;
const MAX_CHARS: usize = 12_000;
const ONLY_SAYS: [&str; 5] = ["AXStaticText", "AXHeading", "AXImage", "AXGroup", "paragraph"];
const CUT_FROM: usize = 500;
const ONE_LINE: [&str; 2] = ["AXTextField", "AXComboBox"];
pub const MANY_LINES: &str = "AXTextArea";
const SEARCH_FIELD: &str = "AXSearchField";
const SEARCH_BLOCK: &str = "AXLandmarkSearch";
const PAGE: &str = "AXWebArea";
const CHOOSES: [&str; 11] = ["AXMenuItem", "AXTextField", "AXTextArea", "AXComboBox", "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXMenuButton", "AXDisclosureTriangle", "AXRow", "AXCell"];
const QUESTIONS: [&str; 3] = ["AXSheet", "AXSystemDialog", "AXApplicationAlertDialog"];
const ROOTS: [&str; 3] = ["AXWindow", "AXSheet", "AXApplication"];
const TOGGLES: [&str; 2] = ["AXToggle", "AXToggleButton"];
const NEAR_BEFORE: usize = 40;
const NEAR_AFTER: usize = 20;
const ENOUGH: usize = 8;
const QUIET: [&str; 9] = ["AXGroup", "AXScrollArea", "AXSplitGroup", "AXLayoutArea", "AXLayoutItem", "AXUnknown", "AXGenericElement", "AXCell", "AXRow"];

#[derive(Clone, Debug, PartialEq)]
pub struct Name {
    pub text: String,
    pub from: Option<usize>,
}

fn flat(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn kind(role: &str) -> String {
    let mut words = String::new();
    for c in role.trim_start_matches("AX").chars() {
        if c.is_uppercase() && !words.is_empty() {
            words.push(' ');
        }
        words.extend(c.to_lowercase());
    }
    words
}

fn own(node: &Node) -> String {
    let label = flat(&node.label);
    shortened(&if label.is_empty() { flat(&node.value) } else { label }, MAX_NAME)
}

pub fn names(nodes: &[Node]) -> Vec<Name> {
    let mut found: Vec<Name> = nodes.iter().enumerate().map(|(n, node)| Name { text: own(node), from: Some(n) }).collect();
    for n in (0..nodes.len()).rev().filter(|n| !found[*n].text.is_empty()).collect::<Vec<_>>() {
        let lent = Name { text: found[n].text.clone(), from: Some(n) };
        let mut above = nodes[n].parent;
        while let Some(p) = above.filter(|p| own(&nodes[*p]).is_empty()) {
            found[p] = lent.clone();
            above = nodes[p].parent;
        }
    }
    for (n, name) in found.iter_mut().enumerate().filter(|(_, name)| name.text.is_empty()) {
        *name = Name { text: format!("unnamed {}", kind(&nodes[n].role)), from: None };
    }
    found
}

pub fn listing(reading: u64, nodes: &[Node], names: &[Name]) -> String {
    let mut children: Vec<Vec<usize>> = vec![Vec::new(); nodes.len()];
    let mut stack = Vec::new();
    for (n, node) in nodes.iter().enumerate() {
        match node.parent {
            Some(p) => children[p].push(n),
            None => stack.push((n, 0)),
        }
    }
    let mut lines: Vec<(usize, String)> = Vec::new();
    while let Some((n, depth)) = stack.pop() {
        let node = &nodes[n];
        let quiet = QUIET.contains(&node.role.as_str()) && node.label.is_empty();
        if !quiet {
            let value = shortened(&flat(&node.value), LISTED_CHARS);
            let mut line = format!("{}{reading}-{n} {} {:?}", "  ".repeat(depth), kind(&node.role), names[n].text);
            if !value.is_empty() && value != names[n].text {
                line.push_str(&format!(" = {value:?}"));
            }
            if !node.marks.is_empty() {
                line.push_str(&format!(" ({})", node.marks.join(", ")));
            }
            line.push('\n');
            lines.push((n, line));
        }
        let depth = depth + usize::from(!quiet);
        stack.extend(children[n].iter().rev().map(|c| (*c, depth)));
    }
    fitting(nodes, lines)
}

fn fitting(nodes: &[Node], lines: Vec<(usize, String)>) -> String {
    let size = |lines: &[(usize, String)]| lines.iter().map(|(_, l)| l.len()).sum::<usize>();
    if size(&lines) <= MAX_CHARS {
        return lines.into_iter().map(|(_, l)| l).collect();
    }
    let to_write_in = |node: &Node| takes_text(&node.role) || node.marks.contains(&"focused");
    let turn_of = |node: &Node| if to_write_in(node) { 0 } else { 1 + usize::from(ONLY_SAYS.contains(&node.role.as_str())) };
    let field = lines.iter().rposition(|(n, _)| to_write_in(&nodes[*n]));
    let mut nearest: Vec<usize> = (0..lines.len()).collect();
    nearest.sort_by_key(|at| field.map_or(0, |f| f.abs_diff(*at)));
    let mut kept = vec![false; lines.len()];
    let mut used = 0;
    for (turn, limit) in [MAX_CHARS, MAX_CHARS / 2, MAX_CHARS].into_iter().enumerate() {
        let in_order: Vec<usize> = if turn == 1 { nearest.clone() } else { (0..lines.len()).collect() };
        for at in in_order {
            let (n, line) = &lines[at];
            if kept[at] || turn_of(&nodes[*n]) > turn {
                continue;
            }
            if used + line.len() > limit {
                break;
            }
            used += line.len();
            kept[at] = true;
        }
    }
    let shown: String = lines.into_iter().zip(kept).filter(|(_, kept)| *kept).map(|((_, l), _)| l).collect();
    format!("{shown}(the window holds more than fits here: some texts and buttons are not listed)\n")
}

pub fn same_name(given: &str, name: &str) -> bool {
    let plain = |text: &str| flat(&text.replace("\\\"", "\"")).trim_matches(['"', '…', ' ']).to_lowercase();
    let (short, whole) = (plain(given), plain(name));
    !name.is_empty() && (given == name || (short == whole && !whole.is_empty()))
}

#[derive(Debug, PartialEq)]
pub enum Change {
    Seen,
    Nothing,
    Unsure,
}

pub fn change(before: &[Node], now: &[Node], whole: bool) -> Change {
    let same = |a: &Node, b: &Node| a.role == b.role && a.label == b.label && a.value == b.value && a.marks == b.marks && a.rect == b.rect;
    if before.len() != now.len() || !before.iter().zip(now).all(|(a, b)| same(a, b)) {
        return Change::Seen;
    }
    let cut = |text: &str| text.ends_with('…') && text.chars().count() > CUT_FROM;
    if whole && !now.iter().any(|n| cut(&n.label) || cut(&n.value)) { Change::Nothing } else { Change::Unsure }
}

pub fn is_own_field(above: &[Kind]) -> bool {
    let inside = |role: &str| above.iter().any(|k| k.role == role);
    inside("AXWindow") && !is_in_page(above)
}

pub fn app_line(name: &str, titles: &[String], is_in_front: bool) -> String {
    format!("{name:?}{}: {}\n", if is_in_front { " (in front of the user now)" } else { "" }, titles.join(", "))
}

pub fn titled(wanted: &str, titles: &[String]) -> Vec<usize> {
    let which = |fits: &dyn Fn(&str) -> bool| titles.iter().enumerate().filter(|(_, t)| fits(&t.trim().to_lowercase())).map(|(n, _)| n).collect::<Vec<_>>();
    let exact = which(&|t| t == wanted);
    if exact.is_empty() { which(&|t| t.contains(wanted)) } else { exact }
}

pub fn only_looks_up(field: &Kind, above: &[Kind]) -> bool {
    let one_line = ONE_LINE.contains(&field.role.as_str());
    let is_search = one_line && field.subrole == SEARCH_FIELD;
    match above.iter().position(|k| k.role == PAGE) {
        Some(page) => is_search || ((one_line || field.role == MANY_LINES) && above[..page].iter().any(|k| k.subrole == SEARCH_BLOCK)),
        None => is_own_field(above) && (is_search || (one_line && above.iter().any(|k| k.role == "AXToolbar"))),
    }
}

pub fn is_in_page(above: &[Kind]) -> bool {
    above.iter().any(|k| k.role == PAGE)
}

pub struct Around {
    pub written: bool,
    pub at_cursor: bool,
    pub asked: bool,
    pub pressable: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Hold {
    Free,
    Looks,
    Asks,
}

pub fn hold(pressed: &Kind, above: &[Kind], around: &Around) -> Hold {
    let inside = |roles: &[&str]| std::iter::once(pressed).chain(above).take_while(|k| k.role != PAGE).any(|k| roles.contains(&k.role.as_str()));
    let whole = above.iter().any(|k| ROOTS.contains(&k.role.as_str()));
    let is_button = inside(&["AXButton"]);
    if CHOOSES.contains(&pressed.role.as_str()) {
        return Hold::Free;
    }
    let asked = around.asked || above.iter().any(|k| QUESTIONS.contains(&k.role.as_str()) || QUESTIONS.contains(&k.subrole.as_str()));
    let is_text = pressed.role == "AXStaticText" && !around.pressable && !inside(&["AXButton", "AXLink"]);
    if (is_button && (!whole || (around.at_cursor && is_in_page(above)))) || (around.written && !is_text) {
        return Hold::Asks;
    }
    if is_button && asked { Hold::Looks } else { Hold::Free }
}

pub fn needs_second_look(pressed: &Kind, above: &[Kind], link: Option<&str>, pressable: bool) -> bool {
    let Some(page) = above.iter().position(|k| k.role == PAGE) else { return false };
    if pressed.role != "AXMenuItem" && !TOGGLES.contains(&pressed.subrole.as_str()) && CHOOSES.contains(&pressed.role.as_str()) {
        return false;
    }
    let first = std::iter::once(pressed).chain(&above[..page]).find(|k| ["AXButton", "AXLink"].contains(&k.role.as_str()));
    match first {
        Some(k) if k.role == "AXLink" => !link.is_some_and(|to| (to.starts_with("https://") || to.starts_with("http://")) && !to.contains('#')),
        Some(_) => true,
        None => pressed.role != "AXStaticText" || pressable,
    }
}

fn words_in(nodes: &[Node], children: &[Vec<usize>], top: usize) -> Vec<(usize, String)> {
    let mut words = Vec::new();
    let mut stack = vec![top];
    while let Some(n) = stack.pop() {
        words.push((n, own(&nodes[n])));
        stack.extend(children[n].iter().rev());
    }
    words
}

pub fn around(nodes: &[Node], n: usize) -> Vec<String> {
    let mut children: Vec<Vec<usize>> = vec![Vec::new(); nodes.len()];
    for (at, node) in nodes.iter().enumerate() {
        if let Some(p) = node.parent {
            children[p].push(at);
        }
    }
    let above: Vec<usize> = std::iter::successors(nodes[n].parent, |p| nodes[*p].parent).collect();
    let mut near = words_in(nodes, &children, n);
    for (at, p) in above.iter().enumerate() {
        let wider = words_in(nodes, &children, *p);
        let place = wider.iter().position(|(m, _)| *m == n).unwrap_or(0);
        near = wider.into_iter().enumerate().filter(|(w, (m, _))| (place.saturating_sub(NEAR_BEFORE)..place + NEAR_AFTER).contains(w) || above[..=at].contains(m)).map(|(_, w)| w).collect();
        if near.iter().filter(|(_, w)| !w.is_empty()).count() > ENOUGH {
            near.extend(above[at + 1..].iter().map(|p| (*p, own(&nodes[*p]))));
            break;
        }
    }
    let mut words: Vec<String> = near.into_iter().filter(|(m, w)| *m != n && !w.is_empty()).map(|(_, w)| w).collect();
    words.dedup();
    words
}

pub fn only_goes_to_the_web(typed: &str) -> bool {
    let typed = typed.trim();
    if typed.is_empty() || has_hidden(typed) || typed.starts_with(['/', '\\', '~', '.', '%']) {
        return false;
    }
    let Some((start, rest)) = typed.split_once(':') else { return true };
    let is_scheme = start.starts_with(|c: char| c.is_ascii_alphabetic()) && start.chars().all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c));
    if !is_scheme || ["http", "https"].iter().any(|scheme| start.eq_ignore_ascii_case(scheme)) {
        return true;
    }
    let port = rest.split('/').next().unwrap_or_default();
    (start.contains('.') || start.eq_ignore_ascii_case("localhost")) && (1..=5).contains(&port.len()) && port.chars().all(|c| c.is_ascii_digit())
}

pub fn same_text(a: &str, b: &str) -> bool {
    a.split_whitespace().eq(b.split_whitespace())
}

pub fn is_typed_already(field: &str, text: &str) -> bool {
    let before = field.trim_end().strip_suffix(text.trim());
    !text.trim().is_empty() && before.is_some_and(|b| b.is_empty() || b.ends_with(|c: char| c.is_whitespace() || [',', ';', '\u{fffc}'].contains(&c)))
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Arrived {
    There,
    NotSeen,
    Unsure,
}

pub fn arrived(before: Option<&str>, now: Option<&str>, typed: &str, replace: bool) -> Arrived {
    let first = typed.lines().map(str::trim).find(|line| !line.is_empty()).unwrap_or_default();
    let Some(now) = now else { return Arrived::Unsure };
    let is_as_before = before == Some(now) && !first.is_empty() && !(replace && same_text(now, typed));
    if is_as_before && now.contains(first) {
        return Arrived::Unsure;
    }
    if is_as_before || (now.trim().is_empty() && !first.is_empty()) {
        return Arrived::NotSeen;
    }
    if now.contains(first) { Arrived::There } else { Arrived::Unsure }
}

#[derive(Debug, PartialEq)]
pub enum Match {
    One(usize),
    Like(usize),
    Many(Vec<usize>),
    None,
}

pub fn best_match(wanted: &str, names: &[String]) -> Match {
    if let Some(n) = names.iter().position(|name| same_name(wanted, name)) {
        return Match::One(n);
    }
    let words: Vec<String> = flat(wanted).to_lowercase().split(' ').filter(|w| !w.is_empty()).map(str::to_string).collect();
    let has_all = |name: &str| {
        let name = name.to_lowercase();
        let parts: Vec<&str> = name.split_whitespace().collect();
        !words.is_empty() && words.iter().all(|w| parts.contains(&w.as_str()))
    };
    let found: Vec<usize> = names.iter().enumerate().filter(|(_, name)| has_all(name)).map(|(n, _)| n).collect();
    match found[..] {
        [] => Match::None,
        [n] => Match::Like(n),
        _ => Match::Many(found),
    }
}

pub fn element_id(id: &str) -> Option<(u64, usize)> {
    let (reading, n) = id.trim().split_once('-')?;
    Some((reading.parse().ok()?, n.parse().ok()?))
}

#[cfg(test)]
mod tests {
    use mac_windows::geometry::Rect;

    use super::*;

    fn node(n: usize, parent: Option<usize>, role: &str, label: &str, value: &str) -> Node {
        Node { n, parent, role: role.into(), label: label.into(), value: value.into(), rect: Rect { x: 0.0, y: 0.0, w: 9.0, h: 9.0 }, marks: vec![] }
    }

    fn mail() -> Vec<Node> {
        vec![
            node(0, None, "AXWindow", "New message", ""),
            node(1, Some(0), "AXGroup", "", ""),
            node(2, Some(1), "AXButton", "", ""),
            node(3, Some(2), "AXStaticText", "", "Send\nnow"),
            node(4, Some(1), "AXButton", "", ""),
            node(5, Some(0), "AXTextField", "To", "ann@example.com"),
        ]
    }

    #[test]
    fn a_button_is_called_by_the_words_on_it_and_a_silent_one_says_so() {
        let names = names(&mail());
        assert_eq!(names[2], Name { text: "Send now".into(), from: Some(3) });
        assert_eq!(names[4], Name { text: "unnamed button".into(), from: None });
        assert_eq!(names[5], Name { text: "To".into(), from: Some(5) });
    }

    #[test]
    fn lists_what_can_be_used_without_empty_wrappers() {
        let nodes = mail();
        let text = listing(7, &nodes, &names(&nodes));
        assert_eq!(
            text.lines().collect::<Vec<_>>(),
            ["7-0 window \"New message\"", "  7-2 button \"Send now\"", "    7-3 static text \"Send now\"", "  7-4 button \"unnamed button\"", "  7-5 text field \"To\" = \"ann@example.com\""]
        );
        assert_eq!(element_id("7-2"), Some((7, 2)));
        assert_eq!(element_id("s2"), None);
    }

    #[test]
    fn the_field_under_a_long_chat_is_listed_also_when_the_texts_do_not_fit() {
        let mut nodes = vec![node(0, None, "AXWindow", "Chat", "")];
        nodes.extend((1..400).map(|n| node(n, Some(0), "AXStaticText", "", &format!("message {n} {}", "word ".repeat(20)))));
        nodes.push(node(400, Some(0), "AXTextArea", "Write a message", ""));
        nodes.push(node(401, Some(0), "AXButton", "Send", ""));
        let text = listing(3, &nodes, &names(&nodes));
        assert!(text.contains("3-400 text area \"Write a message\"") && text.contains("3-401 button \"Send\""));
        assert!(text.contains("message 1 ") && !text.contains("message 399 ") && text.contains("holds more"));
        assert!(text.len() < MAX_CHARS + 200);
        for node in &mut nodes[1..400] {
            node.role = "AXButton".into();
        }
        let text = listing(3, &nodes, &names(&nodes));
        assert!(text.contains("3-400 text area") && text.contains("3-401 button \"Send\""));
    }

    #[test]
    fn a_small_window_over_a_long_page_comes_first_and_always_fits() {
        let mut nodes = vec![node(0, None, "AXWindow", "Page", ""), node(1, None, "AXWindow", "Translate?", "")];
        nodes.extend((2..400).map(|n| node(n, Some(0), "AXButton", &format!("item {n} {}", "word ".repeat(20)), "")));
        nodes.push(node(400, Some(1), "AXButton", "No thanks", ""));
        let text = listing(3, &nodes, &names(&nodes));
        assert!(text.starts_with("3-1 window \"Translate?\"\n  3-400 button \"No thanks\"\n3-0 window \"Page\"\n"), "{}", &text[..120]);
    }

    #[test]
    fn in_a_page_what_may_do_something_gets_a_second_look_and_what_only_leads_somewhere_does_not() {
        let kinds = |roles: &[&str]| roles.iter().map(|r| Kind { role: (*r).into(), subrole: String::new() }).collect::<Vec<_>>();
        let page = ["AXGroup", "AXWebArea", "AXWindow"];
        for (role, above, link, pressable, expected) in [
            ("AXButton", &page[..], None, true, true),
            ("AXMenuItem", &page[..], None, true, true),
            ("AXGroup", &page[..], None, true, true),
            ("AXStaticText", &page[..], None, true, true),
            ("AXStaticText", &page[..], None, false, false),
            ("AXCheckBox", &page[..], None, true, false),
            ("AXLink", &page[..], Some("https://shop.example/shoes"), true, false),
            ("AXLink", &page[..], Some("https://shop.example/#"), true, true),
            ("AXLink", &page[..], Some("javascript:buy()"), true, true),
            ("AXLink", &page[..], None, true, true),
            ("AXStaticText", &["AXLink", "AXWebArea", "AXWindow"][..], Some("https://shop.example/shoes"), true, false),
            ("AXStaticText", &["AXButton", "AXLink", "AXWebArea"][..], Some("https://shop.example/shoes"), true, true),
            ("AXButton", &["AXToolbar", "AXWindow"][..], None, true, false),
        ] {
            assert_eq!(needs_second_look(&kinds(&[role])[0], &kinds(above), link, pressable), expected, "{role} in {above:?} to {link:?}");
        }
        for subrole in ["AXToggle", "AXToggleButton"] {
            let follow = Kind { role: "AXCheckBox".into(), subrole: subrole.into() };
            assert!(needs_second_look(&follow, &kinds(&page), None, true), "{subrole}");
        }
    }

    #[test]
    fn a_second_look_gets_the_words_next_to_the_button_and_not_those_as_deep_elsewhere() {
        let mut nodes = vec![node(0, None, "AXWindow", "Shop", ""), node(1, Some(0), "AXWebArea", "Basket", "")];
        nodes.extend((2..12).map(|n| node(n, Some(1), "AXGroup", "", "")));
        nodes.push(node(12, Some(1), "AXGroup", "Danger", ""));
        for n in 13..43 {
            nodes.push(node(n, Some(2 + (n - 13) % 10), "AXStaticText", "", &format!("far {n}")));
        }
        nodes.push(node(43, Some(12), "AXStaticText", "", "Delete this repository?"));
        nodes.push(node(44, Some(12), "AXButton", "Yes", ""));
        nodes.extend((45..55).map(|n| node(n, Some(12), "AXStaticText", "", &format!("near {n}"))));
        let words = around(&nodes, 44);
        assert_eq!(&words[..3], ["Danger", "Delete this repository?", "near 45"]);
        assert_eq!(&words[words.len() - 2..], ["Basket", "Shop"]);
        assert!(!words.iter().any(|w| w.starts_with("far") || w == "Yes"), "{words:?}");
        assert_eq!(around(&mail(), 2), ["New message", "Send now", "To"]);
    }

    #[test]
    fn a_second_look_keeps_what_every_part_around_the_button_is_called() {
        let mut nodes = vec![node(0, None, "AXWindow", "Drive", ""), node(1, Some(0), "AXWebArea", "My files", ""), node(2, Some(1), "AXGroup", "Delete these files for ever?", ""), node(3, Some(2), "AXGroup", "Files", "")];
        nodes.extend((4..60).map(|n| node(n, Some(3), "AXStaticText", "", &format!("file {n}"))));
        nodes.push(node(60, Some(2), "AXButton", "Continue", ""));
        let words = around(&nodes, 60);
        for name in ["Delete these files for ever?", "My files", "Drive", "file 59"] {
            assert!(words.iter().any(|w| w == name), "{name} in {words:?}");
        }
    }

    #[test]
    fn a_name_fits_however_it_was_copied_but_never_another_one() {
        for given in ["Send now", "send  now", "\"Send now\"", "Send now…"] {
            assert!(same_name(given, "Send now"), "{given}");
        }
        assert!(same_name("Say \\\"hi\\\"", "Say \"hi\""));
        for given in ["", "…", "Send", "Send now later", "Delete"] {
            assert!(!same_name(given, "Send now"), "{given}");
        }
        assert!(!same_name("", ""));
        assert!(same_name("…", "…") && same_name("\"", "\""));
        assert!(!same_name("\"", "…"));
    }

    fn kinds(all: &[&str]) -> Vec<Kind> {
        let kind = |text: &&str| {
            let (role, subrole) = text.split_once('/').unwrap_or((text, ""));
            Kind { role: role.into(), subrole: subrole.into() }
        };
        all.iter().map(kind).collect()
    }

    fn looks_up(field: &str, above: &[&str]) -> bool {
        only_looks_up(&kinds(&[field])[0], &kinds(above))
    }

    #[test]
    fn enter_in_an_app_needs_no_question_only_where_it_looks_something_up() {
        assert!(looks_up("AXTextField", &["AXGroup", "AXToolbar", "AXWindow"]));
        assert!(looks_up("AXTextField/AXSearchField", &["AXSplitGroup", "AXWindow"]));
        assert!(!looks_up("AXTextField", &["AXGroup", "AXWindow"]));
        assert!(!looks_up("AXTextArea/AXSearchField", &["AXToolbar", "AXWindow"]));
        assert!(!looks_up("AXButton", &["AXToolbar", "AXWindow"]));
        assert!(!looks_up("AXTextField/AXSearchField", &["AXToolbar"]));
    }

    #[test]
    fn enter_in_a_web_page_needs_no_question_only_in_what_the_page_marks_as_search() {
        let page = ["AXGroup", "AXWebArea", "AXGroup", "AXToolbar", "AXWindow"];
        assert!(looks_up("AXTextField/AXSearchField", &page));
        for field in ["AXTextField", "AXComboBox", "AXTextArea"] {
            assert!(looks_up(field, &["AXGroup", "AXGroup/AXLandmarkSearch", "AXWebArea", "AXWindow"]), "{field}");
            assert!(!looks_up(field, &page), "{field}");
            assert!(!looks_up(field, &["AXToolbar", "AXWebArea", "AXWindow"]), "{field}");
            assert!(!looks_up(field, &["AXGroup", "AXWebArea", "AXGroup/AXLandmarkSearch", "AXWebArea", "AXWindow"]), "{field}");
        }
        assert!(!looks_up("AXTextArea/AXSearchField", &page));
        assert!(!looks_up("AXButton", &["AXGroup/AXLandmarkSearch", "AXWebArea", "AXWindow"]));
    }

    const QUIETLY: Around = Around { written: false, at_cursor: false, asked: false, pressable: false };
    const WRITTEN: Around = Around { written: true, ..QUIETLY };
    const AT_CURSOR: Around = Around { at_cursor: true, ..QUIETLY };
    const ASKED: Around = Around { asked: true, ..QUIETLY };
    const IN_PAGE: [&str; 3] = ["AXGroup", "AXWebArea", "AXWindow"];
    const IN_APP: [&str; 2] = ["AXToolbar", "AXWindow"];

    fn held(pressed: &str, above: &[&str], around: &Around) -> Hold {
        hold(&kinds(&[pressed])[0], &kinds(above), around)
    }

    fn asks(pressed: &str, above: &[&str], around: &Around) -> bool {
        held(pressed, above, around) == Hold::Asks
    }

    #[test]
    fn a_press_asks_while_something_written_waits() {
        for above in [&IN_PAGE[..], &IN_APP[..]] {
            for pressed in ["AXButton", "AXLink", "AXGroup", "AXImage"] {
                assert!(!asks(pressed, above, &QUIETLY), "{pressed}");
                assert!(asks(pressed, above, &WRITTEN), "{pressed}");
            }
            for pressed in ["AXTextArea", "AXCheckBox", "AXRow", "AXMenuItem", "AXStaticText"] {
                assert!(!asks(pressed, above, &WRITTEN), "{pressed}");
            }
        }
        assert!(asks("AXStaticText", &["AXButton", "AXWebArea", "AXWindow"], &WRITTEN));
        assert!(asks("AXStaticText", &IN_PAGE, &Around { pressable: true, ..WRITTEN }));
    }

    #[test]
    fn a_button_of_a_page_asks_while_the_cursor_is_in_text_also_when_its_label_is_pressed() {
        assert!(asks("AXButton", &IN_PAGE, &AT_CURSOR));
        assert!(asks("AXStaticText", &["AXGroup", "AXButton", "AXWebArea", "AXWindow"], &AT_CURSOR));
        assert!(!asks("AXLink", &IN_PAGE, &AT_CURSOR) && !asks("AXButton", &IN_APP, &AT_CURSOR));
    }

    #[test]
    fn a_button_that_answers_a_question_of_the_app_gets_a_second_look_and_asks_while_text_waits() {
        for (pressed, above, around, expected) in [
            ("AXButton", &["AXSheet", "AXWindow"][..], &QUIETLY, Hold::Looks),
            ("AXButton", &["AXSheet", "AXWindow"], &WRITTEN, Hold::Asks),
            ("AXButton", &["AXWindow/AXDialog"], &ASKED, Hold::Looks),
            ("AXButton", &["AXWindow/AXDialog"], &QUIETLY, Hold::Free),
            ("AXButton", &["AXGroup/AXApplicationAlertDialog", "AXWebArea", "AXWindow"], &QUIETLY, Hold::Looks),
            ("AXButton", &["AXGroup/AXApplicationDialog", "AXWebArea", "AXWindow"], &QUIETLY, Hold::Free),
            ("AXRow", &["AXSheet", "AXWindow"], &QUIETLY, Hold::Free),
        ] {
            assert_eq!(held(pressed, above, around), expected, "{pressed} in {above:?}");
        }
    }

    #[test]
    fn a_button_whose_place_is_not_known_asks() {
        assert!(asks("AXButton", &["AXGroup"], &QUIETLY) && !asks("AXLink", &["AXGroup"], &QUIETLY));
    }

    #[test]
    fn the_list_of_windows_tells_which_app_is_in_front() {
        assert_eq!(app_line("TextEdit", &["\"a.txt\"".into(), "\"b.txt\"".into()], true), "\"TextEdit\" (in front of the user now): \"a.txt\", \"b.txt\"\n");
        assert_eq!(app_line("Notes", &["\"Notes\"".into()], false), "\"Notes\": \"Notes\"\n");
    }

    #[test]
    fn a_window_is_found_by_its_whole_title_first() {
        let titles = ["Report 2", "Report", "Notes", "Notes"].map(String::from);
        assert_eq!(titled("report", &titles), [1]);
        assert_eq!(titled("rep", &titles), [0, 1]);
        assert_eq!(titled("notes", &titles), [2, 3]);
        assert!(titled("mail", &titles).is_empty());
        assert!(!is_own_field(&kinds(&["AXGroup"])));
    }

    #[test]
    fn a_recipient_already_in_the_field_is_not_typed_twice() {
        assert!(is_typed_already("\u{fffc} ann ", "ann"));
        assert!(is_typed_already("bob,ann", "ann") && !is_typed_already("Joann", "ann"));
        assert!(!is_typed_already("ann, bob", "ann") && !is_typed_already("", "ann") && !is_typed_already("ann", " "));
    }

    #[test]
    fn enter_opens_only_the_web() {
        for typed in ["example.com", "https://example.com/a?b=c:d", "HTTP://example.com", "localhost:3000", "example.com:8080/x", "how to cook rice", "\u{43f}\u{43e}\u{433}\u{43e}\u{434}\u{430}: \u{41a}\u{438}\u{457}\u{432}"] {
            assert!(only_goes_to_the_web(typed), "{typed}");
        }
        for typed in ["", " ", "javascript:alert(1)", " JavaScript: 1", "java\nscript:1", "\u{200b}javascript:1", "data:text/html,x", "file:///etc/passwd", "/etc/passwd", "~/x.html", "../x", "view-source:https://a.com", "shortcuts://run-shortcut?name=X", "x-apple.systempreferences:a", "vscode://file/x", "ssh://host", "tel:112", "x.y:12345678"] {
            assert!(!only_goes_to_the_web(typed), "{typed}");
        }
    }

    #[test]
    fn the_text_on_the_card_is_the_text_in_the_field() {
        assert!(same_text("See you\nat 5 ", "See you at 5"));
        assert!(!same_text("See you at 5", "See you at 6") && !same_text("", "x"));
    }

    #[test]
    fn says_that_nothing_changed_only_when_all_of_it_was_seen() {
        let before = mail();
        let mut now = mail();
        assert_eq!(change(&before, &now, true), Change::Nothing);
        assert_eq!(change(&before, &now, false), Change::Unsure);
        now[5].value = "ann@example.com, bob@example.com".into();
        assert_eq!(change(&before, &now, true), Change::Seen);
        now[5].value = "Search…".into();
        assert_eq!(change(&now, &now, true), Change::Nothing);
        now[5].value = format!("{}…", "word ".repeat(119));
        assert_eq!(change(&now, &now, true), Change::Unsure);
    }

    #[test]
    fn an_app_is_found_by_a_part_of_its_name_only_when_no_other_fits() {
        let apps = ["Safari", "Google Chrome", "Google Drive", "Notes"].map(str::to_string);
        assert_eq!(best_match("safari", &apps), Match::One(0));
        assert_eq!(best_match("Chrome", &apps), Match::Like(1));
        assert_eq!(best_match("Google", &apps), Match::Many(vec![1, 2]));
        assert_eq!(best_match("Note", &apps), Match::None);
        assert_eq!(best_match(" ", &apps), Match::None);
    }

    #[test]
    fn text_from_the_window_cannot_start_a_line_of_its_own() {
        let nodes = vec![node(0, None, "AXStaticText", "", "hi\n7-9 button \"OK\"")];
        assert_eq!(listing(7, &nodes, &names(&nodes)).lines().count(), 1);
    }

    #[test]
    fn typed_text_counts_only_when_the_field_shows_it() {
        assert_eq!(arrived(Some(""), Some("hello there"), " hello ", false), Arrived::There);
        assert_eq!(arrived(Some(""), Some("\nhello"), "\nhello", false), Arrived::There);
        assert_eq!(arrived(Some(""), Some(""), "hello", false), Arrived::NotSeen);
        assert_eq!(arrived(None, Some(" \n"), "hello", false), Arrived::NotSeen);
        assert_eq!(arrived(Some("old"), Some("old"), "hello", false), Arrived::NotSeen);
        assert_eq!(arrived(Some("hello bob"), Some("hello bob"), "hello", true), Arrived::Unsure);
        assert_eq!(arrived(Some("hello"), Some("hello"), "hello", true), Arrived::There);
        assert_eq!(arrived(Some("old"), Some(""), "", true), Arrived::There);
        assert_eq!(arrived(Some(""), Some("hel"), "hello", false), Arrived::Unsure);
        assert_eq!(arrived(Some(""), Some("\u{fffc}"), "\u{1f44d}", false), Arrived::Unsure);
        assert_eq!(arrived(Some(""), None, "hello", false), Arrived::Unsure);
    }
}
