use mac_windows::geometry::Rect;
use serde::Serialize;
use serde_json::{json, Value};

use crate::calls::{Answered, Call, Failed, Look, CHECKED, TOOLS};
use crate::place::Line;

#[derive(Serialize)]
pub struct InFront {
    pub app: String,
    pub window: i64,
}

#[derive(Serialize)]
pub struct Moved {
    pub from: InFront,
    pub to: Option<InFront>,
}

const PROTOCOL: &str = "2025-06-18";

pub fn answer(line: &str, act: &mut dyn FnMut(Call) -> Answered) -> Option<Value> {
    let Ok(request) = serde_json::from_str::<Value>(line) else {
        return Some(json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": "not JSON" } }));
    };
    let id = request.get("id").filter(|id| !id.is_null())?.clone();
    let params = request.get("params").cloned().unwrap_or_default();
    let result = match request["method"].as_str().unwrap_or_default() {
        "initialize" => json!({
            "protocolVersion": params["protocolVersion"].as_str().unwrap_or(PROTOCOL),
            "capabilities": { "tools": { "listChanged": false } },
            "serverInfo": { "name": "mac-control", "version": env!("CARGO_PKG_VERSION") },
        }),
        "ping" => json!({}),
        "tools/list" => json!({ "tools": serde_json::from_str::<Value>(TOOLS).unwrap_or_default() }),
        "tools/call" => {
            let Answered { result, on, app, moved, look, lines, holds, same_page, went_out, stopped, unread } = Call::parse(&params).map_or_else(|why| Answered::only(Err(Failed::new("bad_arguments", why))), act);
            let (text, code) = match result {
                Ok(text) => (text, None),
                Err(Failed { code, why }) => (why, Some(code)),
            };
            let mut engine = match look {
                Some(look) if code.is_none() => json!({ "code": code, "on": on, "look": look, "lines": lines, "holds": holds }),
                Some(look) => json!({ "code": code, "on": on, "look": look, "then": CHECKED }),
                None => json!({ "code": code, "on": on }),
            };
            if let Some(app) = app {
                engine["app"] = json!(app);
            }
            if let Some(moved) = moved {
                engine["moved"] = json!(moved);
            }
            if let Some(same) = same_page {
                engine["same_page"] = json!(same);
            }
            if went_out {
                engine["went_out"] = json!(true);
            }
            if let Some(why) = stopped {
                engine["stopped"] = json!(why);
            }
            if let Some(what) = unread {
                engine["unread"] = json!(what);
            }
            json!({ "content": [{ "type": "text", "text": text }], "isError": code.is_some(), "_meta": { "engine": engine } })
        }
        _ => return Some(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": "unknown method" } })),
    };
    Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

pub fn working_at(rect: Option<&Rect>) -> Value {
    json!({ "jsonrpc": "2.0", "method": "notifications/engine/working_at", "params": { "rect": rect } })
}

pub fn foreseen(look: &Look, lines: &[Line], holds: Option<&str>) -> Value {
    json!({ "jsonrpc": "2.0", "method": "notifications/engine/foreseen", "params": { "look": look, "lines": lines, "holds": holds } })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calls::StepIs;

    fn ask(request: Value) -> Option<Value> {
        answer(&request.to_string(), &mut |call| match call {
            Call::ListWindows(_) => Answered::only(Ok("Notes".into())),
            Call::Press(_) => Answered { on: Some("AXButton in page".into()), app: Some("com.apple.mail".into()), ..Answered::only(Ok("Pressed.".into())) },
            _ => Answered::only(Err(Failed::new("not_found", "no"))),
        })
    }

    #[test]
    fn speaks_the_protocol() {
        let hello = ask(json!({ "jsonrpc": "2.0", "id": 0, "method": "initialize", "params": { "protocolVersion": "2025-11-25" } })).expect("an answer");
        assert_eq!(hello["result"]["protocolVersion"], "2025-11-25");
        assert_eq!(ask(json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })), None);
        assert_eq!(ask(json!({ "jsonrpc": "2.0", "id": 1, "method": "nope" })).expect("an answer")["error"]["code"], -32601);
        assert!(ask(json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" })).expect("an answer")["result"]["tools"].is_array());
    }

    #[test]
    fn tells_a_done_call_from_a_failed_one() {
        let done = ask(json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": { "name": "list_windows" } })).expect("an answer");
        assert_eq!(done["result"], json!({ "content": [{ "type": "text", "text": "Notes" }], "isError": false, "_meta": { "engine": { "code": null, "on": null } } }));
        let press = json!({ "name": "press", "arguments": { "app": "a", "name": "b", "element": "1-2" } });
        let pressed = ask(json!({ "jsonrpc": "2.0", "id": 6, "method": "tools/call", "params": press })).expect("an answer");
        assert_eq!(pressed["result"]["_meta"]["engine"]["on"], "AXButton in page");
        assert_eq!(pressed["result"]["_meta"]["engine"]["app"], "com.apple.mail");
        let failed = ask(json!({ "jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": { "name": "press", "arguments": {} } })).expect("an answer");
        assert_eq!(failed["result"]["isError"], true);
        assert_eq!(failed["result"]["_meta"]["engine"]["code"], "bad_arguments");
        let missing = ask(json!({ "jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": { "name": "read_window" } })).expect("an answer");
        assert_eq!(missing["result"]["_meta"]["engine"]["code"], "not_found");
    }
    #[test]
    fn a_move_to_another_window_is_told_in_the_words_the_daemon_knows() {
        let call = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": "switch_to", "arguments": { "app": "Notes" } } });
        let moved = || Moved { from: InFront { app: "TextEdit".into(), window: 41 }, to: Some(InFront { app: "Notes".into(), window: 52 }) };
        let told = answer(&call.to_string(), &mut |_| Answered { app: Some("com.apple.Notes".into()), moved: Some(moved()), ..Answered::only(Ok("It is in front now.".into())) }).expect("an answer");
        let known: Value = serde_json::from_str(include_str!("../fixtures/moved.json")).expect("json");
        assert_eq!(told["result"], known);
    }

    #[test]
    fn a_second_look_is_asked_for_in_the_words_the_daemon_knows() {
        let look = Look { app: "Safari".into(), window: "Shop".into(), page: "https://shop.example/basket".into(), role: "AXButton".into(), name: "Buy now".into(), around: vec!["Total: 40 EUR".into()] };
        let press = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": "press", "arguments": { "app": "Safari", "name": "Buy now", "element": "1-2" } } });
        let asked = answer(&press.to_string(), &mut |_| Answered { on: Some("AXButton in page".into()), look: Some(look.clone()), ..Answered::only(Err(Failed::new("second_look", "Nothing was pressed."))) }).expect("an answer");
        let known: Value = serde_json::from_str(include_str!("../fixtures/second-look.json")).expect("json");
        assert_eq!(asked["result"], known);
    }

    #[test]
    fn a_look_before_a_card_is_told_in_the_words_the_daemon_knows() {
        let look = Look { app: "Chats".into(), window: "Chats".into(), page: "https://chat.example/".into(), role: "AXButton".into(), name: "Send".into(), around: vec!["Type a message".into()] };
        let lines = vec![Line { id: "00000000000000a0".into(), text: "Chats".into() }, Line { id: "00000000000000a1".into(), text: "Ann".into() }];
        let call = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": "look_final", "arguments": { "app": "Chats", "name": "Send", "element": "1-4" } } });
        let told = answer(&call.to_string(), &mut |_| Answered { on: Some("AXButton in page".into()), look: Some(look.clone()), lines: lines.clone(), holds: Some("I come at 5".into()), ..Answered::only(Ok("Looked.".into())) }).expect("an answer");
        let known: Value = serde_json::from_str(include_str!("../fixtures/look-final.json")).expect("json");
        assert_eq!(told["result"], known);
    }

    #[test]
    fn a_step_of_a_plan_tells_if_the_page_is_still_the_same() {
        let call = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": "type_text", "arguments": { "app": "Chats", "name": "Message", "element": "1-3", "text": "I come at 5" }, "_meta": { "engine": { "in_plan": true } } } });
        let told = answer(&call.to_string(), &mut |call| {
            assert!(matches!(call, Call::InPlan(..)));
            Answered { on: Some("AXTextArea in page".into()), same_page: Some(true), ..Answered::only(Ok("Typed.".into())) }
        });
        let known: Value = serde_json::from_str(include_str!("../fixtures/step-of-a-plan.json")).expect("json");
        assert_eq!(told.expect("an answer")["result"], known);
    }

    #[test]
    fn a_send_that_the_window_shows_is_told_as_gone_out() {
        let call = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": "press_final", "arguments": { "app": "Chats", "name": "Send", "element": "1-4" }, "_meta": { "engine": { "in_plan": "last" } } } });
        let told = answer(&call.to_string(), &mut |_| Answered { on: Some("AXButton in page".into()), same_page: Some(false), went_out: true, ..Answered::only(Ok("Pressed.".into())) });
        let known: Value = serde_json::from_str(include_str!("../fixtures/went-out.json")).expect("json");
        assert_eq!(told.expect("an answer")["result"], known);
    }

    #[test]
    fn what_the_next_press_will_find_is_told_in_the_words_the_daemon_knows() {
        let look = Look { app: "Chats".into(), window: "Chats".into(), page: "https://chat.example/".into(), role: "AXButton".into(), name: "Send".into(), around: vec!["Type a message".into()] };
        let lines = vec![Line { id: "00000000000000a0".into(), text: "Chats".into() }, Line { id: "00000000000000a1".into(), text: "Ann".into() }];
        let known: Value = serde_json::from_str(include_str!("../fixtures/foreseen.json")).expect("json");
        assert_eq!(foreseen(&look, &lines, Some("I come at 5")), known);
    }

    #[test]
    fn only_a_step_before_the_last_one_is_told_which_press_comes_next() {
        let call = |mark: Value| Call::parse(&json!({ "name": "type_text", "arguments": { "app": "Chats", "name": "Message", "element": "1-3", "text": "I come at 5" }, "_meta": { "engine": mark } }));
        let next = json!({ "element": "1-4", "by_enter": false });
        assert!(matches!(call(json!({ "in_plan": true, "next": next })), Ok(Call::InPlan(_, StepIs::Before(n))) if n.element == "1-4" && !n.by_enter));
        for mark in [json!({ "in_plan": true }), json!({ "in_plan": true, "next": { "element": 4 } })] {
            assert!(matches!(call(mark), Ok(Call::InPlan(_, StepIs::Any))));
        }
        assert!(matches!(call(json!({ "in_plan": "last", "next": next })), Ok(Call::InPlan(_, StepIs::Last))));
    }

    #[test]
    fn a_plan_that_stops_tells_why_and_what_could_not_be_read() {
        let call = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": "type_text", "arguments": { "app": "Chats", "name": "Message", "element": "1-3", "text": "I come at 5" }, "_meta": { "engine": { "in_plan": true } } } });
        let told = answer(&call.to_string(), &mut |_| Answered { on: Some("AXTextArea in page".into()), same_page: Some(false), stopped: Some("unread"), unread: Some("AXGroup/AXApplicationLog 46% holds 3 in page".into()), ..Answered::only(Ok("Typed.".into())) });
        let known: Value = serde_json::from_str(include_str!("../fixtures/stopped-plan.json")).expect("json");
        assert_eq!(told.expect("an answer")["result"], known);
    }

    #[test]
    fn the_element_it_works_with_is_told_without_an_answer() {
        let known: Value = serde_json::from_str(include_str!("../fixtures/working-at.json")).expect("json");
        assert_eq!(working_at(Some(&Rect { x: 10.5, y: 20.0, w: 300.0, h: 24.0 })), known);
        assert_eq!(working_at(None)["params"], json!({ "rect": null }));
    }
}
