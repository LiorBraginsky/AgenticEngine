use std::collections::HashMap;
use std::time::Duration;

use mac_windows::geometry::{without_count, Rect};
use mac_windows::window::{takes_text, Kind, Node};

const SAME_PLACE: f64 = 12.0;
const NEW_PAGE_SHARE: usize = 5;
const FEW: usize = 2;
const LONG_ENOUGH: usize = 10;
const COUNTS: usize = 1;
const DIGITS_OF_A_COUNT: usize = 4;
const HOLDS_A_CHOICE: [&str; 4] = ["AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXSlider"];
const NAMED_BY_THE_TITLE: [&str; 2] = ["AXWindow", "AXWebArea"];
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

pub struct Pauses {
    pub between_looks: Duration,
    pub quiet_for: Duration,
}

pub fn pauses_after(step: &Step) -> Pauses {
    match step {
        Step::Typed => Pauses { between_looks: Duration::from_millis(60), quiet_for: Duration::from_millis(120) },
        Step::Set | Step::Pressed | Step::Leads => Pauses { between_looks: Duration::from_millis(250), quiet_for: Duration::from_millis(250) },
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
        let label = if NAMED_BY_THE_TITLE.contains(&node.role.as_str()) { without_count(&node.label) } else { node.label.as_str() };
        (by_hand || !(label.is_empty() && value.is_empty())).then_some((node.role.as_str(), label, value))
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

fn swapped_beside_the_text<'a>(before: &'a [Node], now: &'a [Node]) -> [Option<Part<'a>>; 2] {
    let (old, new) = (parts(before, false), parts(now, false));
    let part = |n: &'a Node| (n.role.as_str(), n.label.as_str(), n.value.as_str());
    let is_gone = |n: &&'a Node| old.contains_key(&part(n)) && !new.contains_key(&part(n));
    let took_its_place = |n: &Node| now.iter().any(|m| m.role == n.role && m.rect.close_to(&n.rect, SAME_PLACE) && new.contains_key(&part(m)) && !old.contains_key(&part(m)));
    let lies_in = |n: &Node, field: &Node| {
        let (x, y) = (n.rect.x + n.rect.w / 2.0, n.rect.y + n.rect.h / 2.0);
        (field.rect.x..=field.rect.x + field.rect.w).contains(&x) && (field.rect.y..=field.rect.y + field.rect.h).contains(&y)
    };
    let is_beside_a_field = |n: &Node| now.iter().any(|field| takes_text(&field.role) && n.rect.y < field.rect.y + field.rect.h && field.rect.y < n.rect.y + n.rect.h);
    let is_a_hint = |n: &Node| before.iter().any(|field| takes_text(&field.role) && content(before, field).is_empty() && lies_in(n, field) && now.iter().any(|m| is_same_part(field, m) && !content(now, m).is_empty()));
    [
        before.iter().filter(is_gone).find(|n| n.role == "AXButton" && is_beside_a_field(n) && took_its_place(n)).map(part),
        before.iter().filter(is_gone).find(|n| n.role == "AXStaticText" && is_a_hint(n)).map(part),
    ]
}

fn is_same_page(seen: &[Node], now: &[Node], typed: bool) -> bool {
    let excused = if typed { swapped_beside_the_text(seen, now) } else { [None, None] };
    let compared = |in_items: bool| {
        let (before, after) = (parts(seen, in_items), parts(now, in_items));
        let gone = missing(&after, &before);
        let (counts, others): (Vec<_>, Vec<_>) = gone.iter().copied().partition(|(part, _)| is_a_count(part));
        let lost = others.into_iter().filter(|(part, times)| in_items || *times > 1 || !excused.contains(&Some(*part))).collect::<Vec<_>>();
        (before.values().sum::<usize>(), many(&gone), many(&lost), many(&counts), many(&missing(&before, &after)))
    };
    let (page, items) = (compared(false), compared(true));
    let small = |changed: usize| changed * NEW_PAGE_SHARE < page.0 + items.0;
    what_tells_it_apart(seen) == what_tells_it_apart(now) && page.2 == 0 && page.3 <= COUNTS && items.2 <= FEW && small(page.1 + items.1) && small(page.4 + items.4)
}

fn few_are_new(before: &[Node], now: &[Node]) -> bool {
    [false, true].into_iter().all(|in_items| many(&missing(&parts(before, in_items), &parts(now, in_items))) <= FEW)
}

fn content(nodes: &[Node], field: &Node) -> String {
    let inside = |other: &&Node| std::iter::successors(other.parent, |p| nodes[*p].parent).any(|p| p == field.n);
    let texts = nodes.iter().filter(inside).flat_map(|n| [n.label.as_str(), n.value.as_str()]);
    std::iter::once(field.value.as_str()).chain(texts).filter(|text| !text.is_empty()).collect::<Vec<_>>().join("\n")
}

pub fn has_no_text(nodes: &[Node], field: usize) -> bool {
    content(nodes, &nodes[field]).trim().is_empty()
}

fn differs_by_hand(before: &[Node], now: &[Node], which: impl Fn(&Node) -> bool) -> bool {
    let values = |nodes: &[Node]| {
        let mut found: Vec<_> = nodes.iter().filter(|n| which(n)).map(|n| (n.role.clone(), n.label.clone(), content(nodes, n))).collect();
        found.sort();
        found
    };
    values(before) != values(now)
}

fn is_left_as_it_was(node: &Node) -> bool {
    takes_text(&node.role) || (holds_a_choice(node) && node.role != "AXSlider")
}

fn is_same_part(a: &Node, b: &Node) -> bool {
    a.role == b.role && a.label == b.label && is_where_it_was(&a.role, &a.rect, &b.rect)
}

fn turned_off(nodes: &[Node]) -> Parts<'_> {
    counted(nodes.iter().filter(|n| n.marks.contains(&"disabled")).map(|n| (n.role.as_str(), n.label.as_str(), "")))
}

pub fn differs(before: &[Node], now: &[Node]) -> bool {
    let marks = |node: &Node| node.marks.iter().filter(|m| **m != "focused").copied().collect::<Vec<_>>();
    let same = |a: &Node, b: &Node| a.role == b.role && a.label == b.label && (a.value == b.value || a.role == "AXSlider") && marks(a) == marks(b);
    before.len() != now.len() || !before.iter().zip(now).all(|(a, b)| same(a, b))
}

pub fn may_begin(seen: &[Node], left: &[Node], now: &[Node]) -> bool {
    is_same_page(seen, now, true) && is_same_page(left, now, false) && few_are_new(left, now) && !differs_by_hand(left, now, is_left_as_it_was)
}

pub fn goes_on(step: &Step, target: &Node, seen: &[Node], before: &[Node], now: &[Node]) -> bool {
    let is_changed_by_the_step = |n: &Node| match step {
        Step::Typed => is_same_part(target, n),
        Step::Set => is_same_part(target, n) || (target.role == "AXRadioButton" && n.role == target.role),
        Step::Pressed | Step::Leads => false,
    };
    let only_the_step = !differs_by_hand(before, now, |n| is_left_as_it_was(n) && !is_changed_by_the_step(n));
    let as_expected = match step {
        Step::Typed | Step::Set => true,
        Step::Pressed => differs(before, now),
        Step::Leads => false,
    };
    let none_turned_off = missing(&turned_off(before), &turned_off(now)).is_empty();
    as_expected && only_the_step && none_turned_off && few_are_new(before, now) && is_same_page(seen, now, true) && is_same_page(before, now, *step == Step::Typed)
}

fn item_around(nodes: &[Node], node: &Node) -> Option<Vec<String>> {
    let above: Vec<&Node> = std::iter::successors(Some(node), |n| n.parent.map(|p| &nodes[p])).collect();
    let role = |wanted: &str| above.iter().find(|n| n.role == wanted).copied();
    let in_a_list = || above.windows(2).find(|pair| pair[1].role == "AXList").map(|pair| pair[0]);
    let item = role("AXRow").or_else(in_a_list).or_else(|| role("AXCell"))?;
    let is_in_it = |other: &Node| std::iter::successors(Some(other.n), |p| nodes[*p].parent).any(|p| p == item.n);
    let shown = nodes.iter().filter(|n| is_in_it(n) && !takes_text(&n.role) && !holds_a_choice(n) && !is_inside(nodes, n, takes_text));
    Some(shown.flat_map(|n| [n.label.clone(), n.value.clone()]).filter(|text| !text.is_empty()).collect())
}

pub fn same_part<'a>(seen: &[Node], part: &Node, now: &'a [Node]) -> Option<&'a Node> {
    let mut found = now.iter().filter(|n| is_same_part(part, n));
    let one = found.next().filter(|_| found.next().is_none())?;
    (item_around(seen, part) == item_around(now, one)).then_some(one)
}

fn says(line: &str, text: &str) -> bool {
    let is_apart = |c: Option<char>| !c.is_some_and(char::is_alphanumeric);
    let is_whole = |(at, found): (usize, &str)| is_apart(line[..at].chars().next_back()) && is_apart(line[at + found.len()..].chars().next());
    line == text || (text.chars().count() >= LONG_ENOUGH && line.match_indices(text).any(is_whole))
}

pub fn went_out(before: &[Node], field: usize, now: &[Node]) -> bool {
    let flat = |text: &str| text.split_whitespace().collect::<Vec<_>>().join(" ");
    let field = &before[field];
    let held = |nodes: &[Node], field: &Node| flat(&if field.value.is_empty() { content(nodes, field) } else { field.value.clone() });
    let text = held(before, field);
    let shown = |nodes: &[Node]| {
        let outside = nodes.iter().filter(|n| !takes_text(&n.role) && !is_inside(nodes, n, takes_text));
        outside.filter(|n| says(&flat(&n.label), &text) || says(&flat(&n.value), &text)).count()
    };
    let is_out = now.iter().any(|n| is_same_part(field, n) && !held(now, n).contains(&text));
    !text.is_empty() && !text.ends_with('…') && is_out && what_tells_it_apart(before) == what_tells_it_apart(now) && shown(now) > shown(before)
}

fn is_where_it_was(role: &str, before: &Rect, now: &Rect) -> bool {
    let near = |a: f64, b: f64| (a - b).abs() <= SAME_PLACE;
    let grew = near(before.x, now.x) && near(before.w, now.w) && (near(before.y, now.y) || near(before.y + before.h, now.y + now.h));
    before.close_to(now, SAME_PLACE) || (takes_text(role) && grew)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_typed_field_settles_sooner_than_a_page_after_a_press() {
        let Pauses { between_looks, quiet_for } = pauses_after(&Step::Typed);
        assert!(between_looks * 2 <= quiet_for && between_looks + quiet_for <= Duration::from_millis(200));
        for step in [Step::Set, Step::Pressed] {
            let Pauses { between_looks, quiet_for } = pauses_after(&step);
            assert!(between_looks + quiet_for >= Duration::from_millis(500), "{step:?}");
        }
    }

    fn goes_on(step: &Step, seen: &[Node], before: &[Node], now: &[Node]) -> bool {
        let target = before.iter().find(|n| if *step == Step::Set { holds_a_choice(n) } else { takes_text(&n.role) }).unwrap_or(&before[0]);
        super::goes_on(step, target, seen, before, now)
    }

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
        assert!(is_same_page(&seen, &seen, false));
        assert!(is_same_page(&seen, &chat("Ann", 0..20, "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine"), false));
        assert!(is_same_page(&seen, &chat("Ann", 0..22, ""), false));
        assert!(is_same_page(&seen, &chat("Ann", 2..22, ""), false));
        assert!(!is_same_page(&seen, &chat("Ann", 3..23, ""), false));
    }

    #[test]
    fn another_chat_is_another_page() {
        assert!(!is_same_page(&chat("Ann", 0..20, ""), &chat("Bob", 0..20, ""), false));
        assert!(!is_same_page(&chat("Ann", 0..20, ""), &chat("Bob", 0..0, ""), false));
        assert!(!is_same_page(&chat("Ann", 0..0, ""), &chat("Ann", 0..20, ""), false));
        assert!(!is_same_page(&[], &[], false));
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
            assert_eq!(is_same_page(&list(0, 10), &now, false), expected, "{} parts", now.len());
        }
    }

    #[test]
    fn whatever_opens_over_the_page_makes_it_another_one() {
        for role in OPENS_OVER {
            let seen = chat("Ann", 0..40, "");
            let mut now = seen.clone();
            let over = node(&mut now, 0, role, "", "");
            assert!(!is_same_page(&seen, &now, false), "{role}");
            node(&mut now, over, "AXMenuItem", "Photo", "");
            assert!(is_same_page(&now, &now, false), "{role}");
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
        assert!(is_same_page(&form("", "0"), &form("x", "1"), false));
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
        assert!(goes_on(&Step::Typed, &ann, &ann, &record("Ann", "Free", "x")));
        assert!(!goes_on(&Step::Typed, &ann, &ann, &record("Bob", "Free", "")));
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
        assert!(!is_same_page(&with("AXSheet", "Save", 0), &with("AXSheet", "Delete all?", 0), false));
        assert!(!is_same_page(&with("AXSheet", "Save", 0), &with("AXDialog", "Save", 0), false));
        assert!(!is_same_page(&with("AXList", "", 0), &with("AXList", "", 3), false));
        let (few, more) = (with("AXList", "", 1), with("AXList", "", 4));
        assert!(!goes_on(&Step::Typed, &few, &few, &more));
        assert!(goes_on(&Step::Typed, &few, &few, &with("AXList", "", 2)));
    }

    #[test]
    fn a_part_is_found_again_by_its_kind_name_and_place() {
        let seen = chat("Ann", 0..3, "");
        let send = seen.last().expect("a button");
        assert_eq!(same_part(&seen, send, &seen).map(|n| n.n), Some(send.n));
        for change in [|n: &mut Node| n.role = "AXLink".into(), |n: &mut Node| n.label = "Call".into(), |n: &mut Node| n.rect.y = 40.0] {
            let mut now = seen.clone();
            change(now.last_mut().expect("a button"));
            assert!(same_part(&seen, send, &now).is_none());
        }
        let mut twice = seen.clone();
        node(&mut twice, 0, "AXButton", "Send", "");
        assert!(same_part(&seen, send, &twice).is_none());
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

    #[test]
    fn a_text_of_several_lines_is_compared_too() {
        let (ann, bob) = (chat("Ann", 0..20, "one\ntwo"), chat("Ann", 0..20, "one\nthree"));
        assert!(may_begin(&ann, &ann, &ann) && !may_begin(&ann, &ann, &bob));
        assert!(!goes_on(&Step::Pressed, &ann, &ann, &bob));
        assert!(goes_on(&Step::Typed, &ann, &ann, &bob));
    }

    #[test]
    fn the_same_button_in_another_row_is_another_part() {
        let mail = |from: usize| {
            let mut nodes = chat("Mail", 0..20, "");
            for n in from..from + 4 {
                let row = node(&mut nodes, 0, "AXRow", "", "");
                node(&mut nodes, row, "AXStaticText", "", &format!("Mail {n}"));
                let button = node(&mut nodes, row, "AXButton", "Archive", "");
                nodes[button].rect.y = 100.0 * (n - from) as f64;
            }
            nodes
        };
        let (seen, now) = (mail(1), mail(0));
        let button = seen.last().expect("a button");
        assert!(may_begin(&seen, &seen, &now));
        assert!(same_part(&seen, button, &seen).is_some() && same_part(&seen, button, &now).is_none());
    }

    #[test]
    fn a_question_that_names_no_dialog_is_seen_by_its_parts() {
        let before = chat("Ann", 0..60, "");
        let mut now = before.clone();
        for (role, label) in [("AXStaticText", "Delete all messages?"), ("AXButton", "Cancel"), ("AXButton", "Delete")] {
            node(&mut now, 0, role, label, "");
        }
        assert!(!may_begin(&before, &before, &now));
        for step in STAYING {
            assert!(!goes_on(&step, &before, &before, &now), "{step:?}");
        }
    }

    #[test]
    fn a_player_and_a_count_in_the_title_do_not_stop_a_plan() {
        let window = |title: &str, at: &str| {
            let mut nodes = chat("Ann", 0..20, "");
            nodes[0].label = title.into();
            node(&mut nodes, 0, "AXSlider", "Position", at);
            nodes
        };
        let seen = window("(3) Chats", "10");
        assert!(may_begin(&seen, &seen, &window("(4) Chats", "11")));
        assert!(!may_begin(&seen, &seen, &window("Mail", "10")));
        assert!(!goes_on(&Step::Pressed, &seen, &seen, &window("(3) Chats", "11")));
    }

    #[test]
    fn typing_may_turn_the_button_beside_the_field_into_send_and_hide_the_hint() {
        let window = |button: &str, hint: bool, text: &str| {
            let mut nodes = chat("Ann", 0..20, text);
            nodes.last_mut().expect("a button").label = button.into();
            if hint {
                node(&mut nodes, 0, "AXStaticText", "", "Write a message");
            }
            nodes
        };
        let (empty, typed) = (window("Voice message", true, ""), window("Send", false, "Hello"));
        assert!(goes_on(&Step::Typed, &empty, &empty, &typed));
        assert!(may_begin(&empty, &typed, &typed));
        assert!(!goes_on(&Step::Pressed, &empty, &empty, &window("Send", false, "")));
        let mut moved = typed.clone();
        moved.last_mut().expect("a button").rect.y = 300.0;
        assert!(!goes_on(&Step::Typed, &empty, &empty, &moved));
        let named_above = |name: &str| {
            let mut nodes = chat("People", 0..20, "");
            let button = node(&mut nodes, 0, "AXButton", name, "");
            nodes[button].rect.y = -100.0;
            nodes
        };
        assert!(!goes_on(&Step::Typed, &named_above("Ann"), &named_above("Ann"), &named_above("Bob")));
    }

    #[test]
    fn a_message_has_gone_out_when_the_field_is_empty_and_the_window_shows_its_text() {
        let window = |with: &str, messages: &[&str], typed: &str| {
            let mut nodes = chat(with, 0..3, typed);
            for text in messages {
                node(&mut nodes, 5, "AXStaticText", "", text);
            }
            nodes
        };
        let text = "I come\nat 5";
        let before = window("Ann", &[], text);
        let field = before.iter().position(|n| n.role == "AXTextArea").expect("a field");
        for (now, expected) in [
            (window("Ann", &["I come at 5"], ""), true),
            (window("Ann", &["You: I come  at 5, 12:05"], ""), true),
            (window("Ann", &["I come at 5"], "Write a message"), true),
            (window("Ann", &[], ""), false),
            (window("Ann", &["I come at 5"], text), false),
            (window("Bob", &["I come at 5"], ""), false),
            (window("Ann", &["I come at"], ""), false),
        ] {
            assert_eq!(went_out(&before, field, &now), expected);
        }
        for (typed, shown, expected) in [("no", "no", true), ("no", "Message not sent", false), ("not sent", "Message not sent", false), ("come at 5 today", "I come at 5 todayish", false)] {
            assert_eq!(went_out(&window("Ann", &[], typed), field, &window("Ann", &[shown], "")), expected, "{typed}: {shown}");
        }
        let again = window("Ann", &["I come at 5"], text);
        assert!(!went_out(&again, field, &window("Ann", &["I come at 5"], "")));
        assert!(!went_out(&window("Ann", &[], ""), field, &window("Ann", &["I come at 5"], "")));
    }
}
