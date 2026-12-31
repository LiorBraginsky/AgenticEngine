use serde::{Deserialize, Serialize};

use mac_windows::geometry::Rect;
use mac_windows::window::{Node, Unseen, Window};

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Level {
    #[default]
    Off,
    On,
    Bright,
}

pub type Rgb = [f64; 3];

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq)]
pub struct Paint {
    pub light: Option<Rgb>,
    pub dark: Option<Rgb>,
}

#[derive(Debug, Deserialize, PartialEq)]
#[serde(tag = "do", rename_all = "snake_case")]
pub enum Ask {
    Look { id: u64, ahead: bool, engine: bool },
    Frame { id: u64, look: u64, blocks: Vec<Vec<usize>> },
    Clear { id: u64 },
    WorkFrame { id: u64, rect: Option<Rect> },
    Glow { id: u64, glow: Level },
    Paint {
        id: u64,
        #[serde(flatten)]
        paint: Paint,
    },
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Problem {
    NoPermission,
    NoWindow,
    Closed,
    Stale,
    BadRequest,
}

impl From<Unseen> for Problem {
    fn from(why: Unseen) -> Self {
        match why {
            Unseen::NoPermission => Problem::NoPermission,
            Unseen::NoWindow => Problem::NoWindow,
            Unseen::Closed(_) => Problem::Closed,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum Answer {
    Seen { id: u64, ok: bool, window: Window, nodes: Vec<Node>, partial: bool, blind: bool },
    Done { id: u64, ok: bool, shown: usize },
    Failed { id: u64, ok: bool, error: Problem },
    Left { left: u64 },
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
            vec![
                Ask::Look { id: 1, ahead: false, engine: false },
                Ask::Look { id: 6, ahead: false, engine: true },
                Ask::Frame { id: 2, look: 1, blocks: vec![vec![3, 4], vec![7]] },
                Ask::Clear { id: 3 },
                Ask::Glow { id: 4, glow: Level::Bright },
                Ask::Paint { id: 5, paint: Paint { light: None, dark: Some([0.5, 0.25, 1.0]) } },
                Ask::WorkFrame { id: 7, rect: Some(Rect { x: 10.0, y: 20.5, w: 300.0, h: 24.0 }) },
                Ask::WorkFrame { id: 8, rect: None },
            ]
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
            Answer::Left { left: 1 },
        ];
        let lines: Vec<serde_json::Value> = answers.iter().map(|a| serde_json::to_value(a).expect("json")).collect();
        let expected: Vec<serde_json::Value> =
            include_str!("../fixtures/answers.jsonl").lines().map(|l| serde_json::from_str(l).expect("json")).collect();
        assert_eq!(lines, expected);
    }
}
