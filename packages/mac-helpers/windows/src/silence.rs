use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use crate::geometry::{is_blind, Leaf, Rect};
use crate::window::{Kind, Node};

const ASK_AGAIN_AFTER: Duration = Duration::from_secs(30);
const SAME_PLACE: f64 = 3.0;
const MAY_BE_EMPTY: [(&str, &str); 3] = [("AXGroup", "AXApplicationLog"), ("AXList", ""), ("AXList", "AXContentList")];

#[derive(Clone, Debug)]
pub struct Told {
    pub kind: Kind,
    pub children: Option<usize>,
    pub is_busy: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Silent {
    pub kind: Kind,
    pub children: Option<usize>,
    pub share: u32,
    pub in_page: bool,
}

impl Silent {
    pub fn name(&self) -> String {
        let role = if self.kind.subrole.is_empty() { self.kind.role.clone() } else { format!("{}/{}", self.kind.role, self.kind.subrole) };
        let holds = self.children.map_or_else(|| "unknown".into(), |n| n.to_string());
        format!("{role} {}% holds {holds}{}", self.share, if self.in_page { " in page" } else { "" })
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Blind {
    SaysNothing,
    Part(Silent),
}

pub fn blind(window: &Rect, nodes: &[Node], told: &[Told]) -> Option<Blind> {
    let parents: HashSet<usize> = nodes.iter().filter_map(|n| n.parent).collect();
    let page = |node: &Node| std::iter::successors(node.parent, |p| nodes[*p].parent).find(|p| nodes[*p].role == "AXWebArea");
    let has_words = |node: &Node| !node.label.is_empty() || !node.value.trim().is_empty();
    let speaks = |node: &Node| node.role.starts_with("AXText") || has_words(node);
    let is_loading = |node: &Node| std::iter::successors(Some(node.n), |n| nodes[*n].parent).any(|n| told[n].is_busy);
    let leaves: Vec<&Node> = nodes.iter().filter(|n| !parents.contains(&n.n)).collect();
    let awake: HashSet<usize> = leaves.iter().filter(|n| has_words(n)).filter_map(|n| page(n)).collect();
    let root = |n: usize| std::iter::successors(Some(n), |n| nodes[*n].parent).last();
    let lies_on_read_page = |node: &Node| awake.iter().any(|p| root(*p) == root(node.n) && !is_loading(&nodes[*p]) && nodes[*p].rect.close_to(&node.rect, SAME_PLACE));
    let is_empty = |node: &Node| {
        let Told { kind, children, .. } = &told[node.n];
        let kind = (kind.role.as_str(), kind.subrole.as_str());
        *children == Some(0)
            && !is_loading(node)
            && match page(node) {
                Some(p) => MAY_BE_EMPTY.contains(&kind) && awake.contains(&p),
                None => kind == ("AXGroup", "") && lies_on_read_page(node),
            }
    };
    let seen: Vec<Leaf> = leaves.iter().map(|n| Leaf { rect: n.rect, says_something: speaks(n) || is_empty(n) }).collect();
    if !is_blind(window, &seen) {
        return None;
    }
    if !seen.iter().any(|l| l.says_something) {
        return Some(Blind::SaysNothing);
    }
    let (node, _) = leaves.iter().zip(&seen).filter(|(_, l)| !l.says_something).max_by(|(a, _), (b, _)| a.rect.area().total_cmp(&b.rect.area()))?;
    let Told { kind, children, .. } = told[node.n].clone();
    let share = (node.rect.area() / window.area() * 100.0).round() as u32;
    Some(Blind::Part(Silent { kind, children, share, in_page: page(node).is_some() }))
}

type Where = (i64, Option<String>, String, String);

#[derive(Default)]
pub struct Waited(HashMap<Where, Instant>);

impl Waited {
    fn at(window: i64, page: Option<&str>, silent: &Silent) -> Where {
        (window, page.map(str::to_string), silent.kind.role.clone(), silent.kind.subrole.clone())
    }

    pub fn may_help(&self, window: i64, page: Option<&str>, blind: &Blind, now: Instant) -> bool {
        let Blind::Part(silent) = blind else { return true };
        self.0.get(&Self::at(window, page, silent)).map_or(true, |since| now.duration_since(*since) >= ASK_AGAIN_AFTER)
    }

    pub fn did_not_help(&mut self, window: i64, page: Option<&str>, blind: &Blind, now: Instant) {
        self.0.retain(|_, since| now.duration_since(*since) < ASK_AGAIN_AFTER);
        if let Blind::Part(silent) = blind {
            self.0.insert(Self::at(window, page, silent), now);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const WINDOW: Rect = Rect { x: 0.0, y: 0.0, w: 1000.0, h: 1000.0 };

    fn part(nodes: &mut Vec<(Node, Told)>, parent: Option<usize>, role: &str, subrole: &str, label: &str, tall: f64, children: Option<usize>) -> usize {
        let n = nodes.len();
        let shown = if role == "AXGroup" && !subrole.is_empty() { subrole } else { role };
        let node = Node { n, parent, role: shown.into(), label: label.into(), value: String::new(), rect: Rect { h: tall, ..WINDOW }, marks: vec![] };
        nodes.push((node, Told { kind: Kind { role: role.into(), subrole: subrole.into() }, children, is_busy: false }));
        n
    }

    fn judged(nodes: Vec<(Node, Told)>) -> Option<Blind> {
        let (nodes, told): (Vec<_>, Vec<_>) = nodes.into_iter().unzip();
        blind(&WINDOW, &nodes, &told)
    }

    fn chat(role: &str, subrole: &str, children: Option<usize>, page_speaks: bool) -> Option<Blind> {
        let mut nodes = Vec::new();
        let window = part(&mut nodes, None, "AXWindow", "", "Chat", 1000.0, Some(2));
        part(&mut nodes, Some(window), "AXButton", "", "Back", 20.0, Some(0));
        let page = part(&mut nodes, Some(window), "AXWebArea", "", "Chat", 900.0, Some(2));
        part(&mut nodes, Some(page), role, subrole, "", 460.0, children);
        if page_speaks {
            part(&mut nodes, Some(page), "AXButton", "", "Send", 40.0, Some(0));
        }
        judged(nodes)
    }

    #[test]
    fn an_empty_list_of_messages_in_a_page_that_speaks_hides_nothing() {
        assert_eq!(chat("AXGroup", "AXApplicationLog", Some(0), true), None);
        assert_eq!(chat("AXList", "", Some(0), true), None);
        assert_eq!(chat("AXList", "AXContentList", Some(0), true), None);
    }

    #[test]
    fn whatever_else_is_silent_stays_unread() {
        for (role, subrole, children, page_speaks) in [
            ("AXGroup", "AXApplicationLog", Some(3), true),
            ("AXGroup", "AXApplicationLog", None, true),
            ("AXGroup", "AXApplicationLog", Some(0), false),
            ("AXList", "", Some(0), false),
            ("AXGroup", "", Some(0), true),
            ("AXImage", "", Some(0), true),
            ("AXUnknown", "", Some(0), true),
            ("AXWebArea", "", Some(0), true),
        ] {
            assert!(matches!(chat(role, subrole, children, page_speaks), Some(Blind::Part(_))), "{role} {subrole} {children:?} {page_speaks}");
        }
    }

    #[test]
    fn an_empty_list_outside_a_page_or_in_a_silent_frame_stays_unread() {
        let mut native = Vec::new();
        let window = part(&mut native, None, "AXWindow", "", "", 1000.0, Some(2));
        part(&mut native, Some(window), "AXButton", "", "Back", 20.0, Some(0));
        part(&mut native, Some(window), "AXList", "", "", 460.0, Some(0));
        assert!(judged(native).is_some());
        let mut framed = Vec::new();
        let page = part(&mut framed, None, "AXWebArea", "", "", 1000.0, Some(2));
        part(&mut framed, Some(page), "AXButton", "", "Send", 20.0, Some(0));
        let frame = part(&mut framed, Some(page), "AXWebArea", "", "", 460.0, Some(1));
        part(&mut framed, Some(frame), "AXList", "", "", 460.0, Some(0));
        assert!(judged(framed).is_some());
    }

    #[test]
    fn a_list_that_is_still_loading_or_stands_beside_an_empty_field_alone_stays_unread() {
        let list = |busy: Option<usize>, beside: (&str, &str)| {
            let mut nodes = Vec::new();
            let window = part(&mut nodes, None, "AXWindow", "", "Chat", 1000.0, Some(2));
            part(&mut nodes, Some(window), "AXButton", "", "Back", 20.0, Some(0));
            let page = part(&mut nodes, Some(window), "AXWebArea", "", "Chat", 900.0, Some(2));
            part(&mut nodes, Some(page), "AXList", "", "", 460.0, Some(0));
            part(&mut nodes, Some(page), beside.0, "", beside.1, 40.0, Some(0));
            if let Some(n) = busy {
                nodes[n].1.is_busy = true;
            }
            judged(nodes)
        };
        assert_eq!(list(None, ("AXTextArea", "Message")), None);
        assert!(list(None, ("AXTextArea", "")).is_some());
        assert!(list(Some(2), ("AXTextArea", "Message")).is_some());
        assert!(list(Some(3), ("AXTextArea", "Message")).is_some());
    }

    #[test]
    fn an_empty_layer_of_the_browser_exactly_on_a_read_page_hides_nothing() {
        let layered = |change: fn(&mut Vec<(Node, Told)>)| {
            let mut nodes = Vec::new();
            let window = part(&mut nodes, None, "AXWindow", "", "Chat", 1000.0, Some(3));
            part(&mut nodes, Some(window), "AXButton", "", "Back", 20.0, Some(0));
            let page = part(&mut nodes, Some(window), "AXWebArea", "", "Chat", 860.0, Some(1));
            part(&mut nodes, Some(page), "AXButton", "", "Send", 40.0, Some(0));
            part(&mut nodes, Some(window), "AXGroup", "", "", 860.0, Some(0));
            change(&mut nodes);
            judged(nodes)
        };
        assert_eq!(layered(|_| {}), None);
        assert_eq!(layered(|n| n[4].0.rect.h = 862.0), None);
        let unread: [(&str, fn(&mut Vec<(Node, Told)>)); 10] = [
            ("larger than the page", |n| n[4].0.rect.h = 864.0),
            ("smaller than the page", |n| n[4].0.rect.h = 800.0),
            ("beside the page", |n| n[4].0.rect.y = 140.0),
            ("holds something", |n| n[4].1.children = Some(2)),
            ("does not tell what it holds", |n| n[4].1.children = None),
            ("an image", |n| n[4].1.kind.role = "AXImage".into()),
            ("a group of a special kind", |n| n[4].1.kind.subrole = "AXApplicationLog".into()),
            ("a page that says nothing", |n| n[3].0.label.clear()),
            ("a page that is loading", |n| n[2].1.is_busy = true),
            ("another window", |n| n[4].0.parent = None),
        ];
        for (what, change) in unread {
            assert!(matches!(layered(change), Some(Blind::Part(_))), "{what}");
        }
        let canvas = layered(|n| {
            part(n, Some(2), "AXImage", "", "", 500.0, Some(0));
        });
        assert!(matches!(canvas, Some(Blind::Part(silent)) if silent.kind.role == "AXImage"));
    }

    #[test]
    fn the_largest_silent_part_is_named_without_its_text() {
        let Some(Blind::Part(silent)) = chat("AXGroup", "AXApplicationLog", Some(3), true) else { panic!("unread") };
        assert_eq!(silent.name(), "AXGroup/AXApplicationLog 46% holds 3 in page");
        let Some(Blind::Part(silent)) = chat("AXImage", "", None, true) else { panic!("unread") };
        assert_eq!(silent.name(), "AXImage 46% holds unknown in page");
        assert_eq!(judged(Vec::new()), Some(Blind::SaysNothing));
    }

    #[test]
    fn a_wait_that_did_not_help_is_not_repeated_for_a_while() {
        let silent = |role: &str| Blind::Part(Silent { kind: Kind { role: role.into(), subrole: String::new() }, children: Some(0), share: 46, in_page: true });
        let (start, mut waited) = (Instant::now(), Waited::default());
        assert!(waited.may_help(1, Some("a"), &silent("AXImage"), start));
        waited.did_not_help(1, Some("a"), &silent("AXImage"), start);
        let soon = start + Duration::from_secs(5);
        assert!(!waited.may_help(1, Some("a"), &silent("AXImage"), soon));
        assert!(waited.may_help(1, Some("b"), &silent("AXImage"), soon));
        assert!(waited.may_help(2, Some("a"), &silent("AXImage"), soon));
        assert!(waited.may_help(1, Some("a"), &silent("AXGroup"), soon));
        assert!(waited.may_help(1, Some("a"), &silent("AXImage"), start + ASK_AGAIN_AFTER));
    }

    #[test]
    fn a_window_that_says_nothing_at_all_is_always_waited_for() {
        let (now, mut waited) = (Instant::now(), Waited::default());
        waited.did_not_help(1, None, &Blind::SaysNothing, now);
        assert!(waited.may_help(1, None, &Blind::SaysNothing, now));
    }
}
