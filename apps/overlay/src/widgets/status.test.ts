/**
 * DOM-harness tests for status renderers (Task 3.2).
 * Follows the text-reply.test.ts makeHost() pattern.
 */
import { test, expect } from "bun:test";
import { OFFLINE_HINT, OFFLINE_TITLE, parseRestartOutcome, renderLoader, renderStatus, restartMessage } from "./status.js";

function makeHost(): HTMLElement {
  const host = document.createElement("div");
  host.id = "widget-host";
  document.body.appendChild(host);
  return host;
}

// ---------------------------------------------------------------------------
// renderLoader
// ---------------------------------------------------------------------------
test("renderLoader produces a .status-loader inside the host", () => {
  const host = makeHost();
  renderLoader(host);
  const loader = host.querySelector(".status-loader");
  expect(loader).not.toBeNull();
});

test("renderLoader wraps content in .color-picker-widget dark-card chrome", () => {
  const host = makeHost();
  renderLoader(host);
  const card = host.querySelector(".color-picker-widget");
  expect(card).not.toBeNull();
});

test("renderLoader replaces previous content (host is cleared)", () => {
  const host = makeHost();
  renderLoader(host);
  renderLoader(host);
  // Only one .color-picker-widget should exist
  expect(host.querySelectorAll(".color-picker-widget").length).toBe(1);
});

// ---------------------------------------------------------------------------
// renderStatus — error variant
// ---------------------------------------------------------------------------
test("renderStatus error produces .status-card.status-error with textContent containing the message", () => {
  const host = makeHost();
  renderStatus(host, "error", "Something went wrong");
  const card = host.querySelector(".status-card.status-error");
  expect(card).not.toBeNull();
  expect(card!.textContent).toContain("Something went wrong");
});

test("renderStatus error wraps in .color-picker-widget dark-card chrome", () => {
  const host = makeHost();
  renderStatus(host, "error", "boom");
  expect(host.querySelector(".color-picker-widget")).not.toBeNull();
});

// ---------------------------------------------------------------------------
// renderStatus — timeout variant
// ---------------------------------------------------------------------------
test("renderStatus timeout produces .status-card.status-timeout with the message", () => {
  const host = makeHost();
  renderStatus(host, "timeout", "No response — the model is taking too long. Try again.");
  const card = host.querySelector(".status-card.status-timeout");
  expect(card).not.toBeNull();
  expect(card!.textContent).toContain("No response");
});

// ---------------------------------------------------------------------------
// renderStatus — cancelled variant
// ---------------------------------------------------------------------------
test("renderStatus cancelled produces .status-card.status-cancelled with the message", () => {
  const host = makeHost();
  renderStatus(host, "cancelled", "Cancelled");
  const card = host.querySelector(".status-card.status-cancelled");
  expect(card).not.toBeNull();
  expect(card!.textContent).toBe("Cancelled");
});

// ---------------------------------------------------------------------------
// XSS safety — textContent, NEVER innerHTML
// ---------------------------------------------------------------------------
test("renderStatus uses textContent not innerHTML (XSS safety)", () => {
  const host = makeHost();
  const xss = '<script>alert("xss")</script>';
  renderStatus(host, "error", xss);
  expect(host.querySelector("script")).toBeNull();
  expect(host.querySelector(".status-error")!.textContent).toBe(xss);
});

// ---------------------------------------------------------------------------
// replaceChildren
// ---------------------------------------------------------------------------
test("renderStatus replaces previous content on successive calls", () => {
  const host = makeHost();
  renderStatus(host, "error", "first");
  renderStatus(host, "cancelled", "second");
  expect(host.querySelectorAll(".color-picker-widget").length).toBe(1);
  expect(host.querySelector(".status-cancelled")).not.toBeNull();
});

// ---------------------------------------------------------------------------
// Offline card: "Engine isn't running" + Restart Engine (redesign v1, R-WGT error card)
// ---------------------------------------------------------------------------
async function settle(cond: () => boolean, ms = 1000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error("settle: condition not met before deadline");
    await new Promise((r) => setTimeout(r, 2));
  }
}

test("renderStatus without offline has no Restart button", () => {
  const host = makeHost();
  renderStatus(host, "error", "boom");
  expect(host.querySelector(".status-restart")).toBeNull();
  expect(host.querySelector(".status-title")!.textContent).toBe("boom");
});

test("offline card: title, hint, and Restart Engine calls restart once and shows the outcome", async () => {
  const host = makeHost();
  let calls = 0;
  let layouts = 0;
  renderStatus(host, "error", OFFLINE_TITLE, { restart: async () => { calls += 1; return "starting"; }, onLayoutChange: () => { layouts += 1; } });
  expect(host.querySelector(".status-title")!.textContent).toBe(OFFLINE_TITLE);
  const hint = host.querySelector(".status-sub")!;
  expect(hint.textContent).toBe(OFFLINE_HINT);
  const btn = host.querySelector<HTMLButtonElement>(".status-restart")!;
  expect(btn.textContent).toBe("Restart Engine");
  btn.click();
  btn.click();
  await settle(() => hint.textContent === restartMessage("starting"));
  expect(calls).toBe(1);
  expect(btn.disabled).toBe(true);
  expect(layouts).toBe(2); // "Starting Engine…", then the outcome
});

test("offline card: a failed or refused restart can be tried again; a thrown call reads as unavailable", async () => {
  const host = makeHost();
  let n = 0;
  renderStatus(host, "error", OFFLINE_TITLE, {
    restart: async () => { n += 1; if (n === 1) throw new Error("ipc"); return "failed"; },
  });
  const hint = host.querySelector(".status-sub")!;
  const btn = host.querySelector<HTMLButtonElement>(".status-restart")!;
  btn.click();
  await settle(() => hint.textContent === restartMessage("unavailable"));
  expect(btn.disabled).toBe(false);
  btn.click();
  await settle(() => hint.textContent === restartMessage("failed"));
  expect(btn.disabled).toBe(false);
});

test("parseRestartOutcome accepts the four outcomes and maps anything else to unavailable", () => {
  expect(parseRestartOutcome("starting")).toBe("starting");
  expect(parseRestartOutcome("running")).toBe("running");
  expect(parseRestartOutcome("failed")).toBe("failed");
  expect(parseRestartOutcome("unavailable")).toBe("unavailable");
  expect(parseRestartOutcome("rm -rf")).toBe("unavailable");
  expect(parseRestartOutcome(undefined)).toBe("unavailable");
});
