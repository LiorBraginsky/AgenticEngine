/**
 * The approval card's own script (ADR-0022 §5), run for real in a happy-dom window with script
 * evaluation on: the MCP Apps handshake, rendering the untrusted names/args as TEXT, the
 * Allow / Deny buttons' tools/call, single use, and messages from other windows ignored.
 * The overlay half (mountApp + buildAppSrcdoc) is apps/overlay/src/apps/approval-card-mount.test.ts.
 * Real WKWebView sandbox/CSP enforcement still needs a live demo.
 */
import { afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { APPROVAL_CARD_HTML, approvalCardApp } from "./approval-card.js";
import { PendingApprovals } from "./approvals.js";

type Rpc = { jsonrpc: "2.0"; id?: number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: unknown };

const opened: Window[] = [];
afterEach(async () => {
  for (const w of opened.splice(0)) await w.happyDOM.close();
});

async function waitFor(cond: () => boolean, ms = 2000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error("waitFor: condition not met before deadline");
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** Loads the card with a fake parent that records what the card posts. */
function loadCard() {
  // Script evaluation runs only the card's own constant script (APPROVAL_CARD_HTML), never third-party code.
  const win = new Window({ settings: { enableJavaScriptEvaluation: true, suppressInsecureJavaScriptEnvironmentWarning: true } });
  opened.push(win);
  const posted: Rpc[] = [];
  const parent = { postMessage: (msg: Rpc) => posted.push(structuredClone(msg)) };
  Object.defineProperty(win, "parent", { configurable: true, get: () => parent });
  win.document.write(APPROVAL_CARD_HTML);
  const fromHost = (data: unknown, source: unknown = parent) =>
    win.dispatchEvent(new win.MessageEvent("message", { data, source: source as never }));
  const $ = (id: string) => win.document.getElementById(id) as unknown as { textContent: string; disabled?: boolean; hidden?: boolean; className: string; click(): void };
  return { win, posted, fromHost, $ };
}

const pending = new PendingApprovals().create({
  threadId: "t1",
  connectorId: "fixture",
  connectorName: "Fixture <b>bold</b>",
  toolName: "delete_file",
  arguments: { path: "<img src=x onerror=alert(1)>" },
});
const app = approvalCardApp(pending)!;

async function initialized(c: ReturnType<typeof loadCard>) {
  await waitFor(() => c.posted.some((m) => m.method === "ui/initialize"));
  const init = c.posted.find((m) => m.method === "ui/initialize")!;
  expect(init.params).toMatchObject({ protocolVersion: "2026-01-26", appInfo: { name: "agentic-engine-approval" } });
  c.fromHost({ jsonrpc: "2.0", id: init.id, result: { protocolVersion: "2026-01-26", hostInfo: { name: "h", version: "1" }, hostCapabilities: {}, hostContext: {} } });
  await waitFor(() => c.posted.some((m) => m.method === "ui/notifications/initialized"));
  c.fromHost({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: app.app.tool_input } });
}

test("handshake, then the untrusted names and arguments render as text; buttons wait for the tool input", async () => {
  const c = loadCard();
  expect(c.$("allow").disabled).toBe(true);
  await initialized(c);
  expect(c.$("connector").textContent).toBe("Fixture <b>bold</b>");
  expect(c.$("tool").textContent).toBe("delete_file");
  expect(c.$("args").textContent).toBe("path: <img src=x onerror=alert(1)>");
  expect(c.win.document.querySelector("img")).toBeNull();
  expect(c.win.document.querySelector("b")).toBeNull();
  expect(c.$("allow").disabled).toBe(false);
  expect(c.posted.some((m) => m.method === "ui/notifications/size-changed")).toBe(true);
});

test("Allow → one tools/call approve with the approval id; a second click does nothing; the result shows", async () => {
  const c = loadCard();
  await initialized(c);
  c.$("allow").click();
  c.$("allow").click();
  c.$("deny").click();
  const calls = c.posted.filter((m) => m.method === "tools/call");
  expect(calls).toHaveLength(1);
  expect(calls[0]!.params).toEqual({ name: "approve", arguments: { approval_id: pending.id } });
  c.fromHost({ jsonrpc: "2.0", id: calls[0]!.id, result: { content: [{ type: "text", text: "deleted" }] } });
  await waitFor(() => c.$("status").textContent === "deleted");
  expect(c.$("btns").hidden).toBe(true);
  expect(c.$("status").className).toBe("");
});

test("Deny → tools/call deny; an error result is shown as an error", async () => {
  const c = loadCard();
  await initialized(c);
  c.$("deny").click();
  const call = c.posted.find((m) => m.method === "tools/call")!;
  expect(call.params).toEqual({ name: "deny", arguments: { approval_id: pending.id } });
  c.fromHost({ jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: "The connector or tool was not found." }], isError: true } });
  await waitFor(() => c.$("status").className === "err");
  expect(c.$("status").textContent).toBe("The connector or tool was not found.");
});

test("messages from any window other than the parent are ignored", async () => {
  const c = loadCard();
  await waitFor(() => c.posted.some((m) => m.method === "ui/initialize"));
  c.fromHost({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: app.app.tool_input } }, { other: true });
  expect(c.$("allow").disabled).toBe(true);
  expect(c.$("tool").textContent).toBe("");
});
