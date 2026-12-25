use mac_windows::geometry::shortened;
use mac_windows::window::Node;

const MAX_NAME: usize = 100;
const MAX_VALUE: usize = 200;
const MAX_CHARS: usize = 12_000;
const CUT_FROM: usize = 500;
const ONE_LINE: [&str; 2] = ["AXTextField", "AXComboBox"];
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
    stack.reverse();
    let mut out = String::new();
    while let Some((n, depth)) = stack.pop() {
        let node = &nodes[n];
        let quiet = QUIET.contains(&node.role.as_str()) && node.label.is_empty();
        if !quiet {
            let value = shortened(&flat(&node.value), MAX_VALUE);
            let mut line = format!("{}{reading}-{n} {} {:?}", "  ".repeat(depth), kind(&node.role), names[n].text);
            if !value.is_empty() && value != names[n].text {
                line.push_str(&format!(" = {value:?}"));
            }
            if !node.marks.is_empty() {
                line.push_str(&format!(" ({})", node.marks.join(", ")));
            }
            if out.len() + line.len() > MAX_CHARS {
                out.push_str("(the window holds more than fits here)\n");
                break;
            }
            out.push_str(&line);
            out.push('\n');
        }
        let depth = depth + usize::from(!quiet);
        stack.extend(children[n].iter().rev().map(|c| (*c, depth)));
    }
    out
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

pub fn only_looks_up(nodes: &[Node], n: usize, is_search: bool) -> bool {
    let Some(node) = nodes.get(n) else { return false };
    if !ONE_LINE.contains(&node.role.as_str()) {
        return false;
    }
    let above: Vec<&str> = std::iter::successors(node.parent, |p| nodes.get(*p).and_then(|node| node.parent)).take(nodes.len()).filter_map(|p| nodes.get(p)).map(|p| p.role.as_str()).collect();
    is_search || (above.contains(&"AXToolbar") && !above.contains(&"AXWebArea"))
}

pub fn runs_code(address: &str) -> bool {
    let start: String = address.chars().filter(|c| !c.is_whitespace() && !c.is_control()).take(12).collect::<String>().to_lowercase();
    ["javascript:", "data:", "file:"].iter().any(|scheme| start.starts_with(scheme))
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

    #[test]
    fn enter_needs_no_question_only_where_it_looks_something_up() {
        let nodes = vec![
            node(0, None, "AXWindow", "Page", ""),
            node(1, Some(0), "AXToolbar", "", ""),
            node(2, Some(1), "AXGroup", "", ""),
            node(3, Some(2), "AXTextField", "Address", "example.com"),
            node(4, Some(0), "AXWebArea", "Chat", ""),
            node(5, Some(4), "AXTextField", "Message", "hi"),
            node(6, Some(4), "AXToolbar", "", ""),
            node(7, Some(6), "AXTextField", "Comment", "hi"),
            node(8, Some(1), "AXButton", "Send", ""),
            node(9, Some(1), "AXTextArea", "Reply", "hi"),
        ];
        assert_eq!((0..nodes.len()).filter(|n| only_looks_up(&nodes, *n, false)).collect::<Vec<_>>(), [3]);
        assert!(only_looks_up(&nodes, 5, true));
        assert!(!only_looks_up(&nodes, 9, true) && !only_looks_up(&nodes, 99, true));
        assert!(runs_code(" JavaScript:alert(1)") && runs_code("java\nscript:1") && !runs_code("example.com/data:1"));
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
}
