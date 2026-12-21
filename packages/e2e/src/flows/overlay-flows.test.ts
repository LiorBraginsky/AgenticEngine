/**
 * Critical flows F13, F15 and F16 end to end: the real daemon (its own process, a throwaway data
 * dir) and the real overlay pages in Chromium (harness.ts; only the Tauri shell is stood in for,
 * and every command the pages send it is recorded). The brain is the scripted model on loopback
 * (safety-net/scripted-model.ts); voice runs the Python worker in --fake mode with the stand-in
 * microphone (mic-shim.ts). What stays with the Mac shell (hotkeys.rs binds or skips the voice
 * hotkey, the window really hiding) is not run here: the pages' requests to the shell are checked.
 */
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { join } from "node:path";
import { closeBrowser, Engine, REPO_ROOT, waitFor, type EngineOptions } from "../harness.js";
import { micShim, pcmToBase64 } from "../mic-shim.js";
import { localModelSettings } from "../safety-net/harness.js";
import { hasToolResult, lastUserText, ScriptedModel, type Script } from "../safety-net/scripted-model.js";

const T = 60_000;
const FAKE_WORKER = join(REPO_ROOT, "packages/voice-worker/voice_worker.py");
const VOICE_ENV = { AGENTIC_VOICE_WORKER_CMD: JSON.stringify(["python3", FAKE_WORKER, "--fake"]), AGENTIC_VOICE_PREWARM: "0" };

let engine: Engine | undefined;
let model: ScriptedModel | undefined;
const frames: { dir: "up" | "down"; path: string; data: string }[] = [];

afterEach(async () => {
  const e = engine;
  engine = undefined;
  frames.length = 0;
  try {
    if (e) {
      const errors = [...e.pageErrors].flatMap(([w, errs]) => errs.map((x) => `${w}: ${x}`));
      await e.stop();
      expect(errors).toEqual([]);
    }
  } finally {
    await model?.stop();
    model = undefined;
  }
});
afterAll(async () => { await closeBrowser(); });

/** An onboarded Engine whose brain is the scripted model, one monitor, socket frames recorded. */
async function start(script: Script, opts: { settings?: Record<string, unknown>; env?: Record<string, string>; mic?: boolean } = {}): Promise<Engine> {
  model = new ScriptedModel(script);
  const o: EngineOptions = {
    llmProvider: null,
    settings: localModelSettings(model.baseUrl, opts.settings ?? {}),
    onFrame: (f) => frames.push({ dir: f.dir, path: f.path, data: typeof f.data === "string" ? f.data : "<audio>" }),
    // Always the fake worker without prewarm: the real one (uv run --script) downloads from the network.
    env: { ...VOICE_ENV, ...opts.env },
    ...(opts.mic === true ? { initScripts: [micShim()] } : {}),
  };
  engine = await Engine.start(o);
  await engine.context.addInitScript(() => { (globalThis as unknown as { localStorage: Storage }).localStorage.setItem("engine.ui.onboarded", "1"); });
  const ONE = { name: "one", scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 1440, height: 900 }, workArea: { position: { x: 0, y: 25 }, size: { width: 1440, height: 875 } } };
  engine.handlers.set("plugin:window|cursor_position", () => ({ x: 700, y: 400 }));
  engine.handlers.set("plugin:window|primary_monitor", () => ONE);
  engine.handlers.set("plugin:window|available_monitors", () => [ONE]);
  engine.handlers.set("plugin:window|current_monitor", () => ONE);
  engine.handlers.set("plugin:window|scale_factor", () => 1);
  engine.handlers.set("plugin:window|get_all_windows", () => ["main", "widget", "settings", "memory"]);
  return engine;
}

function settingsJson(e: Engine): { voice?: { enabled?: boolean }; usage?: string; models?: { brain?: string }; appearance?: { pill?: { position?: string } } } {
  const raw = e.readData("settings.json");
  return raw === undefined ? {} : JSON.parse(raw);
}

/** An event the Mac shell sends a page (lib.rs). */
async function shellEvent(page: Page, event: string): Promise<void> {
  await page.evaluate((ev) => (globalThis as unknown as { __e2eDeliver(e: string, p: unknown): void }).__e2eDeliver(ev, null), event);
}

async function tab(page: Page, label: string): Promise<void> {
  await page.locator("#settings-sidebar").getByText(label, { exact: true }).click();
}

const echo: Script = (req) => ({ text: `Engine heard: ${lastUserText(req)}` });

describe("F13 voice is off", () => {
  test("the palette's mic is burgundy; a click and the voice hotkey event turn nothing on; no other setting turns voice on", async () => {
    const e = await start(echo, { env: VOICE_ENV, mic: true });
    const main = await e.open("main", "index.html");
    await main.getByPlaceholder("Ask Engine anything…").waitFor();
    await waitFor("the mute state read", () => e.callsOf("voice_muted").length > 0 || undefined);
    // The shell shows the palette (its hotkey): the mic learns that voice is off in the Engine.
    await shellEvent(main, "panel-shown");
    const mic = main.locator("#voice-toggle");
    await waitFor("the mic marked off", async () => (await mic.getAttribute("data-voice")) === "off" || undefined);
    expect(await mic.getAttribute("aria-label")).toBe("Voice is off: turn it on in Settings");
    // Burgundy: the error colour darkened, as panel.css draws it, computed in the same page.
    const colours = await main.evaluate(() => {
      const g = globalThis as unknown as { document: { getElementById(id: string): unknown; createElement(t: string): { style: { color: string }; remove(): void }; body: { append(n: unknown): void } }; getComputedStyle(e: unknown): { color: string } };
      const probe = g.document.createElement("span");
      probe.style.color = "color-mix(in srgb, var(--ds-bad) 80%, black)";
      g.document.body.append(probe);
      const want = g.getComputedStyle(probe).color;
      probe.remove();
      return { mic: g.getComputedStyle(g.document.getElementById("voice-toggle")).color, want };
    });
    expect(colours.mic).toBe(colours.want);

    // A click on the mic says so, and connects nothing.
    await mic.click();
    await waitFor("the off message", async () => (await main.locator("#voice-state").innerText()) === "off: turn voice on in Settings" || undefined);
    // The voice hotkey's event (the shell binds no voice hotkey while voice is off; were one to
    // arrive anyway, it turns nothing on either).
    await shellEvent(main, "voice-hotkey");
    await waitFor("the hotkey's start checked", async () => (await main.locator("#voice-state").innerText()).startsWith("off") || undefined);
    expect(frames.filter((f) => f.path === "/voice")).toEqual([]);
    expect(await main.evaluate(() => (globalThis as unknown as { __e2eMic: { opened: number } }).__e2eMic.opened)).toBe(0);
    expect(settingsJson(e).voice?.enabled).not.toBe(true);

    // Other settings, each saved: voice stays off.
    const s = await e.open("settings", "settings.html");
    await s.getByText("Engine connected").waitFor();
    await s.locator('select[name="usage"]').selectOption("voice");
    await waitFor("the main way saved", () => settingsJson(e).usage === "voice" || undefined);
    await tab(s, "Appearance");
    await s.locator('select[name="pill-position"]').selectOption("bottom-left");
    await waitFor("the pill's place saved", () => settingsJson(e).appearance?.pill?.position === "bottom-left" || undefined);
    expect(settingsJson(e).voice?.enabled).toBe(false);
    const view = await (await fetch(`http://127.0.0.1:${e.port}/settings`, { headers: { authorization: `Bearer ${e.token}` } })).json() as { settings: { voice: { enabled: boolean } } };
    expect(view.settings.voice.enabled).toBe(false);

    // The one switch that does turn it on (the control).
    await tab(s, "Voice");
    await s.locator('select[name="voice-enabled"]').selectOption("on");
    await waitFor("voice on by its own switch", () => settingsJson(e).voice?.enabled === true || undefined);
  }, T);
});

describe("F15 a goodbye by voice", () => {
  test("the brain ends the spoken conversation: the goodbye is spoken, then the voice window is hidden", async () => {
    // The fake worker hears "fake transcript N samples" for any speech; the scripted brain treats
    // that spoken turn as "ok, that's all, thanks" (a real model decides from the words).
    const brain: Script = (req) => {
      if (hasToolResult(req)) return { text: "Bye, talk soon!" };
      const end = req.tools.find((t) => t.name === "end_conversation");
      return end !== undefined && lastUserText(req).startsWith("fake transcript") ? { toolCalls: [{ name: end.name, arguments: {} }] } : echo(req, 0);
    };
    // AGENTIC_MODEL_TOOLS: the user's switch that lets a local model call Engine's tools.
    const e = await start(brain, { settings: { voice: { enabled: true } }, env: { ...VOICE_ENV, AGENTIC_MODEL_TOOLS: "1" }, mic: true });
    const main = await e.open("main", "index.html");
    await main.getByPlaceholder("Ask Engine anything…").waitFor();
    await waitFor("the mute state read", () => e.callsOf("voice_muted").length > 0 || undefined);
    // The default look has an orb: the voice surface is the companion. The voice hotkey toggles,
    // so it is sent again only while the page has not taken it.
    const surface = main.locator("#companion");
    for (let i = 0; i < 3 && !(await surface.isVisible()); i++) {
      await shellEvent(main, "voice-hotkey");
      await waitFor("the voice surface", async () => (await surface.isVisible()) || undefined, 3_000).catch(() => undefined);
    }
    await waitFor("voice listening", async () => /^(listening|hearing)$/.test((await surface.getAttribute("data-state")) ?? "") || undefined, 15_000);
    const hides = (): number => e.callsOf("plugin:window|hide").filter((c) => c.from === "main").length;
    const before = hides();

    // A phrase into the stand-in microphone: speech, then a pause.
    const pcm = new Int16Array(16_000 * 1.8);
    pcm.fill(6_000, 0, 16_000);
    await main.evaluate((b64) => (globalThis as unknown as { __e2eMic: { play(b: string, r: number): Promise<void> } }).__e2eMic.play(b64, 16_000), pcmToBase64(pcm));

    const voiceDown = (): { type: string; reason?: string; text?: string }[] =>
      frames.filter((f) => f.path === "/voice" && f.dir === "down" && f.data !== "<audio>").map((f) => JSON.parse(f.data));
    await waitFor("voice_end", () => voiceDown().some((m) => m.type === "voice_end") || undefined, 30_000);
    const msgs = voiceDown();
    const endAt = msgs.findIndex((m) => m.type === "voice_end");
    const byeAt = msgs.findIndex((m) => m.type === "speak_text" && m.text === "Bye, talk soon!");
    expect(msgs[endAt]).toEqual({ type: "voice_end", reason: "user_asked" });
    expect(byeAt).toBeGreaterThanOrEqual(0);
    expect(byeAt).toBeLessThan(endAt);
    // The overlay closes its voice window (the pill / companion) once the goodbye has played.
    await waitFor("the voice window hidden", () => hides() > before || undefined, 15_000);
  }, T);
});

describe("F16 the model changed in Settings", () => {
  test("the next typed turn is answered by the new brain model, with no restart", async () => {
    const e = await start((req) => ({ text: `This is ${req.model}.` }));
    const widget = await e.open("widget", "widget.html");
    const main = await e.open("main", "index.html");
    const shown = async (text: string): Promise<true | undefined> =>
      (await main.locator("body").innerText()).includes(text) || (await widget.locator("body").innerText()).includes(text) || undefined;
    const ask = async (q: string, answer: string): Promise<void> => {
      const input = main.getByPlaceholder("Ask Engine anything…");
      await input.fill(q);
      await input.press("Enter");
      await waitFor(answer, () => shown(answer), 20_000);
      await waitFor("the turn to end", async () => (await main.locator("body").innerText()).includes("Thinking…") ? undefined : true);
    };
    await ask("Which model are you?", "This is scripted-brain.");

    const s = await e.open("settings", "settings.html");
    await s.getByText("Engine connected").waitFor();
    await tab(s, "Advanced");
    const field = s.locator('[data-role="brain"] input[name="model-brain"]');
    await field.fill("scripted-brain-two");
    await field.press("Tab");
    await waitFor("the new brain saved", () => settingsJson(e).models?.brain?.endsWith(":scripted-brain-two@scripted") || undefined);
    expect(await s.locator('[data-note="restart"]').count()).toBe(0);

    await main.bringToFront();
    await ask("Which model are you now?", "This is scripted-brain-two.");
    expect(model!.chats().map((r) => r.model)).toEqual(["scripted-brain", "scripted-brain-two"]);
    expect(e.callsOf("restart_daemon")).toHaveLength(0);
  }, T);
});
