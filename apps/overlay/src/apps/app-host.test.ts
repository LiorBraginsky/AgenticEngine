import { test, expect, afterEach, beforeEach, spyOn, type Mock } from "bun:test";
import type { AppPayload } from "@agentic/protocol";
import { mountApp, APP_SANDBOX, type AppHostDeps, type MountedApp } from "./app-host.js";

const app: AppPayload = {
  connector_id: "weather",
  tool_name: "forecast",
  title: "Forecast <b>bold</b>",
  html: "<!doctype html><html><body><p>app</p></body></html>",
  csp: { connect_domains: ["https://api.example.com"], resource_domains: [] },
  tool_input: { city: "Oslo" },
  tool_result: { content: [{ type: "text", text: "sunny" }] },
};

interface FakeFrameWindow { posted: unknown[]; postMessage: (msg: unknown, origin: string) => void }
let fakeWin: FakeFrameWindow;
const iframeProto = window.HTMLIFrameElement.prototype;
const originalDescriptor = Object.getOwnPropertyDescriptor(iframeProto, "contentWindow");

let debugSpy: Mock<typeof console.debug> | undefined;
beforeEach(() => {
  debugSpy = spyOn(console, "debug").mockImplementation(() => {});
  const posted: unknown[] = [];
  fakeWin = { posted, postMessage: (msg) => { posted.push(msg); } };
  Object.defineProperty(iframeProto, "contentWindow", { configurable: true, get: () => fakeWin });
});

let mounted: MountedApp | undefined;
afterEach(() => {
  mounted?.destroy();
  mounted = undefined;
  document.body.replaceChildren();
  debugSpy?.mockRestore();
  if (originalDescriptor !== undefined) Object.defineProperty(iframeProto, "contentWindow", originalDescriptor);
});

function fromFrame(data: unknown, source: unknown = fakeWin): void {
  window.dispatchEvent(new window.MessageEvent("message", { data, source: source as Window }));
}

type Rpc = { jsonrpc: "2.0"; id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { message: string } };
const posted = () => fakeWin.posted as Rpc[];
const initialize = { jsonrpc: "2.0", id: 1, method: "ui/initialize", params: {
  protocolVersion: "2026-01-26", appInfo: { name: "test-app", version: "1.0.0" }, appCapabilities: {},
} };

function setup(overrides: Partial<AppHostDeps> = {}, shown: AppPayload = app) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  let dismissed = 0;
  let layouts = 0;
  const deps: AppHostDeps = {
    api: { callAppTool: async () => ({ kind: "unreachable" }), openLink: async () => ({ kind: "unreachable" }) },
    onDismiss: () => { dismissed += 1; },
    onLayoutChange: () => { layouts += 1; },
    screenHeight: () => 1000,
    prefersDark: () => false,
    ...overrides,
  };
  mounted = mountApp(host, shown, deps);
  return { host, get dismissed() { return dismissed; }, get layouts() { return layouts; } };
}

async function waitFor(cond: () => boolean, ms = 2000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error("waitFor: condition not met before deadline");
    await new Promise((r) => setTimeout(r, 5));
  }
}

test("mountApp: iframe is sandboxed with allow-scripts ONLY", () => {
  const { host } = setup();
  const iframe = host.querySelector("iframe");
  expect(iframe).not.toBeNull();
  expect(APP_SANDBOX).toBe("allow-scripts");
  expect(iframe!.getAttribute("sandbox")).toBe("allow-scripts");
  for (const forbidden of ["allow-same-origin", "allow-top-navigation", "allow-popups", "allow-forms"]) {
    expect(iframe!.getAttribute("sandbox")).not.toContain(forbidden);
  }
});

test("mountApp: srcdoc is set after the bridge connects, with the CSP meta first", async () => {
  const { host } = setup();
  const iframe = host.querySelector("iframe")!;
  expect(iframe.getAttribute("srcdoc")).toBeNull();
  await waitFor(() => iframe.getAttribute("srcdoc") !== null);
  const srcdoc = iframe.getAttribute("srcdoc")!;
  expect(srcdoc.startsWith("<!doctype html><meta http-equiv=\"Content-Security-Policy\"")).toBe(true);
  expect(srcdoc).toContain("connect-src https://api.example.com");
  expect(srcdoc).toContain("<p>app</p>");
});

test("mountApp: title is text, not markup", () => {
  const { host } = setup();
  expect(host.querySelector(".app-title")!.textContent).toBe("Forecast <b>bold</b>");
  expect(host.querySelector(".app-title b")).toBeNull();
});

test("mountApp: × Close calls onDismiss", () => {
  const s = setup();
  s.host.querySelector<HTMLButtonElement>(".cp-close")!.click();
  expect(s.dismissed).toBe(1);
});

test("mountApp: setText shows the text reply in the card as textContent", () => {
  const s = setup();
  const textEl = s.host.querySelector<HTMLElement>(".app-text")!;
  expect(textEl.hidden).toBe(true);
  mounted!.setText("<img src=x onerror=alert(1)> It is sunny.");
  expect(textEl.hidden).toBe(false);
  expect(textEl.textContent).toBe("<img src=x onerror=alert(1)> It is sunny.");
  expect(textEl.querySelector("img")).toBeNull();
  expect(s.layouts).toBeGreaterThan(0);
});

test("mountApp: destroy removes the iframe and is idempotent", () => {
  const { host } = setup();
  mounted!.destroy();
  mounted!.destroy();
  expect(host.querySelector("iframe")).toBeNull();
});

test("bridge: ui/initialize from the iframe gets host info + context; tool input/result follow initialized", async () => {
  setup({ prefersDark: () => true });
  await waitFor(() => document.querySelector("iframe")?.getAttribute("srcdoc") != null);
  fromFrame(initialize);
  await waitFor(() => posted().some((m) => m.id === 1));
  const reply = posted().find((m) => m.id === 1)!;
  expect(reply.result!["hostInfo"]).toEqual({ name: "AgenticEngine", version: "0.1.0" });
  const ctx = reply.result!["hostContext"] as Record<string, unknown>;
  expect(ctx["theme"]).toBe("dark");
  expect(ctx["displayMode"]).toBe("inline");
  const caps = reply.result!["hostCapabilities"] as Record<string, unknown>;
  expect(caps["message"]).toBeUndefined();
  expect(caps["updateModelContext"]).toBeUndefined();

  fromFrame({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} });
  await waitFor(() => posted().some((m) => m.method === "ui/notifications/tool-result"));
  const input = posted().find((m) => m.method === "ui/notifications/tool-input")!;
  expect(input.params).toEqual({ arguments: { city: "Oslo" } });
  const result = posted().find((m) => m.method === "ui/notifications/tool-result")!;
  expect(result.params!["content"]).toEqual([{ type: "text", text: "sunny" }]);
  expect(posted().indexOf(input)).toBeLessThan(posted().indexOf(result));
});

test("bridge: messages whose source is not the iframe's window are ignored", async () => {
  setup();
  await waitFor(() => document.querySelector("iframe")?.getAttribute("srcdoc") != null);
  fromFrame(initialize, { postMessage: () => {} });
  fromFrame(initialize, null);
  fromFrame({ ...initialize, id: 2 });
  await waitFor(() => posted().some((m) => m.id === 2));
  expect(posted().some((m) => m.id === 1)).toBe(false);
});

test("bridge: tools/call goes to the daemon for the shown connector; ui/message is refused", async () => {
  const calls: unknown[] = [];
  setup({
    api: {
      callAppTool: async (req) => { calls.push(req); return { kind: "ok", data: { content: [{ type: "text", text: "ok" }] } }; },
      openLink: async () => ({ kind: "ok", data: undefined }),
    },
  });
  await waitFor(() => document.querySelector("iframe")?.getAttribute("srcdoc") != null);
  fromFrame(initialize);
  fromFrame({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} });
  await waitFor(() => posted().some((m) => m.method === "ui/notifications/tool-result"));
  fromFrame({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "refresh", arguments: { x: 1 } } });
  fromFrame({ jsonrpc: "2.0", id: 8, method: "ui/message", params: { role: "user", content: [{ type: "text", text: "hi" }] } });
  await waitFor(() => posted().some((m) => m.id === 7) && posted().some((m) => m.id === 8));
  expect(calls).toEqual([{ connector_id: "weather", tool_name: "refresh", arguments: { x: 1 } }]);
  expect(posted().find((m) => m.id === 7)!.result!["content"]).toEqual([{ type: "text", text: "ok" }]);
  const refused = posted().find((m) => m.id === 8)!;
  expect(refused.result).toBeUndefined();
  expect(refused.error).toBeDefined();
});

test("bridge: size-changed resizes the iframe (clamped) and asks for a layout pass", async () => {
  const s = setup({ screenHeight: () => 1000 });
  const iframe = document.querySelector("iframe")!;
  await waitFor(() => iframe.getAttribute("srcdoc") != null);
  fromFrame(initialize);
  fromFrame({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} });
  const before = s.layouts;
  fromFrame({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height: 99999 } });
  await waitFor(() => s.layouts > before);
  expect(iframe.style.height).toBe("626px");
});

test("bridge: destroy closes the bridge — the old frame's messages get no reply", async () => {
  const s1 = setup();
  await waitFor(() => s1.host.querySelector("iframe")?.getAttribute("srcdoc") != null);
  const oldWin = fakeWin;
  mounted!.destroy();
  const posted2: unknown[] = [];
  fakeWin = { posted: posted2, postMessage: (msg) => { posted2.push(msg); } };
  const s2 = setup();
  await waitFor(() => s2.host.querySelector("iframe")?.getAttribute("srcdoc") != null);
  fromFrame(initialize, oldWin);
  fromFrame({ ...initialize, id: 2 }, fakeWin);
  await waitFor(() => (posted2 as Rpc[]).some((m) => m.id === 2));
  expect((oldWin.posted as Rpc[]).some((m) => m.id === 1)).toBe(false);
});

test("mountApp: the card names the connector the app comes from, as text", () => {
  const { host } = setup();
  const source = host.querySelector(".app-header .app-source");
  expect(source?.textContent).toBe("via weather");
});

test("mountApp: a third-party app keeps the opaque frame (light scheme, like its white background) and its via badge", async () => {
  const { host } = setup({ prefersDark: () => true });
  const card = host.querySelector(".app-card")!;
  expect(card.classList.contains("app-card-first-party")).toBe(false);
  expect(host.querySelector(".app-source")!.textContent).toBe("via weather");
  expect(host.querySelector<HTMLIFrameElement>("iframe")!.style.colorScheme).toBe("light");
  fromFrame(initialize);
  await waitFor(() => posted().some((m) => m.id === 1));
  const reply = posted().find((m) => m.id === 1)!;
  expect((reply.result as { hostContext: { theme: string } }).hostContext.theme).toBe("dark");
});

test("mountApp: the Engine's own card (connector engine) is first-party: no via badge, frame scheme = widget theme", () => {
  const h = document.createElement("div");
  document.body.appendChild(h);
  mounted = mountApp(h, { ...app, connector_id: "engine", title: "Approval needed" }, {
    api: { callAppTool: async () => ({ kind: "unreachable" }), openLink: async () => ({ kind: "unreachable" }) },
    onDismiss: () => {}, onLayoutChange: () => {}, screenHeight: () => 1000, prefersDark: () => true,
  });
  expect(h.querySelector(".app-card")!.classList.contains("app-card-first-party")).toBe(true);
  expect(h.querySelector(".app-source")).toBeNull();
  expect(h.querySelector<HTMLIFrameElement>("iframe")!.style.colorScheme).toBe("dark");
});

test("mountApp: the close control is a labelled icon button", () => {
  const { host } = setup();
  const close = host.querySelector<HTMLButtonElement>(".cp-close")!;
  expect(close.getAttribute("aria-label")).toBe("Close");
  expect(close.type).toBe("button");
  expect(close.querySelector("svg")).not.toBeNull();
});

const styleOf = (rpc: Rpc | undefined, at: "result" | "params"): unknown => {
  const sent = at === "result" ? rpc?.result?.["hostContext"] as Record<string, unknown> | undefined : rpc?.params;
  return sent?.["styles"];
};
const contextChanges = (): Rpc[] => posted().filter((m) => m.method === "ui/notifications/host-context-changed");

test("bridge: Engine's own card gets the cards' colours, and gets them again when they or the theme change", async () => {
  let dark = false;
  let colors: Record<string, string> = { "--color-background-inverse": "oklch(0.46 0.1 35)" };
  const { host } = setup({ prefersDark: () => dark, cardColors: () => colors }, { ...app, connector_id: "engine" });
  await waitFor(() => host.querySelector("iframe")!.getAttribute("srcdoc") !== null);
  fromFrame(initialize);
  await waitFor(() => posted().some((m) => m.id === 1));
  expect(styleOf(posted().find((m) => m.id === 1), "result")).toEqual({ variables: colors });
  mounted!.refreshLook();
  colors = { "--color-background-inverse": "oklch(0.82 0.1 200)" };
  dark = true;
  mounted!.refreshLook();
  await waitFor(() => contextChanges().length > 0);
  expect(contextChanges()).toHaveLength(1);
  expect(contextChanges()[0]!.params).toEqual({ theme: "dark", styles: { variables: colors } });
  expect(host.querySelector("iframe")!.style.colorScheme).toBe("dark");
});

test("bridge: a third-party app is never told the window's colours", async () => {
  let dark = false;
  const { host } = setup({ prefersDark: () => dark, cardColors: () => ({ "--color-background-inverse": "oklch(0.46 0.1 35)" }) });
  await waitFor(() => host.querySelector("iframe")!.getAttribute("srcdoc") !== null);
  fromFrame(initialize);
  await waitFor(() => posted().some((m) => m.id === 1));
  expect(styleOf(posted().find((m) => m.id === 1), "result")).toBeUndefined();
  dark = true;
  mounted!.refreshLook();
  fromFrame({ jsonrpc: "2.0", id: 2, method: "ping", params: {} });
  await waitFor(() => posted().some((m) => m.id === 2));
  expect(contextChanges()).toEqual([]);
  expect(host.querySelector("iframe")!.style.colorScheme).toBe("light");
});
