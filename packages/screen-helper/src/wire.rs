use serde::{Deserialize, Serialize};

use crate::geometry::Rect;

#[derive(Debug, Deserialize, PartialEq)]
#[serde(tag = "do", rename_all = "snake_case")]
pub enum Ask {
    Look { id: u64 },
    Frame { id: u64, look: u64, blocks: Vec<Vec<usize>> },
    Clear { id: u64 },
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Problem {
    NoPermission,
    NoWindow,
    Stale,
    BadRequest,
}

#[derive(Debug, Serialize)]
pub struct Node {
    pub n: usize,
    pub parent: Option<usize>,
    pub role: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub label: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub value: String,
    pub rect: Rect,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub marks: Vec<&'static str>,
}

#[derive(Debug, Serialize)]
pub struct Window {
    pub app: String,
    pub title: String,
    pub rect: Rect,
}

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum Answer {
    Seen { id: u64, ok: bool, window: Window, nodes: Vec<Node>, partial: bool, blind: bool },
    Done { id: u64, ok: bool, shown: usize },
    Failed { id: u64, ok: bool, error: Problem },
}

impl Answer {
    pub fn failed(id: u64, error: Problem) -> Self {
        Answer::Failed { id, ok: false, error }
    }

    pub fn done(id: u64, shown: usize) -> Self {
        Answer::Done { id, ok: true, shown }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asks() -> Vec<Ask> {
        include_str!("../fixtures/asks.jsonl").lines().map(|l| serde_json::from_str(l).expect("a known ask")).collect()
    }

    #[test]
    fn reads_what_the_daemon_sends() {
        assert_eq!(
            asks(),
            vec![Ask::Look { id: 1 }, Ask::Frame { id: 2, look: 1, blocks: vec![vec![3, 4], vec![7]] }, Ask::Clear { id: 3 }]
        );
    }

    #[test]
    fn answers_in_the_shape_the_daemon_reads() {
        let rect = Rect { x: 10.0, y: 20.0, w: 300.0, h: 200.0 };
        let answers = [
            Answer::Seen {
                id: 1,
                ok: true,
                window: Window { app: "Notes".into(), title: "Trip".into(), rect },
                nodes: vec![
                    Node { n: 0, parent: None, role: "AXWindow".into(), label: "Trip".into(), value: String::new(), rect, marks: vec![] },
                    Node { n: 1, parent: Some(0), role: "AXCheckBox".into(), label: "Packed".into(), value: "1".into(), rect, marks: vec!["focused"] },
                ],
                partial: false,
                blind: false,
            },
            Answer::done(2, 1),
            Answer::failed(3, Problem::NoPermission),
        ];
        let lines: Vec<serde_json::Value> = answers.iter().map(|a| serde_json::to_value(a).expect("json")).collect();
        let expected: Vec<serde_json::Value> =
            include_str!("../fixtures/answers.jsonl").lines().map(|l| serde_json::from_str(l).expect("json")).collect();
        assert_eq!(lines, expected);
    }
}
