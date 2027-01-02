use serde::{Deserialize, Serialize};

use crate::place::Line;
use crate::rpc::Moved;

pub const TOOLS: &str = include_str!("../tools.json");
pub const CHECKED: &str = "press_checked";
const MAX_TYPED: usize = 4000;
const MAX_PAGES: u32 = 5;

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Look {
    pub app: String,
    pub window: String,
    pub page: String,
    pub role: String,
    pub name: String,
    pub around: Vec<String>,
}

pub struct Answered {
    pub result: Result<String, Failed>,
    pub on: Option<String>,
    pub app: Option<String>,
    pub moved: Option<Moved>,
    pub look: Option<Look>,
    pub lines: Vec<Line>,
    pub holds: Option<String>,
    pub same_page: Option<bool>,
    pub went_out: bool,
    pub stopped: Option<&'static str>,
    pub unread: Option<String>,
}

impl Answered {
    pub fn only(result: Result<String, Failed>) -> Self {
        Answered { result, on: None, app: None, moved: None, look: None, lines: Vec::new(), holds: None, same_page: None, went_out: false, stopped: None, unread: None }
    }
}

#[derive(Debug, PartialEq)]
pub struct Failed {
    pub code: &'static str,
    pub why: String,
}

impl Failed {
    pub fn new(code: &'static str, why: impl Into<String>) -> Self {
        Failed { code, why: why.into() }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Target {
    pub app: String,
    pub name: String,
    pub element: String,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Direction {
    Up,
    Down,
}

#[derive(Debug, Deserialize, PartialEq)]
#[serde(tag = "name", content = "arguments", rename_all = "snake_case")]
pub enum Call {
    ListWindows(Nothing),
    ReadWindow(Nothing),
    SwitchTo { app: String, window: Option<String> },
    CloseWindow { app: String, window: Option<String> },
    OpenApp { app: String },
    Press(Target),
    PressChecked(Target),
    PressFinal(Target),
    PressEnter(Target),
    PressEnterFinal { app: String, name: String, element: String, text: String },
    LookFinal { app: String, name: String, element: String, text: Option<String> },
    PressSamePlace { app: String, name: String, element: String, text: Option<String>, place: String },
    TypeText { app: String, name: String, element: String, text: String, #[serde(default)] replace: bool, #[serde(default)] at_end: bool, old_text: Option<String>, #[serde(default)] take: bool },
    Scroll { app: String, name: String, element: String, direction: Direction, pages: Option<u32> },
    #[serde(skip)]
    InPlan(Box<Call>, StepIs),
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct NextPress {
    pub element: String,
    pub by_enter: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub enum StepIs {
    Any,
    Before(NextPress),
    Last,
}

#[derive(Debug, Default, Deserialize, PartialEq)]
pub struct Nothing {}

impl Call {
    pub fn target(&self) -> Option<Target> {
        match self {
            Call::Press(target) | Call::PressChecked(target) | Call::PressFinal(target) | Call::PressEnter(target) => Some(target.clone()),
            Call::PressEnterFinal { app, name, element, .. } | Call::LookFinal { app, name, element, .. } | Call::PressSamePlace { app, name, element, .. } | Call::TypeText { app, name, element, .. } | Call::Scroll { app, name, element, .. } => Some(Target { app: app.clone(), name: name.clone(), element: element.clone() }),
            Call::ListWindows(_) | Call::ReadWindow(_) | Call::SwitchTo { .. } | Call::CloseWindow { .. } | Call::OpenApp { .. } | Call::InPlan(..) => None,
        }
    }

    pub fn parse(params: &serde_json::Value) -> Result<Call, String> {
        let name = params.get("name").cloned().unwrap_or_default();
        let arguments = params.get("arguments").filter(|a| !a.is_null()).cloned().unwrap_or_else(|| serde_json::json!({}));
        let call: Call = serde_json::from_value(serde_json::json!({ "name": name, "arguments": arguments })).map_err(|e| format!("These arguments do not fit the tool: {e}"))?;
        match &call {
            Call::TypeText { text, .. } if text.is_empty() || text.chars().count() > MAX_TYPED => Err(format!("The text must have 1 to {MAX_TYPED} characters.")),
            Call::TypeText { replace, at_end, old_text, .. } if usize::from(*replace) + usize::from(*at_end) + usize::from(old_text.is_some()) > 1 => Err("Give only one of replace, at_end and old_text.".into()),
            Call::TypeText { old_text: Some(old), .. } if old.trim().is_empty() || old.chars().count() > MAX_TYPED => Err(format!("old_text must have 1 to {MAX_TYPED} characters.")),
            Call::TypeText { take: true, at_end, old_text, .. } if *at_end || old_text.is_some() => Err("take does not go with at_end or old_text.".into()),
            Call::Scroll { pages: Some(pages), .. } if !(1..=MAX_PAGES).contains(pages) => Err(format!("pages must be 1 to {MAX_PAGES}.")),
            Call::OpenApp { app } if app.trim().is_empty() || app.starts_with('-') || app.contains(['/', '\0']) => Err("Give only the app's name.".into()),
            _ => Ok(match &params["_meta"]["engine"]["in_plan"] {
                mark if *mark == true => Call::InPlan(Box::new(call), serde_json::from_value(params["_meta"]["engine"]["next"].clone()).map_or(StepIs::Any, StepIs::Before)),
                mark if *mark == "last" => Call::InPlan(Box::new(call), StepIs::Last),
                _ => call,
            }),
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn every_listed_tool_can_be_called_with_what_its_schema_requires() {
        let tools: Vec<serde_json::Value> = serde_json::from_str(TOOLS).expect("json");
        for tool in &tools {
            let schema = &tool["inputSchema"];
            let required = schema["required"].as_array().cloned().unwrap_or_default();
            let sample = |key: &str| if key == "direction" { json!("down") } else { json!("x") };
            let arguments: serde_json::Map<String, serde_json::Value> = required.iter().filter_map(|k| k.as_str()).map(|k| (k.to_string(), sample(k))).collect();
            Call::parse(&json!({ "name": tool["name"], "arguments": arguments })).unwrap_or_else(|e| panic!("{}: {e}", tool["name"]));
        }
        assert_eq!(tools.len(), 14);
    }

    #[test]
    fn a_call_names_its_element_exactly_when_its_schema_asks_for_one() {
        let tools: Vec<serde_json::Value> = serde_json::from_str(TOOLS).expect("json");
        for tool in &tools {
            let required: Vec<&str> = tool["inputSchema"]["required"].as_array().into_iter().flatten().filter_map(|k| k.as_str()).collect();
            let arguments: serde_json::Map<String, serde_json::Value> = required.iter().map(|k| ((*k).to_string(), json!(if *k == "direction" { "down" } else { k }))).collect();
            let call = Call::parse(&json!({ "name": tool["name"], "arguments": arguments })).expect("call");
            let expected = required.contains(&"element").then(|| Target { app: "app".into(), name: "name".into(), element: "element".into() });
            assert_eq!(call.target(), expected, "{}", tool["name"]);
        }
    }

    #[test]
    fn only_looking_is_marked_as_harmless() {
        let tools: Vec<serde_json::Value> = serde_json::from_str(TOOLS).expect("json");
        let harmless: Vec<&str> = tools.iter().filter(|t| t["annotations"]["readOnlyHint"] == true).filter_map(|t| t["name"].as_str()).collect();
        assert_eq!(harmless, ["list_windows", "read_window", "look_final"]);
        let asks: Vec<&str> = tools.iter().filter(|t| t["annotations"]["destructiveHint"] == true).filter_map(|t| t["name"].as_str()).collect();
        assert_eq!(asks, ["press_final", "press_enter_final", "press_same_place"]);
    }

    #[test]
    fn the_press_after_a_second_look_is_never_offered_to_the_model() {
        let tools: Vec<serde_json::Value> = serde_json::from_str(TOOLS).expect("json");
        let hidden: Vec<&str> = tools.iter().filter(|t| t["_meta"]["ui"]["visibility"] == json!([])).filter_map(|t| t["name"].as_str()).collect();
        assert_eq!(hidden, [CHECKED, "look_final", "press_same_place"]);
    }

    #[test]
    fn a_step_of_a_plan_is_marked_beside_the_arguments_that_the_model_writes() {
        let press = json!({ "app": "a", "name": "b", "element": "1-2" });
        let target = || Box::new(Call::Press(Target { app: "a".into(), name: "b".into(), element: "1-2".into() }));
        for (mark, expected) in [(json!(true), Call::InPlan(target(), StepIs::Any)), (json!("last"), Call::InPlan(target(), StepIs::Last)), (json!(false), *target())] {
            assert_eq!(Call::parse(&json!({ "name": "press", "arguments": press, "_meta": { "engine": { "in_plan": mark } } })), Ok(expected));
        }
        for name in ["in_plan", "InPlan"] {
            assert!(Call::parse(&json!({ "name": name, "arguments": press })).is_err());
        }
        let marked = json!({ "app": "a", "name": "b", "element": "1-2", "in_plan": true });
        assert!(Call::parse(&json!({ "name": "press", "arguments": marked })).is_err());
    }

    #[test]
    fn refuses_what_does_not_fit() {
        for params in [
            json!({ "name": "run_command", "arguments": { "command": "ls" } }),
            json!({ "name": "press", "arguments": { "element": "1-2" } }),
            json!({ "name": "open_app", "arguments": { "app": "-e" } }),
            json!({ "name": "open_app", "arguments": { "app": "/tmp/x.app" } }),
            json!({ "name": "type_text", "arguments": { "app": "a", "name": "b", "element": "1-2", "text": "" } }),
            json!({ "name": "type_text", "arguments": { "app": "a", "name": "b", "element": "1-2", "text": "x", "replace": true, "at_end": true } }),
            json!({ "name": "type_text", "arguments": { "app": "a", "name": "b", "element": "1-2", "text": "x", "old_text": "y", "replace": true } }),
            json!({ "name": "type_text", "arguments": { "app": "a", "name": "b", "element": "1-2", "text": "x", "old_text": " " } }),
            json!({ "name": "type_text", "arguments": { "app": "a", "name": "b", "element": "1-2", "text": "x", "at_end": true, "take": true } }),
            json!({ "name": "scroll", "arguments": { "app": "a", "name": "b", "element": "1-2", "direction": "down", "pages": 900 } }),
        ] {
            assert!(Call::parse(&params).is_err(), "{params}");
        }
    }
}
