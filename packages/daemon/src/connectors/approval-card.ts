/**
 * The first-party approval card (ADR-0022 §5): an MCP App of the Engine's own connector "engine",
 * shown through the unchanged `show_app` wire tool.
 *
 * The HTML is a CONSTANT written here. Nothing from a third party (connector name, tool name,
 * the model's arguments) is put into the markup: those travel only in `tool_input` over the app
 * bridge and the card's script renders them with textContent. The card has no network access
 * (CSP lists no domains); its buttons send the bridge's `tools/call` ("approve" / "deny" with
 * the approval id), which the overlay pins to connector "engine" and POSTs to
 * /connectors/apps/call, where the daemon runs or drops the ORIGINAL pending call.
 */
import { ShowAppArgs } from "@agentic/protocol";
import { ENGINE_CONNECTOR_ID } from "./naming.js";
import { summarizeArguments, type PendingApproval } from "./approvals.js";

export const APPROVAL_TOOL_NAME = "approval";
export const APPROVE_TOOL = "approve";
export const DENY_TOOL = "deny";
/** Constant, like the HTML: third-party names travel only in tool_input. */
export const APPROVAL_CARD_TITLE = "Approval needed";
/** The MCP Apps protocol version the card speaks (ext-apps LATEST_PROTOCOL_VERSION). */
const APPS_PROTOCOL_VERSION = "2026-01-26";

export const APPROVAL_CARD_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>Approval</title>
<style>
  :root { color-scheme: light dark; font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  body { margin: 0; padding: 4px 2px; }
  .k { opacity: .65; margin-right: 6px; }
  .row { margin: 2px 0; overflow-wrap: anywhere; }
  pre { margin: 6px 0; padding: 6px 8px; border-radius: 6px; background: rgba(127,127,127,.15);
        white-space: pre-wrap; overflow-wrap: anywhere; font: 12px/1.35 ui-monospace, Menlo, monospace; max-height: 140px; overflow: auto; }
  .btns { display: flex; gap: 8px; margin-top: 8px; }
  button { flex: 1; padding: 6px 10px; border-radius: 6px; border: 1px solid rgba(127,127,127,.4); font: inherit; cursor: pointer; }
  button#allow { background: #2563eb; border-color: #2563eb; color: #fff; }
  button:disabled { opacity: .5; cursor: default; }
  #status { margin-top: 8px; overflow-wrap: anywhere; }
  #status.err { color: #dc2626; }
</style></head>
<body>
  <div class="row"><span class="k">Connector</span><span id="connector"></span></div>
  <div class="row"><span class="k">Action</span><span id="tool"></span></div>
  <pre id="args"></pre>
  <div class="btns" id="btns"><button id="allow" type="button" disabled>Allow</button><button id="deny" type="button" disabled>Deny</button></div>
  <div id="status" role="status"></div>
<script>
(function () {
  "use strict";
  var nextId = 1, waiting = {}, approvalId = null, busy = false;
  var el = function (id) { return document.getElementById(id); };
  function post(msg) { window.parent.postMessage(msg, "*"); }
  function request(method, params) {
    var id = nextId++;
    post({ jsonrpc: "2.0", id: id, method: method, params: params });
    return new Promise(function (resolve, reject) { waiting[id] = { resolve: resolve, reject: reject }; });
  }
  function notify(method, params) { post({ jsonrpc: "2.0", method: method, params: params || {} }); }
  function resize() {
    notify("ui/notifications/size-changed", { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight });
  }
  function str(v, max) { return typeof v === "string" ? v.slice(0, max) : ""; }
  function setStatus(text, isError) {
    var s = el("status");
    s.textContent = text;
    s.className = isError ? "err" : "";
    resize();
  }
  function render(args) {
    if (!args || typeof args !== "object") return;
    if (typeof args.approval_id !== "string") return;
    approvalId = args.approval_id;
    el("connector").textContent = str(args.connector_name, 100);
    el("tool").textContent = str(args.tool_name, 128);
    el("args").textContent = str(args.arguments_summary, 600);
    el("allow").disabled = false;
    el("deny").disabled = false;
    resize();
  }
  function resultText(r) {
    var parts = [];
    var content = r && Array.isArray(r.content) ? r.content : [];
    for (var i = 0; i < content.length; i++) {
      var b = content[i];
      if (b && b.type === "text" && typeof b.text === "string") parts.push(b.text);
    }
    var t = parts.join(" ").replace(/\\s+/g, " ").trim();
    return t.length > 300 ? t.slice(0, 299) + "\\u2026" : t;
  }
  function answer(tool) {
    if (busy || approvalId === null) return;
    busy = true;
    el("allow").disabled = true;
    el("deny").disabled = true;
    setStatus(tool === "approve" ? "Running\\u2026" : "Cancelling\\u2026", false);
    request("tools/call", { name: tool, arguments: { approval_id: approvalId } }).then(function (r) {
      el("btns").hidden = true;
      var text = resultText(r);
      if (r && r.isError) setStatus(text || "It did not run.", true);
      else setStatus(text || (tool === "approve" ? "Done." : "Cancelled. Nothing ran."), false);
    }, function (e) {
      el("btns").hidden = true;
      setStatus("Could not reach the Engine" + (e && typeof e.message === "string" ? ": " + e.message.slice(0, 200) : "."), true);
    });
  }
  el("allow").addEventListener("click", function () { answer("approve"); });
  el("deny").addEventListener("click", function () { answer("deny"); });
  window.addEventListener("message", function (e) {
    if (e.source !== window.parent) return;
    var m = e.data;
    if (!m || typeof m !== "object" || m.jsonrpc !== "2.0") return;
    if (typeof m.method !== "string") {
      var w = waiting[m.id];
      if (!w) return;
      delete waiting[m.id];
      if (m.error) w.reject(m.error); else w.resolve(m.result);
      return;
    }
    if (m.method === "ui/notifications/tool-input") render(m.params && m.params.arguments);
    else if (m.id !== undefined) post({ jsonrpc: "2.0", id: m.id, result: {} });
  });
  request("ui/initialize", {
    appInfo: { name: "agentic-engine-approval", version: "1.0.0" },
    appCapabilities: {},
    protocolVersion: "${APPS_PROTOCOL_VERSION}"
  }).then(function () { notify("ui/notifications/initialized", {}); resize(); }, function () {
    setStatus("This card could not start.", true);
  });
})();
</script>
</body></html>
`;

/** The `show_app` args for a pending approval: constant HTML, the details only in tool_input. */
export function approvalCardApp(a: PendingApproval): ShowAppArgs | undefined {
  const args = {
    app: {
      connector_id: ENGINE_CONNECTOR_ID,
      tool_name: APPROVAL_TOOL_NAME,
      title: APPROVAL_CARD_TITLE,
      html: APPROVAL_CARD_HTML,
      csp: { connect_domains: [], resource_domains: [] },
      tool_input: {
        approval_id: a.id,
        connector_name: a.connectorName,
        tool_name: a.toolName,
        arguments_summary: summarizeArguments(a.arguments),
      },
      tool_result: { content: [{ type: "text", text: "Waiting for your approval." }] },
    },
  };
  const check = ShowAppArgs.safeParse(args);
  if (!check.success) {
    console.error("[connectors] approval card rejected:", check.error.issues[0]?.message ?? "invalid");
    return undefined;
  }
  return check.data;
}
