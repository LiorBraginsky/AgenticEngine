import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Page, Route } from "playwright-core";
import { fakeOpenAIFetch } from "../../../test-setup/model-fakes/fake-openai-fetch.js";
import { CLEANUP_LIMIT_MS, Engine, REPO_ROOT, closeBrowser, settled, waitFor, type EngineOptions } from "./harness.js";
import { micShim } from "./mic-shim.js";
import { UNPAINTED_ORB } from "./tauri-shim.js";

const T = 60_000;
const POLL_MS = 10_000;
const POLL_STEP_MS = 500;
const ACK_MS = 5_000;
const CONFIRMATION_MS = 1_200;
const GLIDE_OVER_MS = 700;
const WINDOWS = ["main", "widget", "settings", "memory"];
const FAKE_VOICE: EngineOptions = {
  initScripts: [micShim(), UNPAINTED_ORB],
  env: {
    AGENTIC_VOICE: "1",
    AGENTIC_VOICE_PREWARM: "0",
    AGENTIC_VOICE_WORKER_CMD: JSON.stringify(["python3", resolve(REPO_ROOT, "packages/voice-worker/voice_worker.py"), "--fake"]),
  },
};

const monitor = (x: number) => ({
  name: `at-${x}`, scaleFactor: 1, position: { x, y: 0 }, size: { width: 1440, height: 900 },
  workArea: { position: { x, y: 25 }, size: { width: 1440, height: 875 } },
});
const LEFT = monitor(0);
const RIGHT = monitor(1440);
const cardX = (m: typeof LEFT): number => m.workArea.position.x + 1440 - 360 - 12;
const CARD_Y = 25 + 24;

let engine: Engine | undefined;
const cleanups: (() => unknown)[] = [];

afterEach(async () => {
  const e = engine;
  engine = undefined;
  for (const done of cleanups.splice(0)) await done();
  if (e) {
    const errors = [...e.pageErrors].flatMap(([w, errs]) => errs.map((x) => `${w}: ${x}`));
    await e.stop();
    expect(errors).toEqual([]);
  }
}, CLEANUP_LIMIT_MS);
afterAll(async () => { await closeBrowser(); });

async function start(opts: EngineOptions = {}): Promise<Engine> {
  const e = await Engine.start(opts);
  engine = e;
  pointerOn(e, LEFT);
  e.handlers.set("plugin:window|primary_monitor", () => LEFT);
  e.handlers.set("plugin:window|available_monitors", () => [LEFT, RIGHT]);
  e.handlers.set("plugin:window|current_monitor", () => LEFT);
  e.handlers.set("plugin:window|scale_factor", () => 1);
  e.handlers.set("plugin:window|get_all_windows", () => WINDOWS);
  await e.context.addInitScript(POLL_TAP);
  await e.context.addInitScript(() => { (globalThis as unknown as { localStorage: Storage }).localStorage.setItem("engine.ui.onboarded", "1"); });
  return e;
}

function pointerOn(e: Engine, m: typeof LEFT): void {
  e.handlers.set("plugin:window|cursor_position", () => ({ x: m.position.x + 700, y: 400 }));
}

async function openMain(e: Engine): Promise<Page> {
  await e.context.clock.install();
  const main = await e.open("main", "index.html");
  await main.getByPlaceholder("Ask Engine anything…").waitFor();
  return main;
}

const deliver = (page: Page, event: string, payload: unknown): Promise<void> =>
  page.evaluate(([ev, p]) => (globalThis as unknown as { __e2eDeliver(e: string, p: unknown): void }).__e2eDeliver(ev, p), [event, payload] as const);

const sent = (e: Engine, event: string): Record<string, unknown>[] =>
  e.calls.filter((c) => c.from === "main" && c.cmd === "plugin:event|emit_to" && c.args.event === event).map((c) => c.args.payload as Record<string, unknown>);

const ofCard = (e: Engine, what: "show" | "hide"): number =>
  e.callsOf(`plugin:window|${what}`).filter((c) => c.from === "main" && c.args.label === "widget").length;

const cardPlaces = (e: Engine): { x: number; y: number }[] =>
  e.callsOf("plugin:window|set_position").filter((c) => c.from === "main" && c.args.label === "widget")
    .map((c) => (c.args.value as { Logical: { x: number; y: number } }).Logical);

function brain(ready: () => Promise<void>, settings: Record<string, unknown> = {}): EngineOptions {
  const fake = fakeOpenAIFetch([{ text: "Here is your answer." }]);
  const model = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (req) => {
      const body = await req.text();
      await ready();
      return fake.fetch(req.url, { method: req.method, headers: req.headers, body });
    },
  });
  cleanups.push(() => model.stop(true));
  return {
    llmProvider: null,
    settings: {
      version: 1,
      agent: "default",
      models: { brain: "openai-compat:fake-model@fake", fast: null, memory: null },
      endpoints: { fake: { baseUrl: `http://127.0.0.1:${model.port}/v1`, profile: "generic" } },
      ...settings,
    },
  };
}

async function ask(main: Page, text: string): Promise<void> {
  const input = main.getByPlaceholder("Ask Engine anything…");
  await input.fill(text);
  await input.press("Enter");
}

async function offer(e: Engine): Promise<void> {
  const res = await fetch(`http://127.0.0.1:${e.port}/proactive/offer`, {
    method: "POST",
    headers: { authorization: `Bearer ${e.token}`, "content-type": "application/json" },
    body: JSON.stringify({ trigger: { kind: "reminder", id: "c-1", label: "Call the bank" }, text: "You asked me to remind you to call the bank." }),
  });
  expect(res.status).toBe(202);
}

const POLL_TAP = `(() => {
  const real = window.fetch;
  const polls = { asked: 0, answered: 0, replies: [] };
  window.__e2ePolls = polls;
  window.fetch = async (url, init) => {
    if (new URL(url, location.href).pathname !== "/proactive") return real(url, init);
    polls.asked += 1;
    const nth = polls.asked - 1;
    polls.replies[nth] = "";
    const res = await real(url, init);
    polls.replies[nth] = await res.clone().text();
    polls.answered += 1;
    return res;
  };
})();`;

interface Polls { asked: number; answered: number; replies: string[] }
const pollsOf = (main: Page): Promise<Polls> => main.evaluate(() => (globalThis as unknown as { __e2ePolls: Polls }).__e2ePolls);

async function pollAnswered(main: Page): Promise<string> {
  const reply = await waitFor("the poll's reply", async () => {
    const p = await pollsOf(main);
    return p.answered === p.asked ? { text: p.replies.at(-1) ?? "" } : undefined;
  });
  await settled(main);
  return reply.text;
}

async function pause(main: Page): Promise<void> {
  await main.clock.pauseAt(Date.now() + 1_000);
  await pollAnswered(main);
}

async function poll(main: Page): Promise<string> {
  const before = (await pollsOf(main)).asked;
  await waitFor("the next poll", async () => {
    await main.clock.runFor(POLL_STEP_MS);
    return (await pollsOf(main)).asked > before || undefined;
  });
  return pollAnswered(main);
}

test("a Hebrew question is laid out from right to left, an English answer from left to right", async () => {
  const e = await start(brain(() => Promise.resolve()));
  const main = await openMain(e);
  await main.evaluate(() => { (globalThis as unknown as { dispatchEvent(e: Event): void }).dispatchEvent(new Event("focus")); });
  const direction = (css: string): Promise<string> =>
    main.locator(css).last().evaluate((n) => (globalThis as unknown as { getComputedStyle(n: unknown): { direction: string } }).getComputedStyle(n).direction);
  const field = main.locator("#query-input");
  await field.fill("שלום, מה שלומך?");
  await waitFor("the field from right to left", async () => (await direction("#query-input")) === "rtl" || undefined);
  await field.press("Enter");
  await main.locator(".pl-chat .turn-engine", { hasText: "Here is your answer." }).waitFor();
  await waitFor("the question from right to left", async () => (await direction(".pl-chat .turn-user")) === "rtl" || undefined);
  await waitFor("the answer from left to right", async () => (await direction(".pl-chat .turn-engine")) === "ltr" || undefined);
}, T);

const placesOf = (e: Engine, label: string): { x: number; y: number }[] =>
  e.callsOf("plugin:window|set_position").filter((c) => c.from === "main" && c.args.label === label)
    .map((c) => (c.args.value as { Logical: { x: number; y: number } }).Logical);

describe("a proactive card, from offer to close (main.ts)", () => {
  const SPEAK_FIRST = { settings: { proactivity: { speakFirst: "once" } } };
  const tokens = (e: Engine): unknown[] => sent(e, "show-proactive").map((p) => p["token"]);
  const drops = (e: Engine): unknown[] => sent(e, "proactive-drop").map((p) => p["token"]);

  async function cardSent(): Promise<{ e: Engine; main: Page; token: unknown }> {
    const e = await start(SPEAK_FIRST);
    const main = await openMain(e);
    await pause(main);
    await offer(e);
    await waitFor("the card sent to its window", async () => {
      if (tokens(e).length === 0) await poll(main);
      return tokens(e).length > 0 || undefined;
    });
    expect(tokens(e)).toHaveLength(1);
    expect(ofCard(e, "hide")).toBe(0);
    return { e, main, token: tokens(e)[0] };
  }

  async function comesBack(e: Engine, main: Page): Promise<void> {
    await waitFor("the card sent again", async () => {
      if (tokens(e).length < 2) await poll(main);
      return tokens(e).length === 2 || undefined;
    });
    expect(tokens(e)[1]).not.toBe(tokens(e)[0]);
  }

  test(`a card its window never confirms is taken back after ${ACK_MS} ms and offered again`, async () => {
    const { e, main, token } = await cardSent();
    await main.clock.runFor(ACK_MS - 1);
    await settled(main);
    expect(drops(e)).toEqual([]);
    await main.clock.runFor(1);
    await waitFor("the card taken back", () => drops(e).length > 0 || undefined);
    expect(drops(e)).toEqual([token]);
    await waitFor("its window hidden", () => ofCard(e, "hide") === 1 || undefined);
    await comesBack(e, main);
  }, T);

  test("a confirmed card stays for as long as the user leaves it", async () => {
    const { e, main, token } = await cardSent();
    await deliver(main, "proactive-shown", { token });
    await main.clock.runFor(12 * ACK_MS);
    await settled(main);
    expect(drops(e)).toEqual([]);
    expect(ofCard(e, "hide")).toBe(0);
    expect(tokens(e)).toEqual([token]);
  }, T);

  test("a card its window refuses is offered again", async () => {
    const { e, main, token } = await cardSent();
    await deliver(main, "proactive-refused", { token });
    await comesBack(e, main);
    expect(drops(e)).toEqual([]);
  }, T);

  test("a card closed by something else comes back; a card closed by the user does not", async () => {
    const { e, main, token } = await cardSent();
    await deliver(main, "proactive-shown", { token });
    await deliver(main, "proactive-closed", { token, requeue: true });
    await waitFor("the card sent again", () => tokens(e).length === 2 || undefined);
    await deliver(main, "proactive-closed", { token: tokens(e)[1], requeue: false });
    await poll(main);
    await poll(main);
    expect(tokens(e)).toHaveLength(2);
  }, T);

  test("closing the card hides its window", async () => {
    const { e, main, token } = await cardSent();
    await deliver(main, "proactive-shown", { token });
    await deliver(main, "proactive-closed", { token, requeue: false });
    await waitFor("the window hidden", () => ofCard(e, "hide") > 0 || undefined);
    await settled(main);
    expect(ofCard(e, "hide")).toBe(1);
  }, T);

  test("hiding the window tells a card that is still in it to go, and the card comes back", async () => {
    const { e, main, token } = await cardSent();
    await deliver(main, "proactive-shown", { token });
    await ask(main, "hello engine");
    await waitFor("the picker sent to the window", () => sent(e, "show-picker").length > 0 || undefined);
    expect(drops(e)).toEqual([]);
    await deliver(main, "picker-cancel", null);
    await main.clock.runFor(CONFIRMATION_MS);
    await waitFor("the card told to go", () => drops(e).length > 0 || undefined);
    expect(drops(e)).toEqual([token]);
    await comesBack(e, main);
  }, T);

  test("a turn takes the card's place without hiding the window, and the card comes back after it", async () => {
    const e = await start(SPEAK_FIRST);
    await offer(e);
    await e.context.clock.install();
    const widget = await e.open("widget", "widget.html");
    const main = await e.open("main", "index.html");
    const card = widget.locator(".proactive-card");
    await card.waitFor();
    await waitFor("the card confirmed", () => e.calls.some((c) => c.args.event === "proactive-shown") || undefined);
    await pause(main);
    await ask(main, "hello engine");
    const azure = widget.getByRole("button", { name: "Azure" });
    await azure.waitFor();
    await waitFor("main told the card is gone", () => e.calls.some((c) => c.args.event === "proactive-closed") || undefined);
    await settled(main);
    expect(await card.count()).toBe(0);
    expect(ofCard(e, "hide")).toBe(0);
    await poll(main);
    expect(tokens(e)).toHaveLength(1);

    await azure.click();
    await waitFor("the window hidden after the pick", async () => {
      await main.clock.runFor(CONFIRMATION_MS);
      return ofCard(e, "hide") > 0 || undefined;
    });
    await waitFor("the card back", async () => { await poll(main); return tokens(e).length === 2 || undefined; });
    await card.waitFor();
  }, T);

  test("a card waits for a running turn even when nothing of that turn is on screen", async () => {
    const reply = Promise.withResolvers<void>();
    cleanups.push(() => reply.resolve());
    const e = await start(brain(() => reply.promise, SPEAK_FIRST.settings));
    const main = await openMain(e);
    await pause(main);
    await main.evaluate(() => { (globalThis as unknown as { dispatchEvent(e: Event): void }).dispatchEvent(new Event("focus")); });
    await ask(main, "hello engine");
    await main.getByText("Thinking…").first().waitFor();
    await deliver(main, "panel-hidden", null);
    await offer(e);
    let heard = "";
    await waitFor("main to hear about the card", async () => { heard += await poll(main); return heard.includes("call the bank") || undefined; });
    await poll(main);
    expect(tokens(e)).toEqual([]);
    expect(ofCard(e, "show")).toBe(0);

    reply.resolve();
    await waitFor("the answer on its card", () => sent(e, "show-text").length > 0 || undefined);
    await waitFor("the answer's window shown", () => ofCard(e, "show") > 0 || undefined);
    await poll(main);
    expect(tokens(e)).toEqual([]);
    await deliver(main, "text-dismiss", null);
    await waitFor("the card after the answer is closed", async () => { await poll(main); return tokens(e).length === 1 || undefined; });
  }, T);

  test("with the companion on screen the card opens under it, on its monitor", async () => {
    const e = await start({ ...SPEAK_FIRST, ...FAKE_VOICE });
    pointerOn(e, RIGHT);
    const main = await openMain(e);
    await waitFor("the mute state read", () => e.callsOf("voice_muted").length > 0 || undefined);
    const companion = main.locator("#companion");
    await settled(main);
    await deliver(main, "voice-hotkey", null);
    await companion.waitFor();
    await waitFor("the companion listening", async () => /^(listening|hearing)$/.test((await companion.getAttribute("data-state")) ?? "") || undefined);
    e.handlers.set("plugin:window|current_monitor", () => RIGHT);
    pointerOn(e, LEFT);
    await offer(e);
    await waitFor("the card sent to its window", async () => {
      await main.clock.fastForward(POLL_MS);
      await pollAnswered(main);
      return tokens(e).length > 0 || undefined;
    });
    const last = <V>(cmd: string, pick: (args: Record<string, unknown>) => V): V => {
      const call = e.callsOf(cmd).filter((c) => c.from === "main" && c.args.label === "main").at(-1);
      if (call === undefined) throw new Error(`main never called ${cmd}`);
      return pick(call.args);
    };
    const top = last("plugin:window|set_position", (a) => (a["value"] as { Logical: { y: number } }).Logical.y);
    const height = last("plugin:window|set_size", (a) => (a["value"] as { Logical: { height: number } }).Logical.height);
    expect(top + height + 8).toBeGreaterThan(CARD_Y);
    expect(cardPlaces(e)).toEqual([{ x: cardX(RIGHT), y: top + height + 8 }]);
  }, T);
});

describe("where the card window opens (main.ts)", () => {
  test("a card stays on its monitor until it is hidden; the next one opens on the monitor in use", async () => {
    const e = await start();
    const main = await openMain(e);
    await pause(main);
    await ask(main, "hello engine");
    await waitFor("the first picker", () => sent(e, "show-picker").length === 1 || undefined);
    await waitFor("its window placed", () => cardPlaces(e).length > 0 || undefined);
    expect(cardPlaces(e)).toEqual([{ x: cardX(LEFT), y: CARD_Y }]);
    pointerOn(e, RIGHT);
    await deliver(main, "picker-cancel", null);
    await main.clock.runFor(CONFIRMATION_MS);
    await waitFor("the window hidden", () => ofCard(e, "hide") > 0 || undefined);
    await waitFor("the next picker", async () => {
      await ask(main, "hello again");
      await settled(main);
      return sent(e, "show-picker").length === 2 || undefined;
    });
    await waitFor("the window placed again", () => cardPlaces(e).length > 1 || undefined);
    expect(cardPlaces(e)).toEqual([{ x: cardX(LEFT), y: CARD_Y }, { x: cardX(RIGHT), y: CARD_Y }]);
  }, T);
});

describe("with two monitors, what is called comes to the pointer, and what is open stays", () => {
  const places = (e: Engine): { x: number; y: number }[] =>
    e.callsOf("plugin:window|set_position").filter((c) => c.from === "main" && c.args.label === "main")
      .map((c) => (c.args.value as { Logical: { x: number; y: number } }).Logical);
  const onLeft = (at: { x: number } | undefined): boolean => at !== undefined && at.x < 1440 - 200;

  async function talkingOnRight(): Promise<{ e: Engine; main: Page }> {
    const e = await start({ settings: { proactivity: { speakFirst: "once" } }, ...FAKE_VOICE });
    pointerOn(e, RIGHT);
    const main = await openMain(e);
    await waitFor("the mute state read", () => e.callsOf("voice_muted").length > 0 || undefined);
    await settled(main);
    await deliver(main, "voice-hotkey", null);
    await listening(main);
    e.handlers.set("plugin:window|current_monitor", () => RIGHT);
    return { e, main };
  }
  const listening = (main: Page): Promise<unknown> =>
    waitFor("the companion listening", async () => /^(listening|hearing)$/.test((await main.locator("#companion").getAttribute("data-state")) ?? "") || undefined);

  async function tuck(e: Engine, main: Page): Promise<void> {
    await deliver(main, "voice-hotkey", null);
    await waitFor("the orb at the edge", () => places(e).at(-1)?.x === 2880 - 120 || undefined);
    await main.clock.fastForward(GLIDE_OVER_MS);
    await settled(main);
  }

  async function cardSent(e: Engine, main: Page): Promise<void> {
    const before = sent(e, "show-proactive").length;
    await offer(e);
    await waitFor("the card sent to its window", async () => {
      await main.clock.fastForward(POLL_MS);
      await pollAnswered(main);
      return sent(e, "show-proactive").length > before || undefined;
    });
    await waitFor("the card placed", () => cardPlaces(e).length > 0 || undefined);
  }

  test("an orb tucked on the other monitor does not hold the card there, and the voice hotkey brings it to the pointer", async () => {
    const { e, main } = await talkingOnRight();
    await tuck(e, main);
    pointerOn(e, LEFT);
    await cardSent(e, main);
    expect(cardPlaces(e)).toEqual([{ x: cardX(LEFT), y: CARD_Y }]);
    const before = places(e).length;
    await deliver(main, "voice-hotkey", null);
    await listening(main);
    expect(places(e).slice(before).every(onLeft)).toBe(true);
    expect(places(e).length).toBeGreaterThan(before);
  }, T);

  for (const hidden of [true, false]) {
    test(`${hidden ? "a tucked" : "an"} orb on the other monitor comes to the palette at once, and stays on its monitor after`, async () => {
      const { e, main } = await talkingOnRight();
      e.handlers.set("plugin:window|get_all_windows", () => [...WINDOWS, "orb"]);
      if (hidden) await tuck(e, main);
      pointerOn(e, LEFT);
      const before = places(e).length;
      await deliver(main, "panel-shown", null);
      await waitFor("the palette in the middle of the pointer's monitor", () => places(e).at(-1)?.x === (1440 - 750) / 2 || undefined);
      const orbs = e.callsOf("plugin:window|set_position").filter((c) => c.from === "main" && c.args.label === "orb")
        .map((c) => (c.args.value as { Logical: { x: number; y: number } }).Logical);
      const palette = places(e).at(-1)!;
      expect(orbs.length).toBeGreaterThan(0);
      expect(orbs.every((o) => o.x === palette.x + 375 - 112 && Math.abs(o.y - (palette.y - 58 - 112)) <= 1)).toBe(true);
      await deliver(main, "panel-hidden", null);
      await waitFor("the orb at the edge of the pointer's monitor", () => places(e).at(-1)?.x === 1440 - 120 || undefined);
      expect(places(e).slice(before).map((at) => at.x).filter((x) => x >= 1440)).toEqual([]);
    }, T);
  }

  test("a tucked orb stays when its window loses the keyboard", async () => {
    const { e, main } = await talkingOnRight();
    await tuck(e, main);
    const before = e.callsOf("hide_panel").length;
    await main.evaluate(() => { (globalThis as unknown as { dispatchEvent(ev: Event): void }).dispatchEvent(new Event("blur")); });
    await settled(main);
    expect(e.callsOf("hide_panel")).toHaveLength(before);
    expect(await main.locator("#companion").isVisible()).toBe(true);
  }, T);

  const loseKeyboard = (main: Page, event = "blur"): Promise<void> =>
    main.evaluate((ev) => { (globalThis as unknown as { dispatchEvent(ev: Event): void }).dispatchEvent(new Event(ev)); }, event);
  const ownWindow = (e: Engine, cmd: string): number => e.callsOf(`plugin:window|${cmd}`).filter((c) => c.args.label === "main").length;
  const settingsAt = (e: Engine): number => e.calls.findIndex((c) => c.cmd === "open_window" && c.args.label === "settings");
  async function paletteInTalk(): Promise<{ e: Engine; main: Page }> {
    const { e, main } = await talkingOnRight();
    e.handlers.set("plugin:window|is_visible", () => true);
    e.handlers.set("plugin:window|get_all_windows", () => [...WINDOWS, "orb"]);
    await deliver(main, "panel-shown", null);
    await waitFor("the palette's glass", () => e.calls.some((c) => c.cmd === "set_window_bare" && c.args["bare"] === false) || undefined);
    await settled(main);
    expect(await main.locator("#companion").isVisible()).toBe(false);
    return { e, main };
  }

  test("a click outside the palette during a talk closes it: the talk goes on with the orb", async () => {
    const { e, main } = await paletteInTalk();
    const shown = ownWindow(e, "show");
    await loseKeyboard(main);
    await main.locator("#companion").waitFor();
    await settled(main);
    await listening(main);
    expect(ownWindow(e, "show")).toBe(shown);
  }, T);

  test("Hide Engine during a talk closes the palette: the talk goes on with the orb", async () => {
    const { main } = await paletteInTalk();
    await main.locator('.pl-item[data-id="hide"]').click();
    await main.locator("#companion").waitFor();
    await settled(main);
    await listening(main);
    expect(await main.locator("#query-input").isVisible()).toBe(false);
  }, T);

  test("a click outside the voice pill does not close it", async () => {
    const e = await start(FAKE_VOICE);
    e.handlers.set("plugin:window|is_visible", () => true);
    const main = await openMain(e);
    await waitFor("the mute state read", () => e.callsOf("voice_muted").length > 0 || undefined);
    await deliver(main, "presence-pref", { mode: "voice-only" });
    await settled(main);
    await deliver(main, "voice-hotkey", null);
    await main.locator("#voice-pill").waitFor();
    await settled(main);
    await loseKeyboard(main);
    await settled(main);
    expect(await main.locator("#voice-pill").isVisible()).toBe(true);
    expect(e.callsOf("hide_panel")).toHaveLength(0);
  }, T);

  test("Settings opened from the palette during a talk: the palette becomes the orb and does not take the keyboard back", async () => {
    const { e, main } = await paletteInTalk();
    const shown = ownWindow(e, "show");
    await main.locator("#query-input").focus();
    await main.keyboard.press("Meta+,");
    await main.locator("#companion").waitFor();
    await waitFor("Settings opened", () => settingsAt(e) >= 0 || undefined);
    await loseKeyboard(main);
    await settled(main);
    await listening(main);
    expect(ownWindow(e, "show")).toBe(shown);
  }, T);

  test("a card that a turn brings during a talk closes the palette too", async () => {
    const { e, main } = await paletteInTalk();
    await ask(main, "hello engine");
    await waitFor("the picker sent to its window", () => sent(e, "show-picker").length > 0 || undefined);
    await main.locator("#companion").waitFor();
    await listening(main);
  }, T);

  test("a palette hidden by its hotkey during a talk does not come back as the orb out on the screen", async () => {
    const { e, main } = await paletteInTalk();
    e.handlers.set("plugin:window|is_visible", () => false);
    await loseKeyboard(main);
    await settled(main);
    expect(await main.locator("#companion").isVisible()).toBe(false);
    await deliver(main, "panel-hidden", null);
    await waitFor("the orb tucked", () => places(e).at(-1)?.x === 2880 - 120 || undefined);
    expect(await main.locator("#companion").getAttribute("data-state")).not.toMatch(/^(listening|hearing)$/);
  }, T);

  test("Settings opened while the orb is tucked: the palette turns back into the tucked orb without taking the keyboard", async () => {
    const { e, main } = await talkingOnRight();
    await tuck(e, main);
    e.handlers.set("plugin:window|is_visible", () => true);
    await deliver(main, "panel-shown", null);
    await waitFor("the palette's glass", () => e.calls.some((c) => c.cmd === "set_window_bare" && c.args["bare"] === false) || undefined);
    await loseKeyboard(main, "focus");
    await settled(main);
    const [shown, hidden] = [ownWindow(e, "show"), e.callsOf("hide_panel").length];
    await main.keyboard.press("Meta+,");
    await main.locator("#companion").waitFor();
    await waitFor("Settings opened", () => settingsAt(e) >= 0 || undefined);
    await settled(main);
    expect([ownWindow(e, "show"), e.callsOf("hide_panel").length]).toEqual([shown, hidden]);
  }, T);

  const others: [string, (main: Page) => Promise<void>, (e: Engine) => number][] = [
    ["the memory window", async (main) => {
      await main.locator(".pl-item", { has: main.locator(".pl-item-title", { hasText: /^Memory$/ }) }).click();
      await main.locator(".pl-mem-window").click();
    }, (e) => e.calls.findIndex((c) => c.cmd === "open_window" && c.args.label === "memory")],
    ["Settings by ⌘, in Memory's Right now", async (main) => {
      await main.locator(".pl-item", { has: main.locator(".pl-item-title", { hasText: /^Memory$/ }) }).click();
      await main.locator(".mem-section[data-section='now']").click();
      await main.keyboard.press("Meta+,");
    }, settingsAt],
    ["the small Tasks window", async (main) => {
      await main.locator(".pl-item-title", { hasText: "Tasks" }).click();
      await main.locator(".pl-actions-btn").click();
      await main.getByText("Open the small Tasks window").click();
    }, (e) => e.calls.findIndex((c) => c.args.event === "tasks-show")],
  ];
  for (const [name, openIt, opened] of others) {
    test(`${name} opened from the palette closes it first`, async () => {
      const e = await start();
      const main = await openMain(e);
      await loseKeyboard(main, "focus");
      await openIt(main);
      await waitFor(`${name} opened`, () => opened(e) >= 0 || undefined);
      const hidden = e.calls.findIndex((c) => c.cmd === "hide_panel");
      expect(hidden).toBeGreaterThan(-1);
      expect(hidden).toBeLessThan(opened(e));
    }, T);
  }

  test("Settings opened from the palette closes it first", async () => {
    const e = await start();
    const main = await openMain(e);
    await loseKeyboard(main, "focus");
    await main.keyboard.press("Meta+,");
    await waitFor("Settings opened", () => settingsAt(e) >= 0 || undefined);
    const hidden = e.calls.findIndex((c) => c.cmd === "hide_panel");
    expect(hidden).toBeGreaterThan(-1);
    expect(hidden).toBeLessThan(settingsAt(e));
  }, T);

  test("Open on the card about promises opens the palette though the orb is tucked", async () => {
    const { e, main } = await talkingOnRight();
    await tuck(e, main);
    await deliver(main, "proactive-action", { req: 7, action: { kind: "open_commitments" } });
    const done = await waitFor("the answer to the card", () => sent(e, "proactive-action-done")[0]);
    expect(done).toEqual({ req: 7, ok: true });
    expect(e.callsOf("open_window").map((c) => c.args.label)).toEqual(["main"]);
  }, T);

  test("the voice hotkey pressed while a card opens the palette wins, and later cards still come", async () => {
    const { e, main } = await talkingOnRight();
    await tuck(e, main);
    let opened = (): void => {};
    e.handlers.set("open_window", () => new Promise<void>((r) => { opened = r; }));
    await deliver(main, "proactive-action", { req: 8, action: { kind: "open_commitments" } });
    await waitFor("the palette asked for", () => e.callsOf("open_window").length > 0 || undefined);
    await deliver(main, "voice-hotkey", null);
    await listening(main);
    opened();
    expect(await waitFor("the answer to the card", () => sent(e, "proactive-action-done")[0])).toEqual({ req: 8, ok: false });
    await tuck(e, main);
    await cardSent(e, main);
  }, T);

  test("one choice of how Engine appears is passed on once, not back to the window that sent it", async () => {
    const e = await start();
    await e.open("orb", "orb.html");
    const main = await openMain(e);
    await settled(main);
    const passed = (): number => sent(e, "presence-pref").length;
    const before = passed();
    await deliver(main, "presence-pref", { mode: "voice-only", character: "ember" });
    await waitFor("the choice at the orb", () => passed() > before || undefined);
    await settled(main);
    await settled(main);
    expect(passed()).toBe(before + 1);
  }, T);

  test("the palette appears only once its window is on the pointer's monitor, not first on the orb's", async () => {
    const { e, main } = await talkingOnRight();
    pointerOn(e, LEFT);
    const before = places(e).length;
    await deliver(main, "panel-shown", null);
    const glass = await waitFor("the palette's glass", () => e.calls.find((c) => c.cmd === "set_window_bare" && c.args["bare"] === false));
    const moved = e.calls.findIndex((c, i) => i < e.calls.indexOf(glass) && c.cmd === "plugin:window|set_position" && c.args["label"] === "main"
      && (c.args["value"] as { Logical: { x: number } }).Logical.x === (1440 - 750) / 2);
    expect(moved).toBeGreaterThan(-1);
    expect(places(e).slice(before).every(onLeft)).toBe(true);
  }, T);

  async function dragPalette(e: Engine, main: Page, by: { x: number; y: number }, handle = "#query-input"): Promise<void> {
    const box = (await main.locator(handle).boundingBox())!;
    const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    e.handlers.set("plugin:window|cursor_position", () => ({ x: 700, y: 400 }));
    await main.mouse.move(from.x, from.y);
    const read = e.callsOf("plugin:window|cursor_position").length;
    await main.mouse.down();
    await waitFor("the pointer read at the press", () => e.callsOf("plugin:window|cursor_position").length > read || undefined);
    await settled(main);
    e.handlers.set("plugin:window|cursor_position", () => ({ x: 700 + by.x, y: 400 + by.y }));
    await main.mouse.move(from.x + by.x, from.y + by.y, { steps: 4 });
    await main.mouse.up();
  }

  for (const orbOut of [false, true]) {
    test(`the palette is dragged to the other monitor by its empty field, and the orb goes with it${orbOut ? " from its own place" : ""}`, async () => {
      const e = await start(orbOut ? FAKE_VOICE : {});
      e.handlers.set("plugin:window|get_all_windows", () => [...WINDOWS, "orb"]);
      const main = await openMain(e);
      if (orbOut) {
        await waitFor("the mute state read", () => e.callsOf("voice_muted").length > 0 || undefined);
        await settled(main);
        await deliver(main, "voice-hotkey", null);
        await listening(main);
      }
      e.handlers.set("plugin:window|outer_position", () => ({ x: 345, y: 200 }));
      e.handlers.set("plugin:window|outer_size", () => ({ width: 750, height: 474 }));
      await deliver(main, "panel-shown", null);
      await main.evaluate(() => { (globalThis as unknown as { dispatchEvent(e: Event): void }).dispatchEvent(new Event("focus")); });
      await waitFor("the orb shown", () => e.callsOf("plugin:window|show").some((c) => c.args.label === "orb") || undefined);
      await settled(main);
      await dragPalette(e, main, { x: 1440, y: 30 });
      await waitFor("the palette on the other monitor", () => placesOf(e, "main").at(-1)?.x === 345 + 1440 || undefined);
      expect(placesOf(e, "main").at(-1)).toEqual({ x: 1785, y: 230 });
      await waitFor("the orb above it", () => placesOf(e, "orb").at(-1)?.x === 1785 + 375 - 112 || undefined);
      expect(placesOf(e, "orb").at(-1)).toEqual({ x: 1785 + 375 - 112, y: 230 - 58 - 112 });
      expect(await main.locator("#query-input").evaluate((el) => el.matches(":focus"))).toBe(true);
    }, T);
  }

  async function paletteOverOrb(): Promise<{ e: Engine; main: Page }> {
    const e = await start(FAKE_VOICE);
    e.handlers.set("plugin:window|get_all_windows", () => [...WINDOWS, "orb"]);
    e.handlers.set("plugin:window|outer_position", () => ({ x: 345, y: 200 }));
    e.handlers.set("plugin:window|outer_size", () => ({ width: 750, height: 474 }));
    const main = await openMain(e);
    await waitFor("the mute state read", () => e.callsOf("voice_muted").length > 0 || undefined);
    await settled(main);
    await deliver(main, "voice-hotkey", null);
    await listening(main);
    await summoned(e, main);
    return { e, main };
  }
  async function summoned(e: Engine, main: Page): Promise<void> {
    const before = placesOf(e, "orb").length;
    await deliver(main, "panel-shown", null);
    await waitFor("the orb placed", () => placesOf(e, "orb").length > before || undefined);
    await waitFor("the palette in the middle", () => places(e).at(-1)?.x === 345 || undefined);
    await settled(main);
  }

  test("a palette dragged by its footer over the orb's own place takes the orb above it, and the next palette forgets that place", async () => {
    const { e, main } = await paletteOverOrb();
    const own = placesOf(e, "orb").at(-1)!;
    expect(own.x).toBeGreaterThan(345 + 750);
    await dragPalette(e, main, { x: 335, y: 0 }, ".pl-status");
    await waitFor("the orb above the palette", () => placesOf(e, "orb").at(-1)?.x === 680 + 375 - 112 || undefined);
    e.handlers.set("plugin:window|outer_position", () => ({ x: 680, y: 200 }));
    await dragPalette(e, main, { x: -335, y: 0 }, ".pl-status");
    await waitFor("the orb still above the palette", () => placesOf(e, "orb").at(-1)?.x === 345 + 375 - 112 || undefined);
    e.handlers.set("plugin:window|outer_position", () => ({ x: 345, y: 200 }));
    await dragPalette(e, main, { x: 335, y: 0 }, ".pl-status");
    await waitFor("the orb above the palette again", () => placesOf(e, "orb").at(-1)?.x === 680 + 375 - 112 || undefined);
    await deliver(main, "voice-hotkey", null);
    await listening(main);
    await settled(main);
    await summoned(e, main);
    expect(placesOf(e, "orb").at(-1)).toEqual(own);
  }, T);

  test("a selection that ends over the palette's footer is kept", async () => {
    const e = await start();
    const main = await openMain(e);
    const focused = (): Promise<boolean> => main.locator("#query-input").evaluate((el) => el.matches(":focus"));
    await main.locator("#query-input").evaluate((el) => { (el as unknown as { blur(): void }).blur(); });
    const at = async (sel: string): Promise<[number, number]> => {
      const b = (await main.locator(sel).first().boundingBox())!;
      return [b.x + b.width / 2, b.y + b.height / 2];
    };
    await main.mouse.move(...(await at(".pl-body")));
    await main.mouse.down();
    await main.locator("#query-input").evaluate((el) => { (el as unknown as { blur(): void }).blur(); });
    await main.mouse.move(...(await at(".pl-status")));
    await main.mouse.up();
    expect(await focused()).toBe(false);
    await main.mouse.down();
    await main.mouse.up();
    expect(await focused()).toBe(true);
  }, T);

  test("Start opens the palette at the pointer though an orb is out on the other monitor", async () => {
    const { e, main } = await talkingOnRight();
    pointerOn(e, LEFT);
    await deliver(main, "onboarding-done", null);
    await waitFor("the palette in the middle of the pointer's monitor", () => places(e).at(-1)?.x === (1440 - 750) / 2 || undefined);
    await waitFor("its window opened", () => e.callsOf("open_window").some((c) => c.args.label === "main") || undefined);
  }, T);

  test("the palette opens at the pointer though the orb is tucked on the other monitor", async () => {
    const { e, main } = await talkingOnRight();
    await tuck(e, main);
    pointerOn(e, LEFT);
    await deliver(main, "panel-shown", null);
    await waitFor("the palette in the middle of the pointer's monitor", () => places(e).at(-1)?.x === (1440 - 750) / 2 || undefined);
  }, T);
});

test("the card's window tells main when the person has moved it", async () => {
  const e = await start({ settings: { proactivity: { speakFirst: "once" } } });
  e.handlers.set("plugin:window|outer_position", () => ({ x: 1000, y: 100 }));
  await offer(e);
  const widget = await e.open("widget", "widget.html");
  await e.open("main", "index.html");
  await widget.locator(".proactive-card").waitFor();
  const told = (): boolean => e.calls.some((c) => c.from === "widget" && c.cmd === "plugin:event|emit_to" && c.args.event === "widget-moved");
  expect(told()).toBe(false);
  await widget.mouse.move(4, 4);
  await widget.mouse.down();
  await widget.mouse.move(60, 40, { steps: 4 });
  await widget.mouse.up();
  await waitFor("main told", () => told() || undefined);
}, T);

describe("a turn asked outside the palette (main.ts)", () => {
  const ANSWER = "Here is your answer.";
  const HOLD_ANSWER = `(() => {
    const add = WebSocket.prototype.addEventListener;
    const held = [];
    let holding = true;
    window.__e2eHeld = { count: () => held.length, release: () => { holding = false; for (const go of held.splice(0)) go(); } };
    WebSocket.prototype.addEventListener = function (type, cb, opts) {
      if (type !== "message") return add.call(this, type, cb, opts);
      return add.call(this, type, (e) => {
        if (holding && (held.length > 0 || String(e.data).includes(${JSON.stringify(ANSWER)}))) held.push(() => cb(e));
        else cb(e);
      }, opts);
    };
  })();`;
  interface Held { __e2eHeld: { count(): number; release(): void } }

  test("is in the palette's chat once when the daemon stored it before its answer was shown", async () => {
    const e = await start({ ...brain(() => Promise.resolve()), initScripts: [HOLD_ANSWER] });
    const main = await openMain(e);
    await ask(main, "hello engine");
    await waitFor("the answer held on its way", async () => (await main.evaluate(() => (globalThis as unknown as Held).__e2eHeld.count())) > 0 || undefined);
    const stored = async (): Promise<string[]> => {
      const r = await fetch(`http://127.0.0.1:${e.port}/memory/conversation`, { headers: { authorization: `Bearer ${e.token}` } });
      return ((await r.json()) as { messages: { content: string }[] }).messages.map((m) => m.content);
    };
    await waitFor("the turn stored", async () => (await stored()).includes(ANSWER) || undefined);
    const page = main.waitForResponse((r) => new URL(r.url()).pathname === "/memory/conversation");
    await main.evaluate(() => { (globalThis as unknown as { dispatchEvent(e: Event): void }).dispatchEvent(new Event("focus")); });
    await (await page).finished();
    await settled(main);
    await main.evaluate(() => (globalThis as unknown as Held).__e2eHeld.release());
    await waitFor("the answer recorded", () => sent(e, "show-text").length > 0 || undefined);
    await deliver(main, "text-dismiss", null);
    await main.locator("#query-input").fill("");
    await main.locator(".pl-item-title", { hasText: "To conversation" }).click();
    await main.locator(".pl-chat .turn").first().waitFor();
    await settled(main);
    expect(await main.locator(".pl-chat .turn").allInnerTexts()).toEqual(["hello engine", ANSWER]);
  }, T);
});

describe("onboarding's picks are saved by the main window (main.ts)", () => {
  const CORS = { "access-control-allow-origin": "http://localhost:1420" };
  const notSaved = (e: Engine): number => e.callsOf("note_event").filter((c) => c.args["name"] === "onboarding-picks-not-saved").length;
  interface Stored { usage?: string; hotkeys?: { voice?: string }; voice?: { enabled?: boolean; tts?: { languages?: Record<string, string> } } }
  const stored = (e: Engine): Stored => JSON.parse(e.readData("settings.json") ?? "{}") as Stored;

  async function onSave(main: Page, answer: (route: Route, nth: number) => Promise<void>): Promise<() => number> {
    let saves = 0;
    await main.route((u) => u.pathname === "/settings", async (route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      saves += 1;
      return answer(route, saves);
    });
    return () => saves;
  }

  test("a refused save is noted as not saved", async () => {
    const e = await start();
    const main = await openMain(e);
    await onSave(main, (route) => route.fulfill({ status: 400, headers: CORS, json: { error: "invalid" } }));
    const applied = e.callsOf("apply_hotkeys").length;
    await deliver(main, "usage-chosen", { voiceOn: true });
    await waitFor("the failure noted", () => notSaved(e) > 0 || undefined);
    expect(notSaved(e)).toBe(1);
    expect(e.callsOf("apply_hotkeys")).toHaveLength(applied);
  }, T);

  test("a newer pick replaces an older one that is still being retried", async () => {
    const e = await start();
    const main = await openMain(e);
    await pause(main);
    const saves = await onSave(main, (route, nth) => (nth === 1 ? route.abort() : route.fallback()));
    await deliver(main, "usage-chosen", { hotkeys: { voice: "Alt+J" } });
    await waitFor("the first save to fail", () => saves() === 1 || undefined);
    await deliver(main, "usage-chosen", { voiceOn: true });
    await waitFor("the newer pick saved", () => stored(e).voice?.enabled || undefined);
    await settled(main);
    const after = saves();
    for (let i = 0; i < 5; i += 1) {
      await main.clock.runFor(4_000);
      await settled(main);
    }
    expect(saves()).toBe(after);
    expect(stored(e).hotkeys?.voice).not.toBe("Alt+J");
    expect(notSaved(e)).toBe(0);
  }, T);

  test("the voice models of the picked languages are downloaded once the pick is saved", async () => {
    const e = await start({ settings: { voice: { mode: "manual", tts: { default: "macos-say", languages: { en: "kokoro-en" } } } } });
    const main = await openMain(e);
    const asked: { model: string; saved: boolean }[] = [];
    const saved = (): boolean => (e.readData("settings.json") ?? "").includes("pokka");
    await main.route((u) => u.pathname === "/settings/voice-models/download", async (route) => {
      asked.push({ model: (route.request().postDataJSON() as { model: string }).model, saved: saved() });
      await route.fulfill({ status: 503, headers: CORS, json: { error: "no downloads in tests" } });
    });
    await deliver(main, "usage-chosen", { voiceOn: true, voice: { add: ["uk"], remove: [] } });
    await waitFor("every model asked for", () => asked.length >= 5 || undefined);
    expect(asked.every((a) => a.saved)).toBe(true);
    expect(asked.map((a) => a.model).sort()).toEqual(["kokoro-en", "pokka", "silero-vad", "smart-turn-v3", "whisper-large-v3-turbo"]);

    const stopped: string[] = [];
    await main.route((u) => u.pathname === "/settings/voice-models/stop", async (route) => {
      stopped.push((route.request().postDataJSON() as { model: string }).model);
      await route.fallback();
    });
    await deliver(main, "usage-chosen", { voice: { add: [], remove: ["uk"] } });
    await waitFor("the voice of the language taken back stopped", () => stopped.length > 0 || undefined);
    expect([stopped, saved()]).toEqual([["pokka"], false]);
  }, T);

  test("Start opens the palette with the orb above it while the picks are still being saved, and the microphone stays closed", async () => {
    const e = await start(FAKE_VOICE);
    e.handlers.set("plugin:window|get_all_windows", () => [...WINDOWS, "orb"]);
    e.handlers.set("plugin:window|outer_position", () => ({ x: 345, y: 200 }));
    e.handlers.set("plugin:window|outer_size", () => ({ width: 750, height: 474 }));
    const main = await openMain(e);
    const release = Promise.withResolvers<void>();
    cleanups.push(() => release.resolve());
    const saves = await onSave(main, async (route) => { await release.promise; await route.fallback(); });
    await deliver(main, "usage-chosen", { voiceOn: true, voice: { add: [], remove: [] } });
    await waitFor("the save on its way", () => saves() === 1 || undefined);
    await deliver(main, "onboarding-done", null);
    await waitFor("the palette opened", () => e.callsOf("open_window").some((c) => c.args["label"] === "main") || undefined);
    const orb = (): { x: number; y: number } | undefined => placesOf(e, "orb").at(-1);
    await waitFor("the orb above it", () => (orb()?.x === 345 + 375 - 112 && orb()?.y === 200 - 58 - 112) || undefined);
    expect(stored(e).voice?.enabled).not.toBe(true);
    release.resolve();
    await waitFor("voice saved as on", () => stored(e).voice?.enabled || undefined);
    await settled(main);
    expect(e.callsOf("set_pill_mode").some((c) => c.args["on"] === true)).toBe(false);
    const noted = e.callsOf("note_event").map((c) => c.args["name"]);
    expect(noted).toContain("onboarding-done");
    expect(noted).not.toContain("mic-opened");
  }, T);
});
