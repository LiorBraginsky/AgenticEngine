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

pub fn takes_text(role: &str) -> bool {
    ["AXTextField", "AXTextArea", "AXComboBox"].contains(&role)
}

pub fn has_known_place(own: &Kind, above: &[Kind]) -> bool {
    std::iter::once(own).chain(above).all(|k| !k.role.is_empty()) && above.iter().any(|k| ["AXWindow", "AXApplication"].contains(&k.role.as_str()))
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_place_is_known_only_when_every_part_up_to_the_window_has_told_what_it_is() {
        let kinds = |roles: &[&str]| roles.iter().map(|r| Kind { role: (*r).into(), subrole: String::new() }).collect::<Vec<_>>();
        for (own, above, expected) in [
            ("AXButton", &["AXGroup", "AXWebArea", "AXWindow", "AXApplication"][..], true),
            ("AXButton", &["AXSheet", "AXWindow"], true),
            ("AXButton", &["AXGroup"], false),
            ("AXButton", &["AXGroup", "", "AXWindow"], false),
            ("AXButton", &[], false),
            ("", &["AXWindow"], false),
        ] {
            assert_eq!(has_known_place(&kinds(&[own])[0], &kinds(above)), expected, "{own} in {above:?}");
        }
    }
}
