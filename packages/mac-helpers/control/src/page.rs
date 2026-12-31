use std::collections::HashMap;

use mac_windows::geometry::Rect;
use mac_windows::window::{takes_text, Kind, Node};

const SAME_PLACE: f64 = 12.0;
const NEW_PAGE_SHARE: usize = 5;
const HOLDS_A_CHOICE: [&str; 4] = ["AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXSlider"];
const LEADS: [&str; 6] = ["AXLink", "AXRow", "AXCell", "AXTabGroup", "AXMenu", "AXMenuBar"];
const GONE_BY_A_BUTTON: usize = 1;
const OPENS_OVER: [&str; 8] = ["AXMenu", "AXList", "AXSheet", "AXPopover", "AXDialog", "AXSystemDialog", "AXApplicationDialog", "AXApplicationAlertDialog"];

#[derive(Clone, Debug, PartialEq)]
pub enum Step {
    Typed,
    Set,
    Pressed,
    Leads,
}

pub fn step_of(pressed: &Kind, above: &[Kind]) -> Step {
    let around = || std::iter::once(pressed).chain(above).take_while(|k| !["AXWebArea", "AXWindow"].contains(&k.role.as_str()));
    match pressed.role.as_str() {
        "AXCheckBox" => Step::Set,
        "AXRadioButton" if pressed.subrole != "AXTabButton" => Step::Set,
        "AXButton" if !around().any(|k| LEADS.contains(&k.role.as_str())) => Step::Pressed,
        _ => Step::Leads,
    }
}

type Part<'a> = (&'a str, &'a str, &'a str);

fn is_set_by_the_user(node: &Node) -> bool {
    takes_text(&node.role) || HOLDS_A_CHOICE.contains(&node.role.as_str())
}

fn is_inside_a_field(nodes: &[Node], node: &Node) -> bool {
    std::iter::successors(node.parent, |p| nodes[*p].parent).any(|p| takes_text(&nodes[p].role))
}

fn parts(nodes: &[Node]) -> HashMap<Part<'_>, usize> {
    let mut found = HashMap::new();
    for node in nodes.iter().filter(|node| !is_inside_a_field(nodes, node)) {
        let value = if is_set_by_the_user(node) { "" } else { node.value.as_str() };
        if is_set_by_the_user(node) || !(node.label.is_empty() && value.is_empty()) {
            *found.entry((node.role.as_str(), node.label.as_str(), value)).or_default() += 1;
        }
    }
    found
}

fn missing(from: &HashMap<Part<'_>, usize>, there: &HashMap<Part<'_>, usize>) -> usize {
    there.iter().map(|(part, times)| times.saturating_sub(from.get(part).copied().unwrap_or(0))).sum()
}

fn opened_over(nodes: &[Node]) -> usize {
    nodes.iter().filter(|n| OPENS_OVER.contains(&n.role.as_str())).count()
}

fn is_same_page(seen: &[Node], now: &[Node]) -> bool {
    let (before, after) = (parts(seen), parts(now));
    let whole: usize = before.values().sum();
    let small = |changed: usize| changed * NEW_PAGE_SHARE < whole;
    opened_over(now) <= opened_over(seen) && small(missing(&after, &before)) && small(missing(&before, &after))
}

pub fn differs(before: &[Node], now: &[Node]) -> bool {
    let marks = |node: &Node| node.marks.iter().filter(|m| **m != "focused").copied().collect::<Vec<_>>();
    let same = |a: &Node, b: &Node| a.role == b.role && a.label == b.label && a.value == b.value && marks(a) == marks(b);
    before.len() != now.len() || !before.iter().zip(now).all(|(a, b)| same(a, b))
}

pub fn goes_on(step: &Step, seen: &[Node], before: Option<&[Node]>, now: &[Node]) -> bool {
    let as_expected = match step {
        Step::Typed | Step::Set => true,
        Step::Pressed => before.is_some_and(|before| differs(before, now) && missing(&parts(now), &parts(before)) <= GONE_BY_A_BUTTON),
        Step::Leads => false,
    };
    as_expected && is_same_page(seen, now)
}

pub fn is_where_it_was(role: &str, before: &Rect, now: &Rect) -> bool {
    let near = |a: f64, b: f64| (a - b).abs() <= SAME_PLACE;
    let grew = near(before.x, now.x) && near(before.w, now.w) && (near(before.y, now.y) || near(before.y + before.h, now.y + now.h));
    before.close_to(now, SAME_PLACE) || (takes_text(role) && grew)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node(nodes: &mut Vec<Node>, parent: usize, role: &str, label: &str, value: &str) -> usize {
        let n = nodes.len();
        nodes.push(Node { n, parent: (n > 0).then_some(parent), role: role.into(), label: label.into(), value: value.into(), rect: Rect { x: 0.0, y: 0.0, w: 10.0, h: 10.0 }, marks: vec![] });
        n
    }

    fn chat(with: &str, lines: std::ops::Range<usize>, typed: &str) -> Vec<Node> {
        let mut nodes = Vec::new();
        node(&mut nodes, 0, "AXWindow", "Chats", "");
        for person in ["Ann", "Bob", "Work"] {
            node(&mut nodes, 0, "AXRow", person, "");
        }
        node(&mut nodes, 0, "AXHeading", with, "");
        for n in lines {
            node(&mut nodes, 0, "AXStaticText", "", &format!("{with} wrote {n}"));
        }
        let field = node(&mut nodes, 0, "AXTextArea", "Message", typed);
        for line in typed.split('\n').filter(|l| !l.is_empty()) {
            node(&mut nodes, field, "paragraph", "", line);
        }
        node(&mut nodes, 0, "AXButton", "Send", "");
        nodes
    }

    #[test]
    fn a_page_stays_the_same_while_a_text_is_typed_and_a_message_comes_in() {
        let seen = chat("Ann", 0..20, "");
        assert!(is_same_page(&seen, &seen));
        assert!(is_same_page(&seen, &chat("Ann", 0..20, "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine")));
        assert!(is_same_page(&seen, &chat("Ann", 0..22, "")));
        assert!(is_same_page(&seen, &chat("Ann", 2..22, "")));
    }

    #[test]
    fn another_chat_is_another_page() {
        assert!(!is_same_page(&chat("Ann", 0..20, ""), &chat("Bob", 0..20, "")));
        assert!(!is_same_page(&chat("Ann", 0..20, ""), &chat("Bob", 0..0, "")));
        assert!(!is_same_page(&chat("Ann", 0..0, ""), &chat("Ann", 0..20, "")));
        assert!(!is_same_page(&[], &[]));
    }

    #[test]
    fn a_fifth_that_is_gone_or_new_is_another_page() {
        let list = |from: usize, to: usize| {
            let mut nodes = Vec::new();
            for n in from..to {
                node(&mut nodes, 0, "AXButton", &format!("Item {n}"), "");
            }
            nodes
        };
        for (now, expected) in [(list(0, 11), true), (list(0, 12), false), (list(1, 10), true), (list(2, 10), false)] {
            assert_eq!(is_same_page(&list(0, 10), &now), expected, "{} parts", now.len());
        }
    }

    #[test]
    fn whatever_opens_over_the_page_makes_it_another_one() {
        for role in OPENS_OVER {
            let seen = chat("Ann", 0..40, "");
            let mut now = seen.clone();
            let over = node(&mut now, 0, role, "", "");
            assert!(!is_same_page(&seen, &now), "{role}");
            node(&mut now, over, "AXMenuItem", "Photo", "");
            assert!(is_same_page(&now, &now), "{role}");
        }
    }

    #[test]
    fn a_form_stays_the_same_page_however_many_fields_are_filled() {
        let form = |text: &str, choice: &str| {
            let mut nodes = Vec::new();
            for name in ["Name", "Street", "City", "Phone"] {
                node(&mut nodes, 0, "AXTextField", name, text);
            }
            node(&mut nodes, 0, "AXCheckBox", "Gift wrap", choice);
            nodes
        };
        assert!(is_same_page(&form("", "0"), &form("x", "1")));
        assert!(differs(&form("", "0"), &form("", "1")));
    }

    #[test]
    fn a_press_that_only_moved_the_cursor_has_done_nothing_yet() {
        let before = chat("Ann", 0..3, "");
        let mut now = before.clone();
        now[1].marks = vec!["focused"];
        assert!(!differs(&before, &now));
        now[1].marks = vec!["selected", "focused"];
        assert!(differs(&before, &now));
        assert!(differs(&before, &chat("Ann", 0..4, "")));
    }

    #[test]
    fn a_short_chat_beside_a_long_list_is_still_seen_as_another_page() {
        let window = |with: &str| {
            let mut nodes = chat(with, 0..3, "");
            for n in 0..100 {
                node(&mut nodes, 0, "AXRow", &format!("Person {n}"), "");
            }
            nodes
        };
        let (ann, bob) = (window("Ann"), window("Bob"));
        assert!(is_same_page(&ann, &bob));
        assert!(!goes_on(&Step::Pressed, &ann, Some(&ann), &bob));
        assert!(!goes_on(&Step::Leads, &ann, Some(&ann), &bob));
        assert!(goes_on(&Step::Typed, &ann, None, &ann) && !goes_on(&Step::Pressed, &ann, None, &ann));
    }

    #[test]
    fn a_button_that_changes_one_number_lets_the_plan_go_on() {
        let basket = |count: &str| {
            let mut nodes = chat("Shop", 0..10, "");
            node(&mut nodes, 0, "AXStaticText", "", count);
            nodes
        };
        assert!(goes_on(&Step::Pressed, &basket("1"), Some(&basket("1")), &basket("2")));
        assert!(!goes_on(&Step::Pressed, &basket("1"), Some(&basket("2")), &basket("2")));
    }

    #[test]
    fn only_a_choice_or_a_plain_button_may_leave_the_page_as_it_is() {
        let kind = |text: &str| {
            let (role, subrole) = text.split_once('/').unwrap_or((text, ""));
            Kind { role: role.into(), subrole: subrole.into() }
        };
        for (pressed, above, expected) in [
            ("AXCheckBox", &["AXGroup", "AXWebArea", "AXWindow"][..], Step::Set),
            ("AXRadioButton", &["AXWindow"], Step::Set),
            ("AXRadioButton/AXTabButton", &["AXTabGroup", "AXWindow"], Step::Leads),
            ("AXButton", &["AXGroup", "AXWebArea", "AXTabGroup", "AXWindow"], Step::Pressed),
            ("AXButton", &["AXRow", "AXWindow"], Step::Leads),
            ("AXLink", &["AXWebArea", "AXWindow"], Step::Leads),
            ("AXStaticText", &["AXButton", "AXWindow"], Step::Leads),
            ("AXPopUpButton", &["AXWindow"], Step::Leads),
            ("AXMenuItem", &["AXMenu", "AXWindow"], Step::Leads),
        ] {
            assert_eq!(step_of(&kind(pressed), &above.iter().map(|k| kind(k)).collect::<Vec<_>>()), expected, "{pressed} in {above:?}");
        }
    }

    #[test]
    fn a_field_may_grow_with_its_text_but_nothing_else_may_move() {
        let at = |y: f64, h: f64| Rect { x: 10.0, y, w: 300.0, h };
        for (role, now, expected) in [
            ("AXTextArea", at(640.0, 60.0), true),
            ("AXTextArea", at(660.0, 80.0), true),
            ("AXTextArea", at(500.0, 40.0), false),
            ("AXButton", at(665.0, 40.0), true),
            ("AXButton", at(620.0, 80.0), false),
        ] {
            assert_eq!(is_where_it_was(role, &at(660.0, 40.0), &now), expected, "{role} {now:?}");
        }
    }
}
