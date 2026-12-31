use std::collections::HashMap;

use mac_windows::geometry::Rect;
use mac_windows::window::{takes_text, Kind, Node};

const SAME_PLACE: f64 = 12.0;
const NEW_PAGE_SHARE: usize = 5;
const FEW: usize = 2;
const DIGITS_OF_A_COUNT: usize = 4;
const HOLDS_A_CHOICE: [&str; 4] = ["AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXSlider"];
const LEADS: [&str; 6] = ["AXLink", "AXRow", "AXCell", "AXTabGroup", "AXMenu", "AXMenuBar"];
const HOLDS_ITEMS: [&str; 3] = ["AXRow", "AXCell", "AXList"];
const OPENS_OVER: [&str; 8] = ["AXMenu", "AXList", "AXSheet", "AXPopover", "AXDialog", "AXSystemDialog", "AXApplicationDialog", "AXApplicationAlertDialog"];
const IS_LOADING: [&str; 2] = ["AXProgressIndicator", "AXBusyIndicator"];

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
type Parts<'a> = HashMap<Part<'a>, usize>;

fn counted<'a>(parts: impl Iterator<Item = Part<'a>>) -> Parts<'a> {
    let mut found = HashMap::new();
    for part in parts {
        *found.entry(part).or_default() += 1;
    }
    found
}

fn missing<'a>(from: &Parts<'_>, there: &Parts<'a>) -> Vec<(Part<'a>, usize)> {
    there.iter().map(|(part, times)| (*part, times.saturating_sub(from.get(part).copied().unwrap_or(0)))).filter(|(_, times)| *times > 0).collect()
}

fn many(parts: &[(Part<'_>, usize)]) -> usize {
    parts.iter().map(|(_, times)| times).sum()
}

fn holds_a_choice(node: &Node) -> bool {
    HOLDS_A_CHOICE.contains(&node.role.as_str())
}

fn is_inside(nodes: &[Node], node: &Node, wanted: impl Fn(&str) -> bool) -> bool {
    std::iter::successors(node.parent, |p| nodes[*p].parent).any(|p| wanted(&nodes[p].role))
}

fn parts(nodes: &[Node], in_items: bool) -> Parts<'_> {
    let is_item = |node: &Node| HOLDS_ITEMS.contains(&node.role.as_str()) || is_inside(nodes, node, |role| HOLDS_ITEMS.contains(&role));
    counted(nodes.iter().filter(|node| !is_inside(nodes, node, takes_text) && is_item(node) == in_items).filter_map(|node| {
        let by_hand = takes_text(&node.role) || holds_a_choice(node);
        let value = if by_hand || IS_LOADING.contains(&node.role.as_str()) { "" } else { node.value.as_str() };
        (by_hand || !(node.label.is_empty() && value.is_empty())).then_some((node.role.as_str(), node.label.as_str(), value))
    }))
}

fn text_of<'a>(nodes: &'a [Node], node: &'a Node) -> &'a str {
    let own = |node: &'a Node| if node.label.is_empty() { node.value.as_str() } else { node.label.as_str() };
    let inside = |other: &Node| std::iter::successors(other.parent, |p| nodes[*p].parent).any(|p| p == node.n);
    std::iter::once(node).chain(nodes.iter().filter(|other| inside(other))).map(own).find(|text| !text.is_empty()).unwrap_or("")
}

fn what_tells_it_apart(nodes: &[Node]) -> Parts<'_> {
    counted(nodes.iter().filter_map(|node| {
        let role = node.role.as_str();
        if role == "AXHeading" {
            Some((role, text_of(nodes, node), "heading"))
        } else if OPENS_OVER.contains(&role) {
            Some((role, node.label.as_str(), if nodes.iter().any(|child| child.parent == Some(node.n)) { "filled" } else { "empty" }))
        } else if IS_LOADING.contains(&role) {
            Some((role, "", "loading"))
        } else if node.marks.contains(&"selected") && !holds_a_choice(node) {
            Some((role, text_of(nodes, node), "selected"))
        } else {
            None
        }
    }))
}

fn is_a_count((_, label, value): &Part<'_>) -> bool {
    let text = if value.is_empty() { label } else { value };
    let digits = text.chars().filter(char::is_ascii_digit).count();
    (1..=DIGITS_OF_A_COUNT).contains(&digits) && text.chars().all(|c| c.is_ascii_digit() || " :.,()".contains(c))
}

fn is_same_page(seen: &[Node], now: &[Node]) -> bool {
    let compared = |in_items: bool| {
        let (before, after) = (parts(seen, in_items), parts(now, in_items));
        let gone = missing(&after, &before);
        let lost = many(&gone.iter().filter(|(part, _)| !is_a_count(part)).copied().collect::<Vec<_>>());
        (before.values().sum::<usize>(), many(&gone), lost, many(&missing(&before, &after)))
    };
    let (page, items) = (compared(false), compared(true));
    let small = |changed: usize| changed * NEW_PAGE_SHARE < page.0 + items.0;
    what_tells_it_apart(seen) == what_tells_it_apart(now) && page.2 == 0 && items.2 <= FEW && small(page.1 + items.1) && small(page.3 + items.3)
}

fn differs_by_hand(before: &[Node], now: &[Node], which: impl Fn(&Node) -> bool) -> usize {
    let values = |nodes| counted(<[Node]>::iter(nodes).filter(|n| which(n)).map(|n| (n.role.as_str(), n.label.as_str(), n.value.as_str())));
    many(&missing(&values(before), &values(now))).max(many(&missing(&values(now), &values(before))))
}

fn turned_off(nodes: &[Node]) -> Parts<'_> {
    counted(nodes.iter().filter(|n| n.marks.contains(&"disabled")).map(|n| (n.role.as_str(), n.label.as_str(), "")))
}

pub fn differs(before: &[Node], now: &[Node]) -> bool {
    let marks = |node: &Node| node.marks.iter().filter(|m| **m != "focused").copied().collect::<Vec<_>>();
    let same = |a: &Node, b: &Node| a.role == b.role && a.label == b.label && a.value == b.value && marks(a) == marks(b);
    before.len() != now.len() || !before.iter().zip(now).all(|(a, b)| same(a, b))
}

pub fn may_begin(seen: &[Node], left: &[Node], now: &[Node]) -> bool {
    is_same_page(seen, now) && is_same_page(left, now) && differs_by_hand(left, now, |n| takes_text(&n.role) || holds_a_choice(n)) == 0
}

pub fn goes_on(step: &Step, seen: &[Node], before: &[Node], now: &[Node]) -> bool {
    let texts = differs_by_hand(before, now, |n| takes_text(&n.role));
    let choices = differs_by_hand(before, now, holds_a_choice);
    let as_expected = match step {
        Step::Typed => texts <= 1 && choices == 0,
        Step::Set => texts == 0,
        Step::Pressed => texts == 0 && choices == 0 && differs(before, now),
        Step::Leads => false,
    };
    let few_new_items = many(&missing(&parts(before, true), &parts(now, true))) <= FEW;
    let none_turned_off = missing(&turned_off(before), &turned_off(now)).is_empty();
    as_expected && few_new_items && none_turned_off && is_same_page(seen, now) && is_same_page(before, now)
}

pub fn same_part<'a>(seen: &Node, now: &'a [Node]) -> Option<&'a Node> {
    let mut found = now.iter().filter(|n| n.role == seen.role && n.label == seen.label && is_where_it_was(&seen.role, &seen.rect, &n.rect));
    found.next().filter(|_| found.next().is_none())
}

fn is_where_it_was(role: &str, before: &Rect, now: &Rect) -> bool {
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
        let messages = node(&mut nodes, 0, "AXList", "Messages", "");
        for n in lines {
            node(&mut nodes, messages, "AXStaticText", "", &format!("{with} wrote {n}"));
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
        assert!(!is_same_page(&seen, &chat("Ann", 3..23, "")));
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
            node(&mut nodes, 0, "AXList", "", "");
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

    const STAYING: [Step; 3] = [Step::Typed, Step::Set, Step::Pressed];

    fn beside_a_long_list(name: (&str, &str), with: &str, selected: usize) -> Vec<Node> {
        let mut nodes = Vec::new();
        node(&mut nodes, 0, "AXWindow", "Chats", "");
        for n in 0..100 {
            let row = node(&mut nodes, 0, "AXRow", "", "");
            node(&mut nodes, row, "AXStaticText", "", &format!("Person {n}"));
            if n == selected {
                nodes[row].marks = vec!["selected"];
            }
        }
        node(&mut nodes, 0, name.0, name.1, "");
        node(&mut nodes, 0, "AXTextArea", "Message", "");
        let list = node(&mut nodes, 0, "AXList", "", "");
        node(&mut nodes, list, "AXStaticText", "", with);
        nodes
    }

    #[test]
    fn a_short_chat_beside_a_long_list_is_still_seen_as_another_page() {
        let ann = beside_a_long_list(("AXHeading", "Ann"), "Hello", 1);
        assert!(may_begin(&ann, &ann, &ann) && goes_on(&Step::Typed, &ann, &ann, &ann));
        for other in [beside_a_long_list(("AXHeading", "Bob"), "Hello", 1), beside_a_long_list(("AXHeading", "Ann"), "Hello", 2)] {
            assert!(!may_begin(&ann, &ann, &other));
            assert!(!goes_on(&Step::Leads, &ann, &ann, &other));
            for step in STAYING {
                assert!(!goes_on(&step, &ann, &ann, &other), "{step:?}");
            }
        }
        let plain = |name| beside_a_long_list(("AXStaticText", name), "Hello", 200);
        for step in STAYING {
            assert!(!goes_on(&step, &plain("Ann"), &plain("Ann"), &plain("Bob")), "{step:?}");
        }
    }

    #[test]
    fn a_step_does_not_begin_on_a_page_that_changed_since_the_last_one() {
        let (ann, bob) = (chat("Ann", 0..20, ""), chat("Bob", 0..20, ""));
        let typed = chat("Ann", 0..20, "I come at 5");
        assert!(may_begin(&ann, &ann, &chat("Ann", 0..21, "")));
        assert!(may_begin(&ann, &typed, &typed));
        assert!(!may_begin(&ann, &ann, &bob));
        assert!(!may_begin(&ann, &typed, &chat("Ann", 0..20, "I come at 6")));
        assert!(!goes_on(&Step::Pressed, &ann, &bob, &chat("Bob", 0..21, "")));
    }

    #[test]
    fn a_button_that_changes_one_number_lets_the_plan_go_on() {
        let basket = |count: &str| {
            let mut nodes = chat("Shop", 0..10, "");
            node(&mut nodes, 0, "AXStaticText", "", count);
            nodes
        };
        assert!(goes_on(&Step::Pressed, &basket("1"), &basket("1"), &basket("2")));
        assert!(!goes_on(&Step::Pressed, &basket("1"), &basket("2"), &basket("2")));
        assert!(!goes_on(&Step::Pressed, &basket("Day 1"), &basket("Day 1"), &basket("Day 2")));
        assert!(!goes_on(&Step::Pressed, &basket("050 123 4567"), &basket("050 123 4567"), &basket("050 123 4568")));
    }

    #[test]
    fn a_button_that_fills_the_fields_with_another_record_does_not() {
        let record = |name: &str, plan: &str, note: &str| {
            let mut nodes = chat("People", 0..10, note);
            node(&mut nodes, 0, "AXTextField", "Name", name);
            node(&mut nodes, 0, "AXPopUpButton", "Plan", plan);
            node(&mut nodes, 0, "AXStaticText", "", "1");
            nodes
        };
        let ann = record("Ann", "Free", "");
        for step in [Step::Pressed, Step::Set] {
            assert!(!goes_on(&step, &ann, &ann, &record("Bob", "Free", "")), "{step:?}");
        }
        assert!(!goes_on(&Step::Pressed, &ann, &ann, &record("Ann", "Paid", "")));
        assert!(!goes_on(&Step::Typed, &ann, &ann, &record("Ann", "Paid", "")));
        assert!(!goes_on(&Step::Typed, &ann, &ann, &record("Bob", "Free", "x")));
        assert!(goes_on(&Step::Typed, &ann, &ann, &record("Bob", "Free", "")));
        assert!(goes_on(&Step::Set, &ann, &ann, &record("Ann", "Paid", "")));
    }

    #[test]
    fn a_page_that_is_loading_is_not_yet_the_same() {
        let before = chat("Step 1", 0..20, "");
        let mut off = before.clone();
        off.last_mut().expect("a button").marks = vec!["disabled"];
        let mut busy = before.clone();
        node(&mut busy, 0, "AXProgressIndicator", "", "");
        for step in STAYING {
            assert!(!goes_on(&step, &before, &before, &off), "{step:?}");
            assert!(!goes_on(&step, &before, &before, &busy), "{step:?}");
            assert!(goes_on(&step, &before, &off, &before), "{step:?}");
        }
    }

    #[test]
    fn another_dialog_or_a_list_that_fills_is_seen() {
        let with = |role: &str, label: &str, items: usize| {
            let mut nodes = chat("Ann", 0..40, "");
            let over = node(&mut nodes, 0, role, label, "");
            for n in 0..items {
                node(&mut nodes, over, "AXStaticText", "", &format!("Name {n}"));
            }
            nodes
        };
        assert!(!is_same_page(&with("AXSheet", "Save", 0), &with("AXSheet", "Delete all?", 0)));
        assert!(!is_same_page(&with("AXSheet", "Save", 0), &with("AXDialog", "Save", 0)));
        assert!(!is_same_page(&with("AXList", "", 0), &with("AXList", "", 3)));
        let (few, more) = (with("AXList", "", 1), with("AXList", "", 4));
        assert!(!goes_on(&Step::Typed, &few, &few, &more));
        assert!(goes_on(&Step::Typed, &few, &few, &with("AXList", "", 2)));
    }

    #[test]
    fn a_part_is_found_again_by_its_kind_name_and_place() {
        let seen = chat("Ann", 0..3, "");
        let send = seen.last().expect("a button");
        assert_eq!(same_part(send, &seen).map(|n| n.n), Some(send.n));
        for change in [|n: &mut Node| n.role = "AXLink".into(), |n: &mut Node| n.label = "Call".into(), |n: &mut Node| n.rect.y = 40.0] {
            let mut now = seen.clone();
            change(now.last_mut().expect("a button"));
            assert!(same_part(send, &now).is_none());
        }
        let mut twice = seen.clone();
        node(&mut twice, 0, "AXButton", "Send", "");
        assert!(same_part(send, &twice).is_none());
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
