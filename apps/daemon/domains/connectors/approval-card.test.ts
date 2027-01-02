import { afterEach, expect, test } from "bun:test";
import { APPROVAL_SETTLE_MS } from "@agentic/contracts";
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

function loadCard() {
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

async function initialized(c: ReturnType<typeof loadCard>, hostContext: Record<string, unknown> = {}) {
  await waitFor(() => c.posted.some((m) => m.method === "ui/initialize"));
  const init = c.posted.find((m) => m.method === "ui/initialize")!;
  expect(init.params).toMatchObject({ protocolVersion: "2026-01-26", appInfo: { name: "agentic-engine-approval" } });
  c.fromHost({ jsonrpc: "2.0", id: init.id, result: { protocolVersion: "2026-01-26", hostInfo: { name: "h", version: "1" }, hostCapabilities: {}, hostContext } });
  await waitFor(() => c.posted.some((m) => m.method === "ui/notifications/initialized"));
  c.fromHost({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: app.app.tool_input } });
}

const pressable = (c: ReturnType<typeof loadCard>): Promise<void> => waitFor(() => !c.win.document.getElementById("allow")!.hasAttribute("aria-disabled"));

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

test("the question and the connector's reply are shown as text, never parsed as HTML", async () => {
  const markup = "<img src=x onerror=alert(1)>";
  const c = loadCard();
  await initialized(c);
  c.fromHost({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: { ...app.app.tool_input, tool_name: markup } } });
  expect(c.$("heading").textContent).toBe(`${markup}?`);
  await pressable(c);
  c.$("allow").click();
  const call = c.posted.find((m) => m.method === "tools/call")!;
  c.fromHost({ jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: `done ${markup}` }] } });
  await waitFor(() => c.$("status").textContent !== "Running\u2026");
  expect(c.$("status").textContent).toBe(`done ${markup}`);
  expect(c.win.document.querySelector("img")).toBeNull();
});

test("Allow → one tools/call approve with the approval id; a second click does nothing; the result shows", async () => {
  const c = loadCard();
  await initialized(c);
  await pressable(c);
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
  await pressable(c);
  c.$("deny").click();
  const call = c.posted.find((m) => m.method === "tools/call")!;
  expect(call.params).toEqual({ name: "deny", arguments: { approval_id: pending.id } });
  c.fromHost({ jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: "The connector or tool was not found." }], isError: true } });
  await waitFor(() => c.$("status").className === "err");
  expect(c.$("status").textContent).toBe("The connector or tool was not found.");
});

test("an answered card does not explain Always allow any more", async () => {
  const c = loadCard();
  await initialized(c);
  await pressable(c);
  expect(c.$("always-note").hidden).toBe(false);
  c.$("deny").click();
  c.fromHost({ jsonrpc: "2.0", id: c.posted.find((m) => m.method === "tools/call")!.id, result: { content: [] } });
  await waitFor(() => c.$("btns").hidden === true);
  expect([c.$("status").textContent, c.$("always-note").hidden]).toEqual(["Cancelled. Nothing ran.", true]);
});

test("messages from any window other than the parent are ignored", async () => {
  const c = loadCard();
  await waitFor(() => c.posted.some((m) => m.method === "ui/initialize"));
  c.fromHost({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: app.app.tool_input } }, { other: true });
  expect(c.$("allow").disabled).toBe(true);
  expect(c.$("tool").textContent).toBe("");
});

test("the tool name becomes a readable question; the exact name stays under Action", async () => {
  const c = loadCard();
  await initialized(c);
  expect(c.$("heading").textContent).toBe("Delete file?");
  expect(c.$("tool").textContent).toBe("delete_file");
});

test("the card takes the host theme from ui/initialize; nothing else can set it", async () => {
  const c = loadCard();
  const root = c.win.document.documentElement;
  expect(root.getAttribute("data-theme")).toBe("light");
  await initialized(c, { theme: "dark" });
  expect(root.getAttribute("data-theme")).toBe("dark");
  const c2 = loadCard();
  await initialized(c2, { theme: "<script>" });
  expect(c2.win.document.documentElement.getAttribute("data-theme")).toBe("light");
});

test("the card paints its own text colour for both themes on a transparent page", () => {
  const css = APPROVAL_CARD_HTML.slice(APPROVAL_CARD_HTML.indexOf("<style>"), APPROVAL_CARD_HTML.indexOf("</style>"));
  expect(css).toMatch(/html, body \{ background: transparent; \}/);
  expect(css).toMatch(/body \{[^}]*color: var\(--text\)/);
  expect(css.match(/--text: #/g)?.length).toBe(2);
  expect(css).toContain(':root[data-theme="dark"]');
});

test("the card says that Always allow counts for tasks too", () => {
  expect(loadCard().win.document.querySelector(".note")?.textContent).toBe("“Always allow” lets Engine use this tool without asking, here and in tasks.");
});

test.each([["mac", false], ["work", true], ["turn_on", true], ["send", true], ["final", true]])("on a card of kind %s the line about Always allow is there only together with its button", async (kind, hidden) => {
  const c = loadCard();
  await initialized(c);
  c.fromHost({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: { ...app.app.tool_input, kind } } });
  expect([c.$("always").hidden, c.$("always-note").hidden]).toEqual([hidden, hidden]);
});

test("Always allow → one tools/call approve_always with the approval id; every button locks", async () => {
  const c = loadCard();
  await initialized(c);
  expect(c.$("always").disabled).toBe(false);
  await pressable(c);
  c.$("always").click();
  c.$("allow").click();
  const calls = c.posted.filter((m) => m.method === "tools/call");
  expect(calls).toHaveLength(1);
  expect(calls[0]!.params).toEqual({ name: "approve_always", arguments: { approval_id: pending.id } });
  expect(c.$("always").disabled).toBe(true);
  expect(c.$("allow").disabled).toBe(true);
  expect(c.$("deny").disabled).toBe(true);
  expect(c.$("status").textContent).toBe("Running\u2026");
});

test("the card takes only the colours it knows, follows a change, and drops them when the host takes them back", async () => {
  const c = loadCard();
  const style = c.win.document.documentElement.style;
  const own = (name: string): string => style.getPropertyValue(name);
  await initialized(c, { theme: "light", styles: { variables: { "--color-background-inverse": "oklch(0.46 0.1 35)", "--color-text-primary": 7, "--bad": "red", "--line": "red" } } });
  expect([own("--sys-accent"), own("--text"), own("--bad"), own("--line")]).toEqual(["oklch(0.46 0.1 35)", "", "", ""]);
  const changed = (params: unknown, source?: unknown): unknown => c.fromHost({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params }, source);
  changed({ theme: "dark", styles: { variables: { "--color-background-inverse": "red" } } }, { postMessage: () => {} });
  expect([own("--sys-accent"), c.win.document.documentElement.getAttribute("data-theme")]).toEqual(["oklch(0.46 0.1 35)", "light"]);
  changed({ theme: "dark" });
  expect([own("--sys-accent"), c.win.document.documentElement.getAttribute("data-theme")]).toEqual(["oklch(0.46 0.1 35)", "dark"]);
  changed({ styles: { variables: {} } });
  expect(own("--sys-accent")).toBe("");
});

test("the card takes the app's fonts, sizes and corner, and tells its new height when they change", async () => {
  const c = loadCard();
  const own = (name: string): string => c.win.document.documentElement.style.getPropertyValue(name);
  await initialized(c, { theme: "light", styles: { variables: { "--font-text-md-size": "15px", "--border-radius-sm": "9px", "--font-weight-bold": "900" } } });
  expect([own("--size"), own("--radius"), own("--size-small"), own("--font-weight-bold")]).toEqual(["15px", "9px", "", ""]);
  const told = (): number => c.posted.filter((m) => m.method === "ui/notifications/size-changed").length;
  const before = told();
  c.fromHost({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: { styles: { variables: { "--font-text-md-size": "18px", "--font-sans": `${"A, ".repeat(100)}serif` } } } });
  expect([own("--size"), own("--radius"), own("--font"), told()]).toEqual(["18px", "", "", before + 1]);
});

test("presses meant for the card before never answer a new card, until they pause for half a second", async () => {
  const c = loadCard();
  await initialized(c);
  const calls = (): unknown[] => c.posted.filter((m) => m.method === "tools/call").map((m) => m.params?.["name"]);
  const until = Date.now() + APPROVAL_SETTLE_MS * 1.5;
  await waitFor(() => (c.$("always").click(), Date.now() > until));
  const last = Date.now();
  expect(calls()).toEqual([]);
  await pressable(c);
  expect(Date.now() - last).toBeGreaterThan(APPROVAL_SETTLE_MS * 0.9);
  c.$("deny").click();
  expect(calls()).toEqual(["deny"]);
});

test("a press that began before the pause was over answers nothing, however late it is let go", async () => {
  for (const begin of ["pointerdown", "keydown"]) {
    const c = loadCard();
    await initialized(c);
    const allow = c.win.document.querySelector("button#allow") as unknown as InstanceType<typeof c.win.HTMLElement>;
    const press = (): unknown => allow.dispatchEvent(begin === "keydown" ? new c.win.KeyboardEvent(begin, { key: " ", bubbles: true }) : new c.win.Event(begin, { bubbles: true }));
    press();
    await pressable(c);
    allow.click();
    await pressable(c);
    expect(c.posted.some((m) => m.method === "tools/call")).toBe(false);
    press();
    allow.click();
    expect(c.posted.some((m) => m.method === "tools/call")).toBe(true);
  }
});
