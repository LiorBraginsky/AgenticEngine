use serde_json::{json, Value};

use crate::calls::{Answered, Call, Failed, TOOLS};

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
            let Answered { result, on } = Call::parse(&params).map_or_else(|why| Answered { result: Err(Failed::new("bad_arguments", why)), on: None }, act);
            let (text, code) = match result {
                Ok(text) => (text, None),
                Err(Failed { code, why }) => (why, Some(code)),
            };
            json!({ "content": [{ "type": "text", "text": text }], "isError": code.is_some(), "_meta": { "engine": { "code": code, "on": on } } })
        }
        _ => return Some(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": "unknown method" } })),
    };
    Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(request: Value) -> Option<Value> {
        answer(&request.to_string(), &mut |call| match call {
            Call::ListWindows(_) => Answered { result: Ok("Notes".into()), on: None },
            Call::Press(_) => Answered { result: Ok("Pressed.".into()), on: Some("AXButton in page".into()) },
            _ => Answered { result: Err(Failed::new("not_found", "no")), on: None },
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
        let failed = ask(json!({ "jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": { "name": "press", "arguments": {} } })).expect("an answer");
        assert_eq!(failed["result"]["isError"], true);
        assert_eq!(failed["result"]["_meta"]["engine"]["code"], "bad_arguments");
        let missing = ask(json!({ "jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": { "name": "read_window" } })).expect("an answer");
        assert_eq!(missing["result"]["_meta"]["engine"]["code"], "not_found");
    }
}
