import { afterAll, afterEach, expect, test } from "bun:test";
import type { Locator, Page, WebSocketRoute } from "playwright-core";
import { VOICE_WS_PATH } from "@agentic/voice-wire";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, settled, waitFor } from "./harness.js";
import { micShim } from "./mic-shim.js";
import { UNPAINTED_ORB } from "./tauri-shim.js";

const T = 60_000;
const TV = "I told you not to go there alone. They had been waiting for us since early morning.";
const SAID = "Two things: the design review at three, and a letter that has been waiting since yesterday.";
const MONITOR = { name: "one", scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 1440, height: 900 }, workArea: { position: { x: 0, y: 25 }, size: { width: 1440, height: 875 } } };
let engine: Engine | undefined;

afterEach(async () => {
  const e = engine;
  engine = undefined;
  if (e) {
    const errors = [...e.pageErrors.values()].flat();
    await e.stop();
    expect(errors).toEqual([]);
  }
}, CLEANUP_LIMIT_MS);
afterAll(async () => { await closeBrowser(); });

const deliver = (page: Page, event: string, payload: unknown): Promise<void> =>
  page.evaluate(([ev, p]) => (globalThis as unknown as { __e2eDeliver(e: string, p: unknown): void }).__e2eDeliver(ev, p), [event, payload] as const);

interface Pill { main: Page; pill: Locator; say(...frames: object[]): void; answers(): unknown[] }

async function openPill(style: "captions" | "compact", look: "voice-only" | "orb" = "voice-only"): Promise<Pill> {
  const e = (engine = await Engine.start({
    initScripts: [micShim(), UNPAINTED_ORB, `localStorage.setItem("engine.ui.onboarded", "1")`],
    env: { AGENTIC_VOICE: "1", AGENTIC_VOICE_PREWARM: "0" },
  }));
  for (const [cmd, answer] of Object.entries({ cursor_position: { x: 700, y: 400 }, primary_monitor: MONITOR, available_monitors: [MONITOR], current_monitor: MONITOR, scale_factor: 1 })) e.handlers.set(`plugin:window|${cmd}`, () => answer);
  const heard: { type: string }[] = [];
  let voice: WebSocketRoute | undefined;
  await e.context.routeWebSocket((url) => url.pathname === VOICE_WS_PATH, (ws) => {
    voice = ws;
    ws.onMessage((m) => { if (typeof m === "string") heard.push(JSON.parse(m) as { type: string }); });
  });
  await e.context.clock.install();
  const main = await e.open("main", "index.html");
  await main.getByPlaceholder("Ask Engine anything…").waitFor();
  await waitFor("the mute state read", () => e.callsOf("voice_muted").length > 0 || undefined);
  await deliver(main, "presence-pref", { mode: look });
  await deliver(main, "appearance-pref", { theme: "system", pill: { position: "top-right", custom: null, style } });
  await settled(main);
  await deliver(main, "voice-hotkey", null);
  const pill = main.locator(look === "orb" ? "#companion" : "#voice-pill");
  await pill.waitFor();
  await waitFor("the voice socket", () => heard.some((m) => m.type === "voice_start") || undefined);
  await main.setViewportSize(look === "orb" ? { width: 240, height: 280 } : { width: 380, height: 106 });
  return {
    main,
    pill,
    say: (...frames) => { for (const f of frames) voice!.send(JSON.stringify(f)); },
    answers: () => heard.filter((m) => m.type === "answer_skipped"),
  };
}

const skip = (id: string, text: string): object => ({ type: "turn_skipped", turn_id: id, text });
const LISTENING = { type: "voice_state", state: "listening" };

for (const style of ["captions", "compact"] as const) {
  test(`${style === "compact" ? "one line saved by an older Engine, shown as two" : "two lines"}: a skipped phrase is one cut line with its whole button in view; the mouse and the keyboard answer it`, async () => {
    const { main, pill, say, answers } = await openPill(style);
    const answer = pill.getByRole("button", { name: /^Answer: / });
    say({ type: "voice_state", state: "hearing" }, { type: "user_partial", text: "I told you not to go" });
    await pill.getByText("I told you not to go").waitFor();
    const size = await pill.boundingBox();
    expect((await pill.locator(".vp-text").boundingBox())!.height).toBe(40);
    say(skip("t1", TV), LISTENING);
    await answer.waitFor();
    expect(await answer.getAttribute("aria-label")).toBe(`Answer: ${TV}`);
    expect(await pill.locator(".vp-status").isVisible()).toBe(false);
    const line = await pill.getByText(TV, { exact: true }).evaluate((n) => {
      const { clientWidth, scrollWidth, clientHeight } = n as unknown as { clientWidth: number; scrollWidth: number; clientHeight: number };
      return { cut: scrollWidth > clientWidth, clientHeight };
    });
    expect(line).toEqual({ cut: true, clientHeight: 20 });
    const button = (await answer.boundingBox())!;
    const text = (await pill.locator(".vp-text").boundingBox())!;
    expect(button.height).toBe(24);
    expect([button.y >= text.y, button.y + button.height <= text.y + text.height, button.x + button.width <= text.x + text.width]).toEqual([true, true, true]);
    expect(await pill.boundingBox()).toEqual(size);

    await answer.click();
    await waitFor("the answer asked for", () => answers().length > 0 || undefined);
    await answer.waitFor({ state: "hidden" });
    expect(await pill.locator('.vp-line[data-age="0"]').textContent()).toBe(TV);

    say(skip("t2", "Two."));
    await answer.waitFor();
    await main.locator(".vp-stop").focus();
    await main.keyboard.press("Tab");
    await main.keyboard.press("Enter");
    await waitFor("the second answer asked for", () => answers().length > 1 || undefined);
    expect(answers()).toEqual([{ type: "answer_skipped", turn_id: "t1" }, { type: "answer_skipped", turn_id: "t2" }]);
  }, T);
}

test("the orb: a skipped phrase is one cut line in the bubble, also under Engine's words, and its button answers it", async () => {
  const { pill: companion, say, answers } = await openPill("captions", "orb");
  const bubble = companion.locator(".cp-bubble");
  const answer = bubble.getByRole("button", { name: /^Answer: / });
  const fits = async (): Promise<boolean[]> => {
    const [b, a] = [(await bubble.boundingBox())!, (await answer.boundingBox())!];
    return [a.y >= b.y, a.y + a.height <= b.y + b.height, a.x + a.width <= b.x + b.width, b.y + b.height <= 280];
  };
  say(LISTENING, skip("t1", TV));
  await answer.waitFor();
  const line = bubble.getByText(TV, { exact: true });
  expect((await line.boundingBox())!.height).toBe(20);
  expect(await fits()).toEqual([true, true, true, true]);
  await answer.click();
  await waitFor("the answer asked for", () => answers().length > 0 || undefined);
  await answer.waitFor({ state: "hidden" });

  say({ type: "voice_state", state: "speaking" }, { type: "speak_text", turn_id: "r1", text: SAID });
  await bubble.getByText(SAID).waitFor();
  say(skip("t2", "Two."));
  await answer.waitFor();
  expect(await fits()).toEqual([true, true, true, true]);
  await answer.click();
  await waitFor("the second answer asked for", () => answers().length > 1 || undefined);
  expect(answers()).toEqual([{ type: "answer_skipped", turn_id: "t1" }, { type: "answer_skipped", turn_id: "t2" }]);
}, T);

test("six seconds after the last skipped phrase the pill listens again", async () => {
  const { main, pill, say } = await openPill("captions");
  say(LISTENING, skip("t1", "One."));
  await pill.getByText("One.", { exact: true }).waitFor();
  await main.clock.runFor(4_000);
  say(skip("t2", "Two."));
  await pill.getByText("Two.", { exact: true }).waitFor();
  expect(await pill.getByText("One.", { exact: true }).count()).toBe(0);
  await main.clock.runFor(4_000);
  expect(await pill.getByText("Two.", { exact: true }).isVisible()).toBe(true);
  await main.clock.runFor(2_000);
  await pill.locator(".vp-status").waitFor();
  expect(await pill.getByRole("button", { name: /^Answer/ }).count()).toBe(0);
}, T);
