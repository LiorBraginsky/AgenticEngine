/**
 * The first-party approval card (ADR-0022 §5): an MCP App of the Engine's own connector "engine",
 * shown through the unchanged `show_app` wire tool. The daemon builds it for a pending approval
 * (apps/daemon/domains/connectors/approval-card.ts validates it with the wire schema); the
 * overlay's dev gallery shows the same card.
 *
 * The HTML is a CONSTANT written here. Nothing from a third party (connector name, tool name,
 * the model's arguments) is put into the markup: those travel only in `tool_input` over the app
 * bridge and the card's script renders them with textContent. The card has no network access
 * (CSP lists no domains); its buttons send the bridge's `tools/call` ("approve" / "approve_always" / "deny" with
 * the approval id), which the overlay pins to connector "engine" and POSTs to
 * /connectors/apps/call, where the daemon runs or drops the ORIGINAL pending call.
 */

/**
 * The Engine's own first-party "connector" (ADR-0022 §5 approval card). No user connector may
 * take this id: the store never derives it and drops a record that carries it.
 */
export const ENGINE_CONNECTOR_ID = "engine";

export const APPROVAL_TOOL_NAME = "approval";
export const APPROVE_TOOL = "approve";
export const DENY_TOOL = "deny";
/** Runs the call like approve, then sets this tool of this connector to `auto` (revocable in Settings). */
export const APPROVE_ALWAYS_TOOL = "approve_always";
/** Constant, like the HTML: third-party names travel only in tool_input. */
export const APPROVAL_CARD_TITLE = "Approval needed";
/** The MCP Apps protocol version the card speaks (ext-apps LATEST_PROTOCOL_VERSION). */
const APPS_PROTOCOL_VERSION = "2026-01-26";

export const APPROVAL_CARD_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>Approval</title>
<style>
  /* Redesign v1 (board R-WGT, G-01..12). The card paints its OWN text colours for both themes
     on a transparent page, so it reads on the host's glass whatever the frame behind it is.
     Theme: data-theme, set from macOS appearance at load, then from the host (hostContext.theme). */
  :root {
    color-scheme: light;
    --text: #1c1b1a; --text-2: #6b6966; --text-3: #8f8c88;
    --sel: rgba(28,27,26,.06); --line: rgba(28,27,26,.09);
    --ctl: #ffffff; --ctl-line: rgba(28,27,26,.14);
    --accent: #007aff; --accent-fg: #ffffff; --bad: #c4271c;
  }
  :root[data-theme="dark"] {
    color-scheme: dark;
    --text: #edece9; --text-2: #a29f9a; --text-3: #7d7a76;
    --sel: rgba(255,255,255,.07); --line: rgba(255,255,255,.08);
    --ctl: #3a3a38; --ctl-line: rgba(255,255,255,.10);
    --accent: #0a84ff; --bad: #ff453a;
  }
  /* The macOS accent where WebKit exposes it (as tokens.css does), else the theme's blue. */
  @supports (color: -apple-system-control-accent) { :root { --sys-accent: -apple-system-control-accent; } }
  html, body { background: transparent; }
  body { margin: 0; padding: 2px 0 4px; color: var(--text);
         font: 400 13px/1.35 -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif;
         -webkit-font-smoothing: antialiased; }
  .src { display: flex; align-items: center; gap: 6px; color: var(--text-2); font-weight: 500; font-size: 12px; overflow-wrap: anywhere; }
  .src svg { flex: none; width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
  h1 { margin: 8px 0; font-size: 15px; font-weight: 600; line-height: 1.35; color: var(--text); overflow-wrap: anywhere; }
  .kv { display: flex; gap: 12px; font-size: 12.5px; line-height: 1.4; }
  .kv .k { flex: none; width: 56px; color: var(--text-2); }
  .kv .v { min-width: 0; color: var(--text); overflow-wrap: anywhere; font: 12px/1.4 ui-monospace, "SF Mono", Menlo, monospace; }
  pre { margin: 6px 0 0; padding: 8px 10px; border-radius: 6px; background: var(--sel); color: var(--text);
        white-space: pre-wrap; overflow-wrap: anywhere; font: 12px/1.4 ui-monospace, "SF Mono", Menlo, monospace; max-height: 140px; overflow: auto; }
  .btns { display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px; }
  button { height: 24px; padding: 0 12px; border: 0; border-radius: 6px; background: var(--ctl); color: var(--text);
           box-shadow: inset 0 0 0 .5px var(--ctl-line), 0 1px 1px rgba(0,0,0,.06); font-family: inherit; font-size: 13px; font-weight: 500; line-height: 1; cursor: default; }
  button#allow { background: var(--sys-accent, var(--accent)); color: var(--accent-fg); box-shadow: none; }
  button:focus { outline: none; }
  button:focus-visible { outline: 2px solid var(--sys-accent, var(--accent)); outline-offset: 1px; }
  button:disabled { opacity: .45; }
  #status { margin-top: 10px; color: var(--text-2); font-size: 12.5px; overflow-wrap: anywhere; }
  #status:empty { display: none; }
  #status.err { color: var(--bad); }
</style></head>
<body>
  <div class="src"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 7V3M15 7V3M6 7h12v4a6 6 0 0 1-12 0zM12 17v4"/></svg><span id="connector"></span></div>
  <h1 id="heading">Allow this action?</h1>
  <div class="kv"><span class="k">Action</span><span class="v" id="tool"></span></div>
  <pre id="args"></pre>
  <div class="btns" id="btns"><button id="deny" type="button" disabled>Deny</button><button id="always" type="button" disabled title="Don't ask again for this action. Change it in Settings → Connectors.">Always allow</button><button id="allow" type="button" disabled>Allow once</button></div>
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
  // "create_page" -> "Create page?": a readable question; the exact name stays under Action.
  function question(tool) {
    var words = tool.replace(/[_\\-.]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/\\s+/g, " ").trim().toLowerCase();
    return words.length === 0 ? "Allow this action?" : words.charAt(0).toUpperCase() + words.slice(1) + "?";
  }
  function setTheme(ctx) {
    var t = ctx && typeof ctx === "object" ? ctx.theme : undefined;
    if (t === "light" || t === "dark") document.documentElement.setAttribute("data-theme", t);
  }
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
    el("heading").textContent = question(str(args.tool_name, 128));
    el("args").textContent = str(args.arguments_summary, 600);
    el("allow").disabled = false;
    el("always").disabled = false;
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
    el("always").disabled = true;
    el("deny").disabled = true;
    setStatus(tool === "deny" ? "Cancelling\\u2026" : "Running\\u2026", false);
    request("tools/call", { name: tool, arguments: { approval_id: approvalId } }).then(function (r) {
      el("btns").hidden = true;
      var text = resultText(r);
      if (r && r.isError) setStatus(text || "It did not run.", true);
      else setStatus(text || (tool === "deny" ? "Cancelled. Nothing ran." : "Done."), false);
    }, function (e) {
      el("btns").hidden = true;
      setStatus("Could not reach the Engine" + (e && typeof e.message === "string" ? ": " + e.message.slice(0, 200) : "."), true);
    });
  }
  setTheme({ theme: window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light" });
  el("allow").addEventListener("click", function () { answer("approve"); });
  el("deny").addEventListener("click", function () { answer("deny"); });
  el("always").addEventListener("click", function () { answer("approve_always"); });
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
  }).then(function (r) { setTheme(r && r.hostContext); notify("ui/notifications/initialized", {}); resize(); }, function () {
    setStatus("This card could not start.", true);
  });
})();
</script>
</body></html>
`;

// ── What the card shows ───────────────────────────────────────────────────

export const ARGS_SUMMARY_MAX_CHARS = 600;
const ARG_VALUE_MAX_CHARS = 160;

function cut(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** A readable, bounded `key: value` summary of the call's arguments (plain text, never markup). */
export function summarizeArguments(args: Record<string, unknown>): string {
  const lines: string[] = [];
  for (const [k, v] of Object.entries(args)) {
    const value = typeof v === "string" ? v : (JSON.stringify(v) ?? String(v));
    lines.push(`${cut(k, 60)}: ${cut(value.replace(/\s+/g, " "), ARG_VALUE_MAX_CHARS)}`);
  }
  return lines.length === 0 ? "(no arguments)" : cut(lines.join("\n"), ARGS_SUMMARY_MAX_CHARS);
}

/** What the card needs from a pending approval (the daemon's PendingApproval has these fields). */
export interface ApprovalCardInput {
  id: string;
  connectorName: string;
  toolName: string;
  arguments: Record<string, unknown>;
}

/**
 * The `show_app` args for a pending approval, not yet checked against the wire schema:
 * constant HTML, the details only in tool_input.
 */
export function approvalCardArgs(a: ApprovalCardInput) {
  return {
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
}
