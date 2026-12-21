# Connectors

The user connects an MCP server (a connector). Once it is ready, Engine uses its read-only tools on
its own. An action, such as sending a message, waits for the user's Allow on an approval card, and
then runs exactly once.

## Sub-features

- `F6.add`: `POST /connectors` with an http transport answers 201, and the connector reaches `ready` with its tools.
- `F6.read`: a read tool runs during a turn, and its result, marked as untrusted data, is in the answer.
- `F6.approval`: an action shows the `engine` approval card instead of running.
- `F6.allow-once`: Allow runs the action once. A second Allow on the same approval answers 404 and runs nothing.
- `F6.oauth` (manual): a connector that needs OAuth sign-in reaches `ready` after the browser sign-in.
- `F6.widget-ui` (manual in the stand-in): the approval card's buttons inside the widget window.

## How to get to it (user POV)

- Settings → Connectors → add a server, or ask Engine to connect one.
- Ask "look up … in my notebook" (a read), or "send … a message" (an action, which shows the Allow card in the widget).

## Driving it with verify.ts

Preconditions:

- `doctor` is all PASS. The flow starts its own loopback MCP server (`packages/e2e/src/safety-net/mcp-server.ts`, with tools `look_up` and `send_message`).

Steps:

- **Add (`F6.add`).**
  - Run `bun packages/e2e/src/verify/verify.ts drive F6`.
  - It sends `POST /connectors {"name":"Notebook","transport":{"type":"http","url":<server>,"headers":{}}}`.
  - Observe: 201, then `GET /connectors` shows `status: "ready"` with its tools.
  - Evidence: `F6/connector-add.json`, `F6/connectors.json`.
- **Read (`F6.read`).** It asks `Look up the spare key in my notebook.` Observe: the answer contains `under the blue pot`, and the server saw one `look_up` call. Evidence: `F6/ws-read.jsonl`.
- **Action (`F6.approval`, `F6.allow-once`).**
  - It asks `Send Anna a message that I am running late.`
  - Observe: an app card from connector `engine` with an `approval_id`, and the server saw no new call.
  - It sends `POST /connectors/apps/call {"connector_id":"engine","tool_name":"approve","arguments":{"approval_id":…}}`. Observe: 200, then one `send_message` call.
  - It sends the same request again. Observe: 404, and still one `send_message`.
  - Evidence: `F6/ws-action.jsonl`, `F6/allow.json`, `F6/allow-again.json`, `F6/mcp-calls.json`.
- **OAuth (`F6.oauth`).** Manual: connect a test account that uses OAuth, sign in in the browser, and check that the status is `ready` and a tool call works.

## Gotchas

- Read and action tools are told apart by the server's tool annotations. A server without annotations makes every tool an action.
- Tool names reach the model prefixed with the connector. Match them by suffix (`…look_up`).
- Connector tool output is wrapped as `UNTRUSTED DATA from connector <name>`. Assert on the content, not on the exact wrapper.
