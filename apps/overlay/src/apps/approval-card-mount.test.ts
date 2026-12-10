/**
 * The first-party approval card (ADR-0022 §5) through the overlay's REAL host: mountApp builds the
 * srcdoc (CSP meta first, no network) and the card's tools/call is pinned to connector "engine".
 * The card HTML and payload come from the daemon's own builder (producer → consumer). The card's
 * script itself runs in packages/daemon/src/connectors/approval-card.test.ts. happy-dom gives
 * iframes no contentWindow, so a fake one is installed (as in app-host.test.ts).
 */
import { afterEach, beforeEach, expect, spyOn, test, type Mock } from "bun:test";
import type { AppPayload } from "@agentic/protocol";
import { FIRST_PARTY_CONNECTOR_ID, mountApp, type MountedApp } from "./app-host.js";
import { ENGINE_CONNECTOR_ID } from "../../../../packages/daemon/src/connectors/naming.js";
import { APPROVAL_CARD_HTML, approvalCardApp } from "../../../../packages/daemon/src/connectors/approval-card.js";
import { PendingApprovals } from "../../../../packages/daemon/src/connectors/approvals.js";

type Rpc = { jsonrpc: "2.0"; id?: number; method?: string; params?: Record<string, unknown>; result?: unknown };

async function waitFor(cond: () => boolean, ms = 2000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error("waitFor: condition not met before deadline");
    await new Promise((r) => setTimeout(r, 5));
  }
}

const pending = new PendingApprovals().create({
  threadId: "t1",
  connectorId: "fixture",
  connectorName: "Fixture",
  toolName: "delete_file",
  arguments: { path: "/tmp/x" },
});
const app = approvalCardApp(pending)!;


let mounted: MountedApp | undefined;
let debugSpy: Mock<typeof console.debug> | undefined;
const iframeProto = window.HTMLIFrameElement.prototype;
const originalDescriptor = Object.getOwnPropertyDescriptor(iframeProto, "contentWindow");
let frameWin: { posted: unknown[]; postMessage: (m: unknown) => void };
beforeEach(() => {
  debugSpy = spyOn(console, "debug").mockImplementation(() => {});
  frameWin = { posted: [], postMessage: (m) => frameWin.posted.push(m) };
  Object.defineProperty(iframeProto, "contentWindow", { configurable: true, get: () => frameWin });
});
afterEach(() => {
  mounted?.destroy();
  mounted = undefined;
  document.body.replaceChildren();
  debugSpy?.mockRestore();
  if (originalDescriptor !== undefined) Object.defineProperty(iframeProto, "contentWindow", originalDescriptor);
});

test("overlay: mountApp renders the card (CSP meta first, no network), and its tools/call is pinned to connector engine", async () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const appCalls: unknown[] = [];
  const payload: AppPayload = app.app;
  mounted = mountApp(host, payload, {
    api: {
      callAppTool: async (req) => (appCalls.push(req), { kind: "ok", data: { content: [{ type: "text", text: "deleted" }] } }),
      openLink: async () => ({ kind: "unreachable" }),
    },
    onDismiss: () => {},
    onLayoutChange: () => {},
    screenHeight: () => 1000,
    prefersDark: () => false,
  });
  const iframe = host.querySelector("iframe")!;
  await waitFor(() => (iframe.getAttribute("srcdoc") ?? "").length > 0);
  const srcdoc = iframe.getAttribute("srcdoc")!;
  expect(srcdoc.startsWith("<!doctype html><meta http-equiv=\"Content-Security-Policy\"")).toBe(true);
  expect(srcdoc).toContain("connect-src &#39;none&#39;"); // attribute-escaped
  expect(srcdoc).toContain(APPROVAL_CARD_HTML.slice("<!doctype html>".length));
  expect(iframe.getAttribute("sandbox")).toBe("allow-scripts");
  expect(host.querySelector(".app-error")).toBeNull();
  expect(host.querySelector(".app-title")!.textContent).toBe("Approval needed");

  // The card's Allow, as the host sees it: tools/call → the daemon route with connector "engine".
  const send = (data: unknown) => window.dispatchEvent(new window.MessageEvent("message", { data, source: frameWin as unknown as Window }));
  send({ jsonrpc: "2.0", id: 1, method: "ui/initialize", params: { protocolVersion: "2026-01-26", appInfo: { name: "agentic-engine-approval", version: "1.0.0" }, appCapabilities: {} } });
  await waitFor(() => frameWin.posted.some((m) => (m as Rpc).id === 1));
  send({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} });
  await waitFor(() => frameWin.posted.some((m) => (m as Rpc).method === "ui/notifications/tool-input"));
  const input = frameWin.posted.find((m) => (m as Rpc).method === "ui/notifications/tool-input") as Rpc;
  expect(input.params).toEqual({ arguments: payload.tool_input });
  send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "approve", arguments: { approval_id: pending.id } } });
  await waitFor(() => frameWin.posted.some((m) => (m as Rpc).id === 2));
  expect(appCalls).toEqual([{ connector_id: "engine", tool_name: "approve", arguments: { approval_id: pending.id } }]);
  expect((frameWin.posted.find((m) => (m as Rpc).id === 2) as Rpc).result).toEqual({ content: [{ type: "text", text: "deleted" }] });
});

test("the overlay's first-party id is the daemon's reserved Engine connector id", () => {
  expect(FIRST_PARTY_CONNECTOR_ID).toBe(ENGINE_CONNECTOR_ID);
  expect(app.app.connector_id).toBe(FIRST_PARTY_CONNECTOR_ID);
});
