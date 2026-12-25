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
