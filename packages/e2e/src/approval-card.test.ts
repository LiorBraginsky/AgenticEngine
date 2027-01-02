import { afterAll, afterEach, expect, test } from "bun:test";
import { approvalCardArgs } from "@agentic/contracts";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, settled } from "./harness.js";

const T = 60_000;
let engine: Engine | undefined;

afterEach(async () => {
  const e = engine;
  engine = undefined;
  await e?.stop();
}, CLEANUP_LIMIT_MS);
afterAll(async () => { await closeBrowser(); });

test("the approval card holds the whole letter: names first, the rest by scrolling, the buttons in place", async () => {
  const e = (engine = await Engine.start());
  const widget = await e.open("widget", "widget.html");
  await settled(widget);
  const body = `${"One more line of the letter.\n".repeat(400)}I accept the offer.`;
  const card = approvalCardArgs({ id: "a1", connectorName: "Mail", toolName: "send_mail", arguments: { to: "ana@example.com", body, bcc: "bo\u202E@example.com" } });
  await widget.evaluate((payload) => (globalThis as unknown as { __TAURI_INTERNALS__: { invoke(c: string, a: object): Promise<void> } }).__TAURI_INTERNALS__.invoke("plugin:event|emit", { event: "show-app", payload }), card);
  const frame = widget.frameLocator("#widget-content iframe");
  await frame.locator("#allow:enabled").waitFor();
  const args = frame.locator("#args");
  const text = (await args.textContent()) ?? "";
  expect(text.split("\n")[0]).toEndWith(": to, body, bcc");
  expect(text).toContain("I accept the offer.\nbcc: bo\uFFFD@example.com");
  const box = await args.evaluate((node) => {
    const el = node as unknown as { clientHeight: number; scrollHeight: number; scrollTop: number };
    el.scrollTop = el.scrollHeight;
    return { height: el.clientHeight, atEnd: el.scrollTop + el.clientHeight >= el.scrollHeight - 1, scrolled: el.scrollTop > 0 };
  });
  expect(box.height).toBeLessThanOrEqual(160);
  expect({ atEnd: box.atEnd, scrolled: box.scrolled }).toEqual({ atEnd: true, scrolled: true });
  expect(await frame.locator("#allow").isVisible()).toBe(true);
}, T);

test("Deny stands in one column from card to card, and every button that allows something is to its right", async () => {
  const e = (engine = await Engine.start());
  const widget = await e.open("widget", "widget.html");
  await settled(widget);
  const places: { left: number; right: number; yes: number }[] = [];
  for (const kind of [undefined, "send", "turn_on", "work"]) {
    const card = approvalCardArgs({ id: `a-${kind}`, connectorName: "Mail", toolName: "send_mail", arguments: { to: "ana@example.com" }, ...(kind === undefined ? {} : { kind, card: { ask: `Ask ${kind}?`, note: "" } }) });
    await widget.evaluate((payload) => (globalThis as unknown as { __TAURI_INTERNALS__: { invoke(c: string, a: object): Promise<void> } }).__TAURI_INTERNALS__.invoke("plugin:event|emit", { event: "show-app", payload }), card);
    const frame = widget.frameLocator("#widget-content iframe").last();
    await frame.getByRole("heading", { name: kind === undefined ? "Send mail?" : `Ask ${kind}?` }).waitFor();
    await frame.locator("#allow:enabled").waitFor();
    await e.shot(widget, `approval-${kind ?? "once"}`);
    const [deny, ...yes] = await frame.locator("button:visible").evaluateAll((all) => all.map((b) => b.getBoundingClientRect()).map(({ left, right }) => ({ left, right })));
    places.push({ ...deny!, yes: Math.min(...yes.map((b) => b.left)) });
  }
  expect(new Set(places.map((p) => p.left)).size).toBe(1);
  expect(Math.min(...places.map((p) => p.yes))).toBeGreaterThan(Math.max(...places.map((p) => p.right)));
}, T);
