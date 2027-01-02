import { visibleName, visibleText } from "./visible-text.js";

export const ENGINE_CONNECTOR_ID = "engine";

export const APPROVAL_TOOL_NAME = "approval";
export const APPROVE_TOOL = "approve";
export const DENY_TOOL = "deny";
export const STOP_WORK_TOOL = "stop_control";
export const WORK_STATE_TOOL = "work_state";
export const APPROVE_ALWAYS_TOOL = "approve_always";
export const APPROVAL_CARD_TITLE = "Approval needed";
export const CARD_COLORS = {
  "--color-text-primary": "--text",
  "--color-text-secondary": "--text-2",
  "--color-text-danger": "--bad",
  "--color-text-inverse": "--accent-fg",
  "--color-background-inverse": "--sys-accent",
  "--color-background-secondary": "--sel",
  "--color-background-tertiary": "--ctl",
} as const;
export const CARD_SIZES = {
  "--font-sans": "--font",
  "--font-mono": "--mono",
  "--font-heading-sm-size": "--size-head",
  "--font-text-md-size": "--size",
  "--font-text-sm-size": "--size-small",
  "--border-radius-sm": "--radius",
} as const;
export const APPROVAL_SETTLE_MS = 500;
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
         font: 400 var(--size, 13px)/1.35 var(--font, -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif);
         -webkit-font-smoothing: antialiased; }
  .src { display: flex; align-items: center; gap: 6px; color: var(--text-2); font-weight: 500; font-size: var(--size-small, 12px); overflow-wrap: anywhere; }
  .src svg { flex: none; width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
  h1 { margin: 8px 0; font-size: var(--size-head, 15px); font-weight: 600; line-height: 1.35; color: var(--text); overflow-wrap: anywhere; }
  #note { margin: 0; color: var(--text-2); line-height: 1.4; overflow-wrap: anywhere; }
  [hidden] { display: none !important; }
  .kv { display: flex; gap: 12px; font-size: var(--size-small, 12px); line-height: 1.4; }
  .kv .k { flex: none; width: 56px; color: var(--text-2); }
  .kv .v { min-width: 0; color: var(--text); overflow-wrap: anywhere; font: var(--size-small, 12px)/1.4 var(--mono, ui-monospace, "SF Mono", Menlo, monospace); }
  pre { margin: 6px 0 0; padding: 8px 10px; border-radius: var(--radius, 6px); background: var(--sel); color: var(--text);
        white-space: pre-wrap; overflow-wrap: anywhere; font: var(--size-small, 12px)/1.4 var(--mono, ui-monospace, "SF Mono", Menlo, monospace); max-height: 140px; overflow: auto; }
  .note { margin: 10px 0 0; color: var(--text-2); font-size: var(--size-small, 12px); }
  .btns, .yes { display: flex; justify-content: flex-end; gap: 8px; }
  .btns { align-items: flex-end; margin-top: 12px; }
  .yes { flex: 1; flex-wrap: wrap; min-width: 0; }
  button { min-height: 24px; padding: 0 12px; white-space: nowrap; border: 0; border-radius: var(--radius, 6px); background: var(--ctl); color: var(--text);
           box-shadow: inset 0 0 0 .5px var(--ctl-line), 0 1px 1px rgba(0,0,0,.06); font-family: inherit; font-size: var(--size, 13px); font-weight: 500; line-height: 1; cursor: default; }
  button#allow { background: var(--sys-accent, var(--accent)); color: var(--accent-fg); box-shadow: none; }
  button:focus { outline: none; }
  button:focus-visible { outline: 2px solid var(--sys-accent, var(--accent)); outline-offset: 1px; }
  button:disabled { opacity: .45; }
  #status { margin-top: 10px; color: var(--text-2); font-size: var(--size-small, 12px); overflow-wrap: anywhere; }
  #status:empty { display: none; }
  #status.err { color: var(--bad); }
</style></head>
<body>
  <div class="src"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 7V3M15 7V3M6 7h12v4a6 6 0 0 1-12 0zM12 17v4"/></svg><span id="connector"></span></div>
  <h1 id="heading">Allow this action?</h1>
  <p id="note" hidden></p>
  <div class="kv" id="action"><span class="k">Action</span><span class="v" id="tool"></span></div>
  <pre id="args" tabindex="0"></pre>
  <p class="note" id="always-note">“Always allow” lets Engine use this tool without asking, here and in tasks.</p>
  <div class="btns" id="btns"><button id="deny" type="button" disabled>Deny</button><div class="yes"><button id="always" type="button" disabled title="Don't ask again for this action. Change it in Settings → Connectors.">Always allow</button><button id="allow" type="button" disabled>Allow once</button></div></div>
  <div id="status" role="status"></div>
<script>
(function () {
  "use strict";
  var nextId = 1, waiting = {}, approvalId = null, busy = false, pause = null, early = false;
  var LOOK = ${JSON.stringify({ ...CARD_COLORS, ...CARD_SIZES })};
  var el = function (id) { return document.getElementById(id); };
  var buttons = ["allow", "always", "deny"];
  function settle() {
    clearTimeout(pause);
    buttons.forEach(function (id) { el(id).setAttribute("aria-disabled", "true"); });
    pause = setTimeout(function () {
      pause = null;
      buttons.forEach(function (id) { el(id).removeAttribute("aria-disabled"); });
    }, ${APPROVAL_SETTLE_MS});
  }
  function post(msg) { window.parent.postMessage(msg, "*"); }
  function request(method, params) {
    var id = nextId++;
    post({ jsonrpc: "2.0", id: id, method: method, params: params });
    return new Promise(function (resolve, reject) { waiting[id] = { resolve: resolve, reject: reject }; });
  }
  function notify(method, params) { post({ jsonrpc: "2.0", method: method, params: params || {} }); }
  function resize() {
    notify("ui/notifications/size-changed", { width: document.documentElement.scrollWidth, height: Math.ceil(document.documentElement.getBoundingClientRect().height) || document.documentElement.scrollHeight });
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
    var given = ctx && ctx.styles && ctx.styles.variables;
    if (!given || typeof given !== "object") return;
    for (var name in LOOK) {
      if (typeof given[name] === "string" && given[name].length <= 200) document.documentElement.style.setProperty(LOOK[name], given[name]);
      else document.documentElement.style.removeProperty(LOOK[name]);
    }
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
    el("args").textContent = str(args.arguments_summary, Infinity);
    var kind = str(args.kind, 16), whole = kind === "work" || kind === "turn_on";
    if (str(args.ask, 120)) el("heading").textContent = str(args.ask, 120);
    el("note").textContent = str(args.note, 300);
    el("note").hidden = !str(args.note, 300);
    el("action").hidden = whole;
    el("args").hidden = whole;
    el("always").hidden = whole || kind === "final" || kind === "send";
    el("always-note").hidden = el("always").hidden;
    if (kind) el("allow").textContent = kind === "turn_on" ? "Turn on" : "Allow";
    if (kind === "turn_on") el("deny").textContent = "Not now";
    el("allow").disabled = false;
    el("always").disabled = false;
    el("deny").disabled = false;
    settle();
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
    if (pause !== null || early) { early = false; settle(); return; }
    busy = true;
    el("allow").disabled = true;
    el("always").disabled = true;
    el("deny").disabled = true;
    setStatus(tool === "deny" ? "Cancelling\\u2026" : "Running\\u2026", false);
    request("tools/call", { name: tool, arguments: { approval_id: approvalId } }).then(function (r) {
      el("btns").hidden = el("always-note").hidden = true;
      var text = resultText(r);
      if (r && r.isError) setStatus(text || "It did not run.", true);
      else setStatus(text || (tool === "deny" ? "Cancelled. Nothing ran." : "Done."), false);
    }, function (e) {
      el("btns").hidden = el("always-note").hidden = true;
      setStatus("Could not reach the Engine" + (e && typeof e.message === "string" ? ": " + e.message.slice(0, 200) : "."), true);
    });
  }
  setTheme({ theme: window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light" });
  el("btns").addEventListener("pointerdown", function () { early = pause !== null; });
  el("btns").addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") early = pause !== null || (e.repeat && early); });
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
    else if (m.method === "ui/notifications/host-context-changed") { setTheme(m.params); resize(); }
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

export const ARGS_SUMMARY_MAX_CHARS = 100_000;
const SHORT_LINES = 7;
const SHORT_CHARS = 300;

const counted = (n: number, what: string): string => `${n.toLocaleString("en-US")} ${what}${n === 1 ? "" : "s"}`;

export function summarizeArguments(args: Record<string, unknown>): string {
  const all = Object.entries(args).map(([name, v]) => ({ name: visibleName(name), value: visibleText(typeof v === "string" ? v : (JSON.stringify(v) ?? String(v))) }));
  if (all.length === 0) return "(no arguments)";
  const chars = all.reduce((n, a) => n + a.name.length + a.value.length, 0);
  const each = chars <= ARGS_SUMMARY_MAX_CHARS ? Infinity : Math.floor(ARGS_SUMMARY_MAX_CHARS / (2 * all.length));
  let missing = 0;
  const cut = (text: string): string => {
    const left = text.length - each;
    if (left <= 0) return text;
    missing += left;
    return `${text.slice(0, each)}… (${counted(left, "more character")} not shown)`;
  };
  const shown = all.map((a) => ({ name: cut(a.name), value: cut(a.value) }));
  const body = shown.map((a) => `${a.name}: ${a.value.replace(/\n/g, "\n  ")}`).join("\n");
  if (body.length <= SHORT_CHARS && body.split("\n").length <= SHORT_LINES) return body;
  const head = [
    ...(missing > 0 ? [`Too long to show in full: ${counted(missing, "character")} not shown.`] : []),
    `${counted(all.length, "argument")}, ${counted(chars, "character")}: ${shown.map((a) => a.name).join(", ")}`,
  ];
  return `${head.join("\n")}\n\n${body}`;
}

export interface ApprovalCardInput {
  id: string;
  connectorName: string;
  toolName: string;
  arguments: Record<string, unknown>;
  kind?: string;
  card?: { ask: string; note: string };
}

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
        connector_name: visibleName(a.connectorName),
        tool_name: visibleName(a.toolName),
        arguments_summary: summarizeArguments(a.arguments),
        ...(a.kind === undefined ? {} : { kind: a.kind }),
        ...a.card,
      },
      tool_result: { content: [{ type: "text", text: "Waiting for your approval." }] },
    },
  };
}
