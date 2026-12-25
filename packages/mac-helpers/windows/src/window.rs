use serde::Serialize;

use crate::closed::Closed;
use crate::geometry::Rect;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Unseen {
    NoPermission,
    NoWindow,
    Closed(Closed),
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Holds {
    Text,
    Blank,
    Nothing,
    Gone,
    Silent,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Kind {
    pub role: String,
    pub subrole: String,
}

#[derive(Clone, Debug, Serialize)]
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

#[derive(Clone, Debug, Serialize)]
pub struct Window {
    pub app: String,
    pub title: String,
    pub rect: Rect,
}
