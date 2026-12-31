use std::hash::{DefaultHasher, Hash, Hasher};

use mac_windows::geometry::{shortened, Rect};
use mac_windows::window::{takes_text, Node};
use serde::Serialize;

const MAX_LINES: usize = 16;
const EACH_LEVEL: usize = 4;
const BESIDE: f64 = 100.0;
const MAX_LINE: usize = 100;
const PAGE: &str = "AXWebArea";

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Line {
    pub id: String,
    pub text: String,
}

#[derive(Clone, Debug, PartialEq)]
struct Said {
    level: usize,
    text: String,
}

fn hashed(what: impl Hash) -> String {
    let mut hasher = DefaultHasher::new();
    what.hash(&mut hasher);
    format!("{:016x}", hasher.finish())
}

fn flat(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn without_count(title: &str) -> &str {
    let is_count = |text: &str| !text.is_empty() && text.chars().all(|c| c.is_ascii_digit() || c == '+');
    let title = title.trim();
    let title = title.strip_prefix('(').and_then(|t| t.split_once(')')).filter(|(count, _)| is_count(count)).map_or(title, |(_, rest)| rest.trim());
    title.strip_suffix(')').and_then(|t| t.rsplit_once('(')).filter(|(_, count)| is_count(count)).map_or(title, |(rest, _)| rest.trim())
}

fn place_id(app: &str, title: &str, addresses: &[String]) -> String {
    hashed((app, if addresses.is_empty() { without_count(title) } else { "" }, addresses))
}

pub struct Window<'a> {
    pub app: &'a str,
    pub title: &'a str,
    pub addresses: &'a [String],
}

pub fn chat_lines(nodes: &[Node], n: usize, by_enter: bool, window: &Window) -> Vec<Line> {
    let said = lines_over_the_field(nodes, n, by_enter, window.app, window.title);
    let place = place_id(window.app, window.title, window.addresses);
    let id = |at: usize| hashed((&place, said[at].level, said[..=at].iter().filter(|s| s.level == said[at].level).map(|s| s.text.as_str()).collect::<Vec<_>>()));
    said.iter().enumerate().map(|(at, s)| Line { id: id(at), text: s.text.clone() }).collect()
}

fn above(nodes: &[Node], n: usize) -> impl Iterator<Item = usize> + '_ {
    std::iter::successors(nodes[n].parent, |p| nodes[*p].parent)
}

fn is_beside(field: &Rect, button: &Rect) -> bool {
    let gap = |a: f64, long: f64, b: f64, other: f64| (b - a - long).max(a - b - other);
    gap(field.x, field.w, button.x, button.w) <= BESIDE && gap(field.y, field.h, button.y, button.h) <= BESIDE
}

fn field_of(nodes: &[Node], n: usize) -> Option<usize> {
    above(nodes, n).take_while(|p| nodes[*p].role != PAGE).chain(above(nodes, n).find(|p| nodes[*p].role == PAGE)).find_map(|around| {
        let fields: Vec<usize> = (0..nodes.len()).filter(|f| takes_text(&nodes[*f].role) && above(nodes, *f).any(|a| a == around)).collect();
        (!fields.is_empty()).then_some(fields)
    }).filter(|fields| fields.len() == 1).map(|fields| fields[0]).filter(|f| is_beside(&nodes[*f].rect, &nodes[n].rect))
}

pub fn field_for(nodes: &[Node], n: usize, by_enter: bool) -> Option<usize> {
    if by_enter || takes_text(&nodes[n].role) { Some(n) } else { field_of(nodes, n) }
}

fn lines_over_the_field(nodes: &[Node], n: usize, by_enter: bool, app: &str, title: &str) -> Vec<Said> {
    let Some(field) = field_for(nodes, n, by_enter) else { return Vec::new() };
    let column = nodes[field].rect;
    let is_over = |r: &Rect| r.y + r.h <= column.y + 1.0 && (r.x + r.w).min(column.x + column.w) - r.x.max(column.x) >= r.w / 2.0;
    let mut lines: Vec<Said> = Vec::new();
    let mut add = |text: &str, level: usize| {
        let line = shortened(&flat(text), MAX_LINE);
        let is_new = !line.is_empty() && !line.eq_ignore_ascii_case(app) && lines.len() < MAX_LINES && !lines.iter().any(|l| l.text == line);
        if is_new {
            lines.push(Said { level, text: line });
        }
        is_new
    };
    let mut within = field;
    let in_page = above(nodes, field).any(|a| nodes[a].role == PAGE);
    if !in_page {
        add(without_count(title), 0);
    }
    for (level, around) in above(nodes, field).enumerate() {
        let is_new = |m: usize| above(nodes, m).any(|a| a == around) && m != within && !above(nodes, m).any(|a| a == within);
        let mut over: Vec<&Node> = nodes.iter().filter(|node| node.n != n && is_over(&node.rect) && is_new(node.n)).collect();
        over.sort_by(|a, b| a.rect.y.total_cmp(&b.rect.y).then(a.rect.x.total_cmp(&b.rect.x)));
        over.into_iter().map(|node| if node.label.trim().is_empty() { &node.value } else { &node.label }).filter(|text| add(text, level + 1)).take(EACH_LEVEL).for_each(drop);
        within = around;
        if nodes[around].role == PAGE {
            break;
        }
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node(n: usize, parent: Option<usize>, role: &str, label: &str, rect: [f64; 4]) -> Node {
        let [x, y, w, h] = rect;
        Node { n, parent, role: role.into(), label: label.into(), value: String::new(), rect: Rect { x, y, w, h }, marks: vec![] }
    }

    fn chat() -> Vec<Node> {
        vec![
            node(0, None, "AXWindow", "Chats", [0.0, 0.0, 1000.0, 800.0]),
            node(1, Some(0), "AXButton", "Reload", [400.0, 5.0, 30.0, 20.0]),
            node(2, Some(0), "AXWebArea", "Chats", [0.0, 40.0, 1000.0, 760.0]),
            node(3, Some(2), "AXRow", "Bob", [0.0, 60.0, 280.0, 40.0]),
            node(4, Some(2), "AXStaticText", "see you", [320.0, 300.0, 200.0, 20.0]),
            node(5, Some(2), "AXHeading", "Ann", [320.0, 50.0, 200.0, 30.0]),
            node(6, Some(2), "AXTextArea", "Type a message", [320.0, 740.0, 600.0, 40.0]),
            node(7, Some(2), "AXButton", "Send", [930.0, 740.0, 40.0, 40.0]),
        ]
    }

    const WINDOW: Window = Window { app: "Chats", title: "Chats", addresses: &[] };

    fn found(nodes: &[Node], n: usize) -> Vec<Line> {
        chat_lines(nodes, n, nodes[n].role == "AXTextArea", &WINDOW)
    }

    fn lines(nodes: &[Node], n: usize) -> Vec<String> {
        found(nodes, n).into_iter().map(|l| l.text).collect()
    }

    #[test]
    fn a_chat_is_told_by_what_stands_over_its_field_and_not_by_the_list_beside_it_the_browser_or_the_app_itself() {
        for pressed in [6, 7] {
            assert_eq!(lines(&chat(), pressed), ["Ann", "see you"]);
            assert_eq!(field_for(&chat(), pressed, false), Some(6));
        }
        let mut no_field = chat();
        no_field[6].role = "AXGroup".into();
        assert!(lines(&no_field, 7).is_empty());
        let native = [node(0, None, "AXWindow", "", [0.0, 0.0, 500.0, 500.0]), node(1, Some(0), "AXTextArea", "", [0.0, 450.0, 500.0, 50.0])];
        assert_eq!(chat_lines(&native, 1, true, &Window { app: "Messages", title: "(2) Ann", addresses: &[] })[0].text, "Ann");
    }

    #[test]
    fn a_button_belongs_to_the_field_of_its_own_chat_also_while_the_cursor_is_in_another() {
        let mut nodes = vec![node(0, None, "AXWindow", "Social", [0.0, 0.0, 900.0, 800.0]), node(1, Some(0), "AXWebArea", "Social", [0.0, 0.0, 900.0, 800.0])];
        for (name, x) in [("Ann", 0.0), ("Bob", 450.0)] {
            let pane = nodes.len();
            nodes.push(node(pane, Some(1), "AXGroup", "", [x, 0.0, 440.0, 800.0]));
            nodes.push(node(pane + 1, Some(pane), "AXHeading", name, [x, 10.0, 200.0, 30.0]));
            nodes.push(node(pane + 2, Some(pane), "AXTextArea", "Aa", [x, 740.0, 380.0, 40.0]));
            nodes.push(node(pane + 3, Some(pane), "AXButton", "Send", [x + 390.0, 740.0, 40.0, 40.0]));
        }
        nodes[4].marks = vec!["focused"];
        assert_eq!(lines(&nodes, 5), ["Ann"]);
        assert_eq!(lines(&nodes, 9), ["Bob"]);
        nodes.push(node(10, Some(1), "AXButton", "Share", [450.0, 780.0, 40.0, 20.0]));
        assert!(lines(&nodes, 10).is_empty());
        nodes.pop();
        nodes[8].role = "AXGroup".into();
        assert!(lines(&nodes, 9).is_empty());
    }

    #[test]
    fn the_name_of_a_chat_is_there_under_a_long_talk_and_beside_a_rail_of_other_names() {
        let mut nodes = vec![node(0, None, "AXWindow", "Social", [0.0, 0.0, 900.0, 800.0]), node(1, Some(0), "AXWebArea", "Social", [0.0, 0.0, 900.0, 800.0]), node(2, Some(1), "AXGroup", "", [300.0, 300.0, 400.0, 500.0])];
        nodes.push(node(3, Some(2), "AXHeading", "Ann", [300.0, 300.0, 200.0, 30.0]));
        nodes.push(node(4, Some(2), "AXTextArea", "Aa", [300.0, 760.0, 350.0, 30.0]));
        nodes.extend((5..60).map(|n| node(n, Some(1), "AXStaticText", &format!("Contact {n}"), [300.0, n as f64, 200.0, 1.0])));
        nodes.extend((60..120).map(|n| node(n, Some(2), "AXStaticText", &format!("message {n}"), [300.0, 300.0 + n as f64, 200.0, 1.0])));
        assert_eq!(lines(&nodes, 4)[0], "Ann");
    }

    #[test]
    fn a_place_is_the_same_only_with_the_same_app_and_address_or_without_an_address_the_same_title() {
        let at = |app: &str, title: &str, url: Option<&str>| place_id(app, title, &url.map(String::from).into_iter().collect::<Vec<_>>());
        let ann = at("app", "Ann", Some("https://chat.example/ann"));
        assert_eq!(ann, at("app", "Ann - 1 new item", Some("https://chat.example/ann")));
        assert_ne!(ann, at("app", "Ann", Some("https://chat.example/bob")));
        assert_ne!(ann, at("other", "Ann", Some("https://chat.example/ann")));
        for same in ["(3) Ann", "Ann (3)", "Ann"] {
            assert_eq!(at("app", "Ann", None), at("app", same, None));
        }
        for other in ["Bob", "(Work) Ann", "Ann (Work)"] {
            assert_ne!(at("app", "Ann", None), at("app", other, None));
        }
    }

    #[test]
    fn a_name_that_only_stands_among_the_messages_of_another_chat_is_not_that_chat() {
        let ann = found(&chat(), 7).remove(0);
        let mut talk = chat();
        talk[4].label = "how are you".into();
        assert_eq!(found(&talk, 7)[0], ann);
        let mut family = chat();
        family[5].label = "Family".into();
        family[4].label = "Ann".into();
        let inside = found(&family, 7).into_iter().find(|l| l.text == "Ann").expect("a line");
        assert_ne!(inside.id, ann.id);
    }
}
