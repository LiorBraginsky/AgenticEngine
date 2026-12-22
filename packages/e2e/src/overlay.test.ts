/**
 * L1 behavioural e2e: the real daemon (mock model) + the real overlay pages in Chromium.
 * Each test replays a bug Lior hit live on 2026-12-10 (PRs 182, 199, 200) end to end, through
 * the same HTTP/WebSocket path the app uses. What stays unproven here (it needs the Mac shell):
 * global hotkey registration in hotkeys.rs, the shell's wipe in reset.rs, WKWebView quirks.
 * Screenshots land in packages/e2e/artifacts (E2E_SCREENSHOT_DIR).
 */
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { Database } from "bun:sqlite";
import { join, resolve } from "node:path";
import { Engine, REPO_ROOT, closeBrowser, waitFor } from "./harness.js";
import { micShim } from "./mic-shim.js";
import { fakeOpenAIFetch } from "../../../apps/daemon/domains/models/testing/fake-openai-fetch.js";

const T = 60_000;
const FAKE_VOICE_WORKER = resolve(REPO_ROOT, "packages/voice-worker/voice_worker.py");
let engine: Engine | undefined;

afterEach(async () => {
  const e = engine;
  engine = undefined;
  if (e) {
    // No page may have thrown while the test ran.
    const errors = [...e.pageErrors].flatMap(([w, errs]) => errs.map((x) => `${w}: ${x}`));
    await e.stop();
    expect(errors).toEqual([]);
  }
});
afterAll(async () => { await closeBrowser(); });

async function start(opts?: Parameters<typeof Engine.start>[0]): Promise<Engine> {
  engine = await Engine.start(opts);
  return engine;
}

function settingsJson(e: Engine): Record<string, unknown> {
  const raw = e.readData("settings.json");
  return raw === undefined ? {} : (JSON.parse(raw) as Record<string, unknown>);
}

async function tab(page: Page, label: string): Promise<void> {
  await page.locator("#settings-sidebar").getByText(label, { exact: true }).click();
}

describe("palette + widget (a whole turn)", () => {
  test("a turn runs end to end, and the one conversation row leads back to it", async () => {
    const e = await start();
    const widget = await e.open("widget", "widget.html");
    const main = await e.open("main", "index.html");
    const input = main.getByPlaceholder("Ask Engine anything…");
    await input.fill("hello engine");
    await input.press("Enter");
    // The mock model answers through the real daemon with a picker, shown in the widget window.
    await widget.getByRole("button", { name: "Azure" }).waitFor();
    await e.shot(widget, "widget-picker");

    // Answer the picker: the turn completes through the daemon.
    await widget.getByRole("button", { name: "Azure" }).click();
    await waitFor("the turn to end", async () => (await main.locator("body").innerText()).includes("Thinking…") ? undefined : true);
    await e.shot(widget, "widget-after-pick");
    await e.shot(main, "palette-after-answer");

    // Lior, live test 2026-12-14: Engine is one ongoing conversation. The command list has one
    // row for it and no way to start over; that row shows what was said.
    await main.keyboard.press("Escape");
    const row = main.locator(".pl-item-title", { hasText: "To conversation" });
    await row.waitFor();
    const titles = await main.locator(".pl-item-title").allInnerTexts();
    expect(titles).not.toContain("New conversation");
    expect(titles).not.toContain("Continue conversation");
    await e.shot(main, "palette-one-conversation-row");
    await row.click();
    await main.locator(".pl-back").waitFor(); // the chat view
    expect(e.calls.some((c) => c.cmd === "plugin:event|emit_to" && c.args.event === "conversation-reset")).toBe(false);
  }, T);

  test("what was said shows under the conversation row, wherever the answer was shown", async () => {
    const model = fakeModelServer("Я тут і чую тебе.");
    try {
      const e = await start(asPackaged(model));
      const widget = await e.open("widget", "widget.html");
      const main = await e.open("main", "index.html");
      const input = main.getByPlaceholder("Ask Engine anything…");
      await input.fill("Привіт");
      await input.press("Enter");
      await waitFor("the model's answer on screen", async () =>
        (await main.locator("body").innerText()).includes("Я тут і чую тебе") ||
        (await widget.locator("body").innerText()).includes("Я тут і чую тебе") || undefined);
      await waitFor("the turn to end", async () => (await main.locator("body").innerText()).includes("Thinking…") ? undefined : true);
      // Back on the command list (the palette may already be there: the answer went to a card).
      const row = main.locator(".pl-item-title", { hasText: "To conversation" });
      if (!(await row.isVisible())) await main.locator("#query-input").press("Escape");
      await row.click();
      await waitFor("the whole exchange in the palette's chat", async () => {
        const turns = await main.locator(".pl-chat .turn").allInnerTexts();
        return (turns.includes("Привіт") && turns.some((t) => t.includes("Я тут і чую тебе"))) || undefined;
      });
      await e.shot(main, "palette-conversation-after-card");
    } finally {
      await model.stop();
    }
  }, T);

  test("× on an answer card closes only the card: the thread and the palette's chat go on", async () => {
    const model = fakeModelServer("Я тут і чую тебе.");
    try {
      const e = await start(asPackaged(model));
      const widget = await e.open("widget", "widget.html");
      const main = await e.open("main", "index.html");
      const input = main.locator("#query-input");
      await input.fill("Привіт");
      await input.press("Enter");
      // The answer card, then its × (it used to start a new thread and clear the palette's chat).
      await widget.locator(".conversation-card", { hasText: "Я тут і чую тебе" }).waitFor();
      await waitFor("the turn to end", async () => (await main.locator("body").innerText()).includes("Thinking…") ? undefined : true);
      const first = model.requests();
      await widget.getByRole("button", { name: "Close" }).click();
      await waitFor("the card put away", () => e.calls.some((c) => c.cmd === "plugin:event|emit_to" && c.args.event === "conversation-reset") || undefined);
      await input.fill("А далі?");
      await input.press("Enter");
      await waitFor("the second turn at the model", () => model.requests() > first || undefined);
      // Same thread: the model is sent the first exchange as history (its own earlier answer).
      const messages = (model.bodies().at(-1)?.messages ?? []) as { role?: string; content?: unknown }[];
      expect(messages.some((m) => m.role === "assistant" && JSON.stringify(m.content).includes("Я тут і чую тебе"))).toBe(true);
      await waitFor("the turn to end", async () => (await main.locator("body").innerText()).includes("Thinking…") ? undefined : true);
      // The palette's chat still holds everything.
      const row = main.locator(".pl-item-title", { hasText: "To conversation" });
      if (!(await row.isVisible())) await input.press("Escape");
      await row.click();
      await waitFor("both exchanges in the palette's chat", async () => {
        const turns = await main.locator(".pl-chat .turn").allInnerTexts();
        return (turns.includes("Привіт") && turns.includes("А далі?")) || undefined;
      });
    } finally {
      await model.stop();
    }
  }, T);
});

describe("settings: keyboard shortcuts", () => {
  test("recording a shortcut works when the button does not keep focus (WebKit on macOS)", async () => {
    const e = await start();
    const s = await e.open("settings", "settings.html");
    await s.getByText("Engine connected").waitFor();
    const rec = s.locator('[data-hotkey="palette"]');
    await rec.click();
    await s.getByText("Press the new shortcut…").waitFor();
    // WKWebView does not focus a <button> on click, so the keys reach the document, not the
    // button (PR 199). Send them there, as WebKit does, not to the focused element.
    await s.evaluate(() => {
      const g = globalThis as unknown as { document: { body: { dispatchEvent(e: unknown): boolean } }; KeyboardEvent: new (t: string, i: object) => unknown };
      g.document.body.dispatchEvent(new g.KeyboardEvent("keydown", { key: "k", code: "KeyK", ctrlKey: true, altKey: true, bubbles: true, cancelable: true }));
    });
    await waitFor("the new shortcut saved", () => {
      const hk = settingsJson(e).hotkeys as { palette?: string } | undefined;
      return hk?.palette?.includes("K") === true ? hk.palette : undefined;
    });
    // The shell is asked to re-apply hotkeys after this save (the first call is the page load).
    await waitFor("the shell asked to re-apply hotkeys", () => e.callsOf("apply_hotkeys").length >= 2 || undefined);
    await e.shot(s, "settings-shortcut-recorded");
  }, T);

  test("Talk as the main way keeps the command-window shortcut (no lock-out)", async () => {
    const e = await start();
    const s = await e.open("settings", "settings.html");
    await s.getByText("Engine connected").waitFor();
    await s.locator('select[name="usage"]').selectOption("voice");
    await waitFor("usage saved", () => settingsJson(e).usage === "voice" || undefined);
    // Live bug (PR 199): the palette shortcut was released in this mode, so nothing opened Engine.
    // The section re-renders after the save: wait until it shows Talk, then check.
    await waitFor("the Talk view", async () => (await s.locator('select[name="usage"]').inputValue()) === "voice" || undefined);
    await s.locator('[data-hotkey="palette"]').waitFor();
    expect(await s.locator('[data-hotkey="palette"]').isEnabled()).toBe(true);
    expect(await s.locator('[data-hotkey-off="palette"]').count()).toBe(0);
    await e.shot(s, "settings-voice-only");
  }, T);
});

describe("onboarding: languages and their voice models", () => {
  // Producer → consumer: the widget's languages step reads the real daemon's model library,
  // and hands the choice to main, which writes it through the real daemon (its schema must accept
  // the ids) while onboarding is still open, so the models download before the user finishes.
  test("English is the first row; an added language and a changed model are saved on Continue; replies stay unlocked", async () => {
    const e = await start();
    await e.open("main", "index.html");
    const widget = await e.open("widget", "widget.html");
    await widget.locator(".ob-next").click();
    await widget.locator(".ob-next").click();
    await widget.getByText("Which languages do we speak?").waitFor();
    // The daemon's catalogue arrived: the row names its model and size.
    await widget.locator(".ob-choose").click();
    await widget.locator('.ob-vrow[data-row="en"] .ob-vmodel').getByText("Kokoro (English)").waitFor();
    await widget.locator(".ob-add").click();
    await widget.locator('.ob-addlang[data-language="uk"]').click();
    await widget.locator('.ob-vrow[data-row="stt"] .ob-change').click();
    await widget.locator('.ob-menu[data-pick="stt"] .ob-menuitem[data-model="whisper-large-v3-turbo"]').click();
    await e.shot(widget, "onboarding-languages");
    await widget.locator(".ob-next").click();
    // The thinking step: the Engine's ways to think as tiles, none picked for the user.
    await widget.getByText("Who should do my thinking?").waitFor();
    await widget.locator('.ob-prov[data-choice="local"]').waitFor();
    // Every key provider in the Engine's catalogue is a tile, under its short name.
    await widget.locator('.ob-prov[data-choice="google"] .ob-tile-name').getByText("Gemini", { exact: true }).waitFor();
    await widget.locator('.ob-prov[data-choice="compat:openrouter"] .ob-tile-name').getByText("OpenRouter", { exact: true }).waitFor();
    // The marks come with the Engine's catalogue.
    await widget.locator('.ob-prov[data-choice="compat:openrouter"] .ob-logo path').waitFor({ state: "attached" });
    await e.shot(widget, "onboarding-thinking");
    expect(await widget.locator('.ob-prov[aria-checked="true"]').count()).toBe(0);
    await widget.locator(".ob-next").click();
    await widget.getByText("How should I look?").waitFor();
    // Still in onboarding: the write did not wait for Start.
    const voice = await waitFor("the chosen models saved by main", () => {
      const v = (settingsJson(e) as { voice?: { stt?: string; tts?: { languages?: Record<string, string> }; replyLanguage?: string } }).voice;
      return v?.stt === "whisper-large-v3-turbo" ? v : undefined;
    });
    expect(voice.tts?.languages).toMatchObject({ en: "kokoro-en", uk: "holos-uk" });
    expect(voice.replyLanguage ?? "auto").toBe("auto");
  }, T);
});

describe("onboarding: main way (ONB-04)", () => {
  // Producer → consumer across windows: the widget's onboarding hands the picks to main, main
  // writes them through the real daemon, then asks the shell to re-read the hotkeys.
  test("Talk + a shortcut changed on the card are saved, voice turns on, the shell re-applies hotkeys", async () => {
    const e = await start();
    const main = await e.open("main", "index.html");
    const widget = await e.open("widget", "widget.html");
    await widget.locator(".ob-next").click();
    await widget.getByText("How will you mostly use me?").waitFor();
    // No "Both" any more: two ways, each with its own shortcut.
    expect(await widget.locator(".ob-way").count()).toBe(2);
    await widget.locator('.ob-mode[data-usage="voice"]').click();
    await widget.locator('.ob-key[data-hotkey="voice"]').click();
    await widget.evaluate(() => {
      const g = globalThis as unknown as { document: { body: { dispatchEvent(e: unknown): boolean } }; KeyboardEvent: new (t: string, i: object) => unknown };
      g.document.body.dispatchEvent(new g.KeyboardEvent("keydown", { key: "j", code: "KeyJ", altKey: true, bubbles: true, cancelable: true }));
    });
    await widget.locator('.ob-way[data-usage="voice"] .ds-key', { hasText: "J" }).waitFor();
    await e.shot(widget, "onboarding-main-way");
    const applied = e.callsOf("apply_hotkeys").length;
    await widget.locator(".ob-skip").click();
    const saved = await waitFor("the picks saved by main", () => {
      const s = settingsJson(e) as { usage?: string; hotkeys?: { voice?: string; palette?: string }; voice?: { enabled?: boolean } };
      return s.usage === "voice" && s.hotkeys?.voice === "Alt+J" ? s : undefined;
    });
    expect(saved.voice?.enabled).toBe(true);
    // Talk took the main shortcut from the window, which got ⌥⇧Space (PageUp can't open it).
    expect(saved.hotkeys?.palette).toBe("Alt+Shift+Space");
    await waitFor("the shell asked to re-apply hotkeys", () => e.callsOf("apply_hotkeys").length > applied || undefined);
    expect(main.isClosed()).toBe(false);
  }, T);

  test("Skip with Talk stored but not picked opens the command window, never the microphone", async () => {
    const e = await start({ settings: { version: 1, usage: "voice" } });
    await e.open("main", "index.html");
    const widget = await e.open("widget", "widget.html");
    await widget.locator(".ob-next").click();
    await widget.locator('.ob-mode[data-usage="voice"][aria-checked="true"]').waitFor();
    await widget.locator(".ob-skip").click();
    const done = await waitFor("onboarding's end told to main", () => e.calls.find((c) => c.cmd === "plugin:event|emit_to" && c.args.event === "onboarding-done"));
    expect(done.args.payload).toEqual({ way: "keyboard" });
    await waitFor("main opening the command window", () => e.callsOf("open_window").some((c) => c.from === "main" && c.args["label"] === "main") || undefined);
    expect(e.callsOf("set_pill_mode").some((c) => c.args["on"] === true)).toBe(false);
    expect(e.callsOf("note_event").map((c) => c.args["name"])).not.toContain("mic-opened");
  }, T);
});

describe("settings: model", () => {
  test("a key the engine already has is offered, not asked for again", async () => {
    const e = await start({ savedAnthropicKey: true });
    const s = await e.open("settings", "settings.html");
    await s.getByText("Engine connected").waitFor();
    await tab(s, "Model");
    await s.locator('[data-choice="anthropic"]').click();
    // Live bug (PR 199): the saved key showed as saved, yet this screen asked to paste it.
    await s.locator('[data-note="key-saved"]').waitFor();
    await e.shot(s, "settings-saved-key");
    await s.locator('[data-action="use-saved-key"]').click();
    await s.getByText("Engine thinks with Claude (Anthropic).").waitFor();
    await waitFor("the brain saved as the cloud model", () => settingsJson(e).agent === "llm" || undefined);
  }, T);
});

describe("settings: reset", () => {
  test("Reset Engine asks first, then wipes through the shell and restarts", async () => {
    const e = await start();
    e.handlers.set("reset_engine", () => ({ ok: true, failed: [] }));
    const s = await e.open("settings", "settings.html");
    await s.evaluate(() => { (globalThis as unknown as { localStorage: { setItem(k: string, v: string): void } }).localStorage.setItem("e2e-marker", "1"); });
    await tab(s, "About");
    await s.getByRole("button", { name: "Reset Engine…" }).click();
    // First click only explains; nothing is erased yet.
    expect(e.callsOf("reset_engine")).toHaveLength(0);
    await e.shot(s, "settings-reset-confirm");
    await s.getByRole("button", { name: "Erase and restart" }).click();
    await waitFor("finish_reset", () => e.callsOf("finish_reset").length === 1 || undefined);
    expect(e.callsOf("reset_engine")).toHaveLength(1);
    expect(e.callsOf("reset_engine")[0]?.args).toEqual({});
    const marker = await s.evaluate(() => (globalThis as unknown as { localStorage: { getItem(k: string): string | null } }).localStorage.getItem("e2e-marker"));
    expect(marker).toBeNull();
  }, T);
});

// ── Live test 2026-12-10 (evening) ─────────────────────────────────────────────────────────────

/** A local OpenAI-compatible model server (the shape Ollama serves) that always says `reply`. */
function fakeModelServer(reply: string): { url: string; requests: () => number; bodies: () => Record<string, unknown>[]; stop(): Promise<void> } {
  const fake = fakeOpenAIFetch([{ text: reply }]);
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (req) => fake.fetch(req.url, { method: req.method, headers: req.headers, body: await req.text() }),
  });
  return { url: `http://127.0.0.1:${server.port}/v1`, requests: () => fake.requests.length, bodies: () => fake.requests.map((r) => r.body), stop: () => server.stop(true) };
}

/** A daemon set up as Lior's Mac was: no LLM_PROVIDER, settings with agent "default". */
function asPackaged(model: { url: string }): Parameters<typeof Engine.start>[0] {
  return {
    llmProvider: null,
    settings: {
      version: 1,
      agent: "default",
      models: { brain: "openai-compat:fake-model@fake", fast: null, memory: null },
      endpoints: { fake: { baseUrl: model.url, profile: "generic" } },
    },
  };
}

describe("live test 2026-12-10: the default agent is the real model", () => {
  test("a turn with agent 'default' is answered by the model, never the mock's colour picker", async () => {
    const model = fakeModelServer("Привіт! Я тут і чую тебе.");
    try {
      const e = await start(asPackaged(model));
      const widget = await e.open("widget", "widget.html");
      const main = await e.open("main", "index.html");
      // Lior's Mac (settings.json agent "default", no LLM_PROVIDER): the mock answered with
      // "Which color do you want?" and the turn then waited for a pick that never came. The voice
      // path asks the brain through this same turn (main.ts submitText).
      const input = main.getByPlaceholder("Ask Engine anything…");
      await input.fill("Привіт");
      await input.press("Enter");
      // The answer is shown (palette inline or the widget card, as the palette's visibility decides).
      await waitFor("the model's answer on screen", async () =>
        (await main.locator("body").innerText()).includes("Я тут і чую тебе") ||
        (await widget.locator("body").innerText()).includes("Я тут і чую тебе") || undefined);
      expect(model.requests()).toBeGreaterThan(0);
      expect(await widget.getByRole("button", { name: "Azure" }).count()).toBe(0);
      expect(await main.locator("body").innerText()).not.toContain("Which color do you want?");
      // The turn ends: the palette is not left thinking.
      await waitFor("the turn to end", async () => (await main.locator("body").innerText()).includes("Thinking…") ? undefined : true);
      await e.shot(widget, "live-1210-default-agent-answers");
    } finally {
      await model.stop();
    }
  }, T);
});

describe("the card in the widget window closes by its own rule (main.ts)", () => {
  const CONFIRMATION_MS = 1200;

  async function ask(opts: Parameters<typeof Engine.start>[0] = {}): Promise<{ main: Page; widget: Page; cardHides: () => Promise<number>; turnEnded: () => Promise<void> }> {
    let ends = 0;
    const e = await start({ ...opts, onFrame: (f) => { if (f.dir === "down" && typeof f.data === "string" && f.data.includes('"session_end"')) ends += 1; } });
    e.handlers.set("plugin:window|get_all_windows", () => ["main", "widget", "settings", "memory"]);
    await e.context.addInitScript(() => { (globalThis as unknown as { localStorage: Storage }).localStorage.setItem("engine.ui.onboarded", "1"); });
    const widget = await e.open("widget", "widget.html");
    const main = await e.open("main", "index.html");
    await main.keyboard.press("Escape");
    const input = main.getByPlaceholder("Ask Engine anything…");
    await main.clock.install();
    await input.fill("hello engine");
    await input.press("Enter");
    return {
      main,
      widget,
      cardHides: async () => {
        await main.evaluate(async (roundTrips) => {
          const { invoke } = (globalThis as unknown as { __TAURI_INTERNALS__: { invoke(cmd: string): Promise<unknown> } }).__TAURI_INTERNALS__;
          for (let i = 0; i < roundTrips; i += 1) await invoke("e2e_everything_asked_before_this_has_arrived");
        }, 3);
        return e.callsOf("plugin:window|hide").filter((c) => c.from === "main" && c.args.label === "widget").length;
      },
      turnEnded: async () => {
        await waitFor("the turn to end", () => ends > 0 || undefined);
        await main.evaluate(() => new Promise((done) => queueMicrotask(() => done(null))));
      },
    };
  }

  for (const [what, button] of [["cancelled", "Cancel"], ["picked", "Azure"]] as const) {
    test(`${what}: the confirmation stays ${CONFIRMATION_MS} ms, then the card is hidden once`, async () => {
      const { main, widget, cardHides, turnEnded } = await ask();
      await widget.getByRole("button", { name: button }).waitFor();
      await main.clock.pauseAt(Date.now() + 1000);
      const before = await cardHides();
      await widget.getByRole("button", { name: button }).click();
      await turnEnded();
      await main.clock.runFor(CONFIRMATION_MS - 1);
      expect(await cardHides()).toBe(before);
      await main.clock.runFor(1);
      await waitFor("the card to be hidden", async () => (await cardHides()) > before || undefined);
      await main.clock.runFor(10 * CONFIRMATION_MS);
      expect(await cardHides()).toBe(before + 1);
    }, T);
  }

  test("a text answer is never hidden by a timer", async () => {
    const model = fakeModelServer("Я тут і чую тебе.");
    try {
      const { main, widget, cardHides, turnEnded } = await ask(asPackaged(model));
      await widget.locator(".conversation-card", { hasText: "Я тут і чую тебе" }).waitFor();
      await turnEnded();
      await main.clock.pauseAt(Date.now() + 1000);
      const before = await cardHides();
      await main.clock.runFor(60 * CONFIRMATION_MS);
      expect(await cardHides()).toBe(before);
    } finally {
      await model.stop();
    }
  }, T);
});

describe("live test 2026-12-10: the look changes only in Settings", () => {
  test("⌘. does nothing in the palette, and there is no Change look command", async () => {
    const e = await start();
    const main = await e.open("main", "index.html");
    const input = main.getByPlaceholder("Ask Engine anything…");
    await input.waitFor();
    const before = (settingsJson(e).presence as unknown) ?? null;
    await input.press("Meta+Period");
    await input.press("Control+Period");
    await input.fill("look");
    expect(await main.getByText("Change look", { exact: true }).count()).toBe(0);
    // No presence save went out (the toggle used to PUT the next look).
    expect((settingsJson(e).presence as unknown) ?? null).toEqual(before);
    expect(await main.locator("body").innerText()).not.toContain("⌘.");
  }, T);

  test("onboarding's look step points to Settings, not to a hotkey", async () => {
    const e = await start();
    const widget = await e.open("widget", "widget.html");
    await widget.getByText("Continue", { exact: true }).click();
    await widget.getByText("Continue", { exact: true }).click();
    await widget.getByText("Continue", { exact: true }).click(); // languages step, as shown
    await widget.getByText("Continue", { exact: true }).click(); // thinking step, nothing picked
    await widget.getByText("How should I look?").waitFor();
    expect(await widget.locator("body").innerText()).toContain("You can change this later in Settings.");
    expect(await widget.locator("body").innerText()).not.toContain("⌘");
    await e.shot(widget, "live-1210-onboarding-look");
  }, T);
});

describe("live test 2026-12-10: windows open on the monitor in use, and cards can be dragged", () => {
  // In tao's macOS units (points × the monitor's own scale): a 2x MacBook at 0,0 (1728×1117 pt)
  // and a 1x monitor to its right at 1728 pt (2560×1440 pt).
  const MAIN = { name: "main", scaleFactor: 2, position: { x: 0, y: 0 }, size: { width: 3456, height: 2234 }, workArea: { position: { x: 0, y: 74 }, size: { width: 3456, height: 2160 } } };
  const SECOND = { name: "second", scaleFactor: 1, position: { x: 1728, y: 0 }, size: { width: 2560, height: 1440 }, workArea: { position: { x: 1728, y: 25 }, size: { width: 2560, height: 1415 } } };

  function twoMonitors(e: Engine): void {
    // The pointer is at (2500 pt, 600 pt) on the second monitor: tao reports it × the primary's
    // scale. Every (hidden) window still sits on the main monitor.
    e.handlers.set("plugin:window|cursor_position", () => ({ x: 5000, y: 1200 }));
    e.handlers.set("plugin:window|primary_monitor", () => MAIN);
    e.handlers.set("plugin:window|available_monitors", () => [MAIN, SECOND]);
    e.handlers.set("plugin:window|current_monitor", () => MAIN);
    e.handlers.set("plugin:window|outer_position", () => ({ x: 4000, y: 200 }));
    e.handlers.set("plugin:window|scale_factor", () => 2);
    e.handlers.set("plugin:window|get_all_windows", () => ["main", "widget", "settings", "memory"]);
  }
  /** Logical x of every set_position the `from` window asked for (for window `label`). */
  function positions(e: Engine, from: string, label: string): number[] {
    return e.callsOf("plugin:window|set_position")
      .filter((c) => c.from === from && c.args.label === label)
      .map((c) => findXY(c.args.value)?.x)
      .filter((x): x is number => x !== undefined);
  }

  test("onboarding opens on the monitor under the pointer", async () => {
    const e = await start();
    twoMonitors(e);
    const widget = await e.open("widget", "widget.html");
    await widget.getByText("How do you want to use me?").or(widget.getByText("Continue", { exact: true })).first().waitFor();
    const xs = await waitFor("onboarding placed", () => { const p = positions(e, "widget", "widget"); return p.length > 0 ? p : undefined; });
    // Logical x of the second monitor's work area: 1728 … 4288.
    expect(xs[0]!).toBeGreaterThanOrEqual(1728);
    expect(xs[0]!).toBeLessThan(4288);
  }, T);

  test("an answer card goes to the monitor in use, and dragging it moves the window", async () => {
    const e = await start();
    twoMonitors(e);
    // Onboarded already: this test is about the answer card.
    await e.context.addInitScript(() => { (globalThis as unknown as { localStorage: Storage }).localStorage.setItem("engine.ui.onboarded", "1"); });
    const widget = await e.open("widget", "widget.html");
    const main = await e.open("main", "index.html");
    await main.keyboard.press("Escape"); // the palette hides; the answer goes to the widget card
    const input = main.getByPlaceholder("Ask Engine anything…");
    await input.fill("hello engine");
    await input.press("Enter");
    const card = widget.getByRole("button", { name: "Azure" });
    await card.waitFor();
    const xs = await waitFor("card placed", () => { const p = positions(e, "main", "widget"); return p.length > 0 ? p : undefined; });
    // Right-anchored on the second monitor: its work area right edge (4288) minus the card.
    expect(xs[0]!).toBeGreaterThan(3648);
    expect(xs[0]!).toBeLessThan(4288);

    // Drag the card by its background (not a swatch): the widget moves its own window.
    const before = positions(e, "widget", "widget").length;
    const box = await widget.locator("#widget-host").boundingBox();
    if (box === null) throw new Error("no widget host");
    await widget.mouse.move(box.x + 8, box.y + 8);
    await widget.mouse.down();
    await widget.mouse.move(box.x + 60, box.y + 48, { steps: 4 });
    await widget.mouse.up();
    await waitFor("the card window moved by the drag", () => positions(e, "widget", "widget").length > before || undefined);
    // Main placed the card once, when it came up: later shows in the turn do not move it back.
    expect(positions(e, "main", "widget")).toHaveLength(1);
  }, T);

  test("the voice surface (the companion) opens on the monitor in use; a drag is remembered and shown in Settings", async () => {
    const e = await start({
      initScripts: [micShim()],
      env: { AGENTIC_VOICE: "1", AGENTIC_VOICE_PREWARM: "0", AGENTIC_VOICE_WORKER_CMD: JSON.stringify(["python3", FAKE_VOICE_WORKER, "--fake"]) },
    });
    twoMonitors(e);
    await e.context.addInitScript(() => { (globalThis as unknown as { localStorage: Storage }).localStorage.setItem("engine.ui.onboarded", "1"); });
    const main = await e.open("main", "index.html");
    await main.getByPlaceholder("Ask Engine anything…").waitFor();
    // The tray's mute state must be read before voice may start (mount.ts).
    await waitFor("the mute state read", () => e.callsOf("voice_muted").length > 0 || undefined);
    // The default look has an orb: the voice surface is the companion, placed like the pill was.
    const pill = main.locator("#companion");
    // The voice hotkey (lib.rs emits this event to the main window).
    await waitFor("the pill on screen", async () => {
      if (await pill.isVisible()) return true;
      await main.evaluate(() => (globalThis as unknown as { __e2eDeliver(e: string, p: unknown): void }).__e2eDeliver("voice-hotkey", null));
      return undefined;
    });
    // Top-right of the SECOND monitor's work area (1728 … 4288 pt), not the main one's.
    const shown = await waitFor("the pill placed", () => { const p = positions(e, "main", "main"); return p.length > 0 ? p : undefined; });
    const x0 = shown.at(-1)!;
    // Voice is really on (fake worker, stand-in microphone): the pill stays, it is not an error moment.
    await waitFor("voice listening", async () => /^(listening|hearing|thinking|speaking)$/.test((await pill.getAttribute("data-state")) ?? "") || undefined);
    expect(x0).toBeGreaterThan(4288 - 420);
    expect(x0).toBeLessThan(4288);

    // Once the pill sits there, the shell reports that monitor as the window's own.
    e.handlers.set("plugin:window|current_monitor", () => SECOND);
    const before = positions(e, "main", "main").length;
    const box = await pill.boundingBox();
    if (box === null) throw new Error("no pill");
    // By its background, left and down.
    await main.mouse.move(box.x + 60, box.y + box.height - 10);
    await main.mouse.down();
    await main.mouse.move(box.x - 240, box.y + box.height + 190, { steps: 6 });
    await main.mouse.up();
    const moved = await waitFor("the pill window moved by the drag", () => { const p = positions(e, "main", "main"); return p.length > before ? p : undefined; });
    expect(moved.at(-1)!).toBeLessThan(x0);

    // Remembered in the Engine's settings as the custom place…
    const saved = await waitFor("the dragged place saved", () => {
      const a = settingsJson(e).appearance as { pill?: { position?: string; custom?: { x: number; y: number } | null } } | undefined;
      return a?.pill?.position === "custom" && a.pill.custom ? a.pill : undefined;
    });
    expect(saved.custom!.x).toBeGreaterThan(0);
    expect(saved.custom!.x).toBeLessThan(1);
    expect(saved.custom!.y).toBeGreaterThan(0);

    // …and Settings → Appearance says so, instead of still showing "Top right".
    const settings = await e.open("settings", "settings.html");
    await tab(settings, "Appearance");
    const position = settings.locator('select[name="pill-position"]');
    await waitFor("Appearance shows the dragged place", async () => (await position.inputValue()) === "custom" || undefined);

    // Picking a corner in Settings moves the pill that is on screen, on the monitor it is on.
    const n = positions(e, "main", "main").length;
    await position.selectOption("bottom-left");
    const back = await waitFor("the pill moved to the picked corner", () => { const p = positions(e, "main", "main"); return p.length > n ? p : undefined; });
    // Bottom-left of the second monitor's work area: its left edge (1728 pt) plus the margin.
    expect(back.at(-1)!).toBeGreaterThanOrEqual(1728);
    expect(back.at(-1)!).toBeLessThan(1728 + 60);
    await waitFor("the picked corner saved", () => (settingsJson(e).appearance as { pill?: { position?: string } } | undefined)?.pill?.position === "bottom-left" || undefined);
  }, T);

  test("the palette's orb hangs over its top-right corner in a window of its own, and leaves with the palette", async () => {
    const e = await start();
    twoMonitors(e); // the main window reports (4000, 200) px at scale 2: (2000, 100) pt
    e.handlers.set("plugin:window|outer_size", () => ({ width: 1500, height: 948 }));
    e.handlers.set("plugin:window|get_all_windows", () => ["main", "widget", "orb", "settings", "memory"]);
    await e.context.addInitScript(() => { (globalThis as unknown as { localStorage: Storage }).localStorage.setItem("engine.ui.onboarded", "1"); });
    const main = await e.open("main", "index.html");
    await main.getByPlaceholder("Ask Engine anything…").waitFor();
    // No small orb in the search row any more.
    expect(await main.locator(".pl-search .presence").count()).toBe(0);
    const shows = (): number => e.callsOf("plugin:window|show").filter((c) => c.from === "main" && c.args.label === "orb").length;
    const hides = (): number => e.callsOf("plugin:window|hide").filter((c) => c.from === "main" && c.args.label === "orb").length;
    expect(shows()).toBe(0);

    // The shell shows and focuses the palette: the focus is what the webview sees.
    await main.evaluate(() => { (globalThis as unknown as { dispatchEvent(e: Event): void }).dispatchEvent(new Event("focus")); });
    await waitFor("the orb window shown", () => shows() > 0 || undefined);
    // Its centre (62 pt into the 124 pt window) is 21 pt inside the palette's right edge
    // (2000 + 750) and 17 pt below its top (100).
    const at = e.callsOf("plugin:window|set_position").filter((c) => c.from === "main" && c.args.label === "orb").map((c) => findXY(c.args.value)).at(-1)!;
    expect(at).toEqual({ x: 2000 + 750 - 21 - 62, y: 100 + 17 - 62 });
    // It was told what to draw before it was shown.
    const told = e.calls.findIndex((c) => c.args["event"] === "orb-state");
    const shown = e.calls.findIndex((c) => c.cmd === "plugin:window|show" && c.args["label"] === "orb");
    expect(told).toBeGreaterThanOrEqual(0);
    expect(told).toBeLessThan(shown);

    // The palette's hotkey hides it from the shell: the orb goes with it.
    await main.evaluate(() => (globalThis as unknown as { __e2eDeliver(e: string, p: unknown): void }).__e2eDeliver("panel-hidden", null));
    await waitFor("the orb window hidden", () => hides() > 0 || undefined);
  }, T);

  test("the companion: a click closes and reopens the mic; it tucks behind the screen edge with the mic closed; a click brings it back listening", async () => {
    const e = await start({
      initScripts: [micShim()],
      env: { AGENTIC_VOICE: "1", AGENTIC_VOICE_PREWARM: "0", AGENTIC_VOICE_WORKER_CMD: JSON.stringify(["python3", FAKE_VOICE_WORKER, "--fake"]) },
    });
    twoMonitors(e);
    await e.context.addInitScript(() => { (globalThis as unknown as { localStorage: Storage }).localStorage.setItem("engine.ui.onboarded", "1"); });
    const main = await e.open("main", "index.html");
    await main.getByPlaceholder("Ask Engine anything…").waitFor();
    await waitFor("the mute state read", () => e.callsOf("voice_muted").length > 0 || undefined);
    const companion = main.locator("#companion");
    const hotkey = (): Promise<void> => main.evaluate(() => (globalThis as unknown as { __e2eDeliver(e: string, p: unknown): void }).__e2eDeliver("voice-hotkey", null));
    const listening = (): Promise<true | undefined> => (async () => /^(listening|hearing)$/.test((await companion.getAttribute("data-state")) ?? "") || undefined)();
    const micOpened = (): Promise<number> => main.evaluate(() => (globalThis as unknown as { __e2eMic: { opened: number } }).__e2eMic.opened);

    // Summoned: on screen at once, and it listens.
    await waitFor("the companion on screen", async () => {
      if (await companion.isVisible()) return true;
      await hotkey();
      return undefined;
    });
    await waitFor("voice listening", listening);
    expect(await micOpened()).toBe(1);
    expect(await companion.getAttribute("data-tucked")).toBeNull();
    // The window dropped its glass for the bare orb.
    expect(e.callsOf("set_window_bare").at(-1)?.args).toMatchObject({ bare: true });
    const out = positions(e, "main", "main").at(-1)!;
    e.handlers.set("plugin:window|current_monitor", () => SECOND);

    // One click on the orb: the mic closes, the orb stays. Another: it listens again.
    await main.locator("#companion .cp-orb").click();
    await waitFor("the mic closed", async () => (await companion.getAttribute("data-state")) === "muted" || undefined);
    expect(await companion.getAttribute("data-tucked")).toBeNull();
    await main.locator("#companion .cp-orb").click();
    await waitFor("listening after the second click", listening);
    expect(await micOpened()).toBe(2);
    // Muted from the orb once more, then tucked away: that mute ends with the conversation.
    await main.locator("#companion .cp-orb").click();
    await waitFor("the mic closed again", async () => (await companion.getAttribute("data-state")) === "muted" || undefined);

    // The shortcut again: the conversation ends and the orb goes half behind the right edge.
    const before = positions(e, "main", "main").length;
    await hotkey();
    await waitFor("the companion tucked", async () => (await companion.getAttribute("data-tucked")) === "right" || undefined);
    // It floats there: the last move puts the orb's centre (the 240 pt window's middle) on the
    // second monitor's right edge, 4288 pt, after moves in between.
    await waitFor("the window at the edge", () => positions(e, "main", "main").at(-1) === 4288 - 120 || undefined);
    const path = positions(e, "main", "main").slice(before);
    expect(path.length).toBeGreaterThan(2);
    expect(path.every((x) => x >= out && x <= 4288 - 120)).toBe(true);
    await waitFor("voice ended", async () => (await companion.getAttribute("data-state")) === "idle" || undefined);
    expect(await companion.isVisible()).toBe(true);
    expect(await micOpened()).toBe(2); // nothing reopened the mic

    // A click on the tucked orb: back where it stood, and it listens again.
    await main.locator("#companion .cp-orb").click();
    await waitFor("the companion out again", async () => (await companion.getAttribute("data-tucked")) === null || undefined);
    await waitFor("back at its place", () => positions(e, "main", "main").at(-1) === out || undefined);
    await waitFor("voice listening again", listening);
    expect(await micOpened()).toBe(3);
  }, T);
});

/** The {x, y} inside a serialized tauri Position ({ Logical: { x, y } } or similar). */
function findXY(v: unknown): { x: number; y: number } | undefined {
  if (v === null || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  if (typeof o.x === "number" && typeof o.y === "number") return { x: o.x, y: o.y };
  for (const k of Object.keys(o)) {
    const r = findXY(o[k]);
    if (r !== undefined) return r;
  }
  return undefined;
}

describe("speak first, with permission (ADR-0022)", () => {
  /** One monitor and real windows: main shows a card only once its window is on screen. */
  function oneMonitor(e: Engine): void {
    const ONE = { name: "one", scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 1440, height: 900 }, workArea: { position: { x: 0, y: 25 }, size: { width: 1440, height: 875 } } };
    e.handlers.set("plugin:window|cursor_position", () => ({ x: 700, y: 400 }));
    e.handlers.set("plugin:window|primary_monitor", () => ONE);
    e.handlers.set("plugin:window|available_monitors", () => [ONE]);
    e.handlers.set("plugin:window|current_monitor", () => ONE);
    e.handlers.set("plugin:window|scale_factor", () => 1);
    e.handlers.set("plugin:window|get_all_windows", () => ["main", "widget", "settings", "memory"]);
  }

  test("a commitments card's Open brings up the palette on the rituals view", async () => {
    const e = await start({ settings: { proactivity: { speakFirst: "once" } } });
    oneMonitor(e);
    const res = await fetch(`http://127.0.0.1:${e.port}/proactive/offer`, {
      method: "POST",
      headers: { authorization: `Bearer ${e.token}`, "content-type": "application/json" },
      body: JSON.stringify({ trigger: { kind: "reminder", id: "c-2", label: "Open loops" }, text: "Two promises are due today.", action: { kind: "open_commitments" } }),
    });
    expect(res.status).toBe(202);
    await e.context.addInitScript(() => { (globalThis as unknown as { localStorage: Storage }).localStorage.setItem("engine.ui.onboarded", "1"); });
    const widget = await e.open("widget", "widget.html");
    const main = await e.open("main", "index.html");
    const card = widget.locator(".proactive-card");
    await card.getByRole("button", { name: "Open" }).click();
    await waitFor("the card to close", async () => ((await card.count()) === 0 ? true : undefined));
    // Tauri shows and focuses the palette (the webview has no focus right of its own).
    expect(e.callsOf("open_window").some((c) => c.from === "main" && c.args["label"] === "main")).toBe(true);
    await main.locator(".rt-panel").waitFor();
  }, T);

  test("a trigger's card reaches the widget from the real daemon; Never for this is saved", async () => {
    const e = await start({ settings: { proactivity: { speakFirst: "once" } } });
    // A trigger source offers before the windows open: the main window's first poll picks it up.
    const res = await fetch(`http://127.0.0.1:${e.port}/proactive/offer`, {
      method: "POST",
      headers: { authorization: `Bearer ${e.token}`, "content-type": "application/json" },
      body: JSON.stringify({ trigger: { kind: "reminder", id: "c-1", label: "Call the bank" }, text: "You asked me to remind you to call the bank. It closes at six." }),
    });
    expect(res.status).toBe(202);
    // Past first run: a card never ends onboarding (it waits for it), which would hide the card here.
    await e.context.addInitScript(() => { (globalThis as unknown as { localStorage: Storage }).localStorage.setItem("engine.ui.onboarded", "1"); });
    oneMonitor(e);
    const widget = await e.open("widget", "widget.html");
    await e.open("main", "index.html");
    const card = widget.locator(".proactive-card");
    await card.waitFor();
    // The cue's window was shown before the card was sent to it (the daemon speaks after "shown").
    const order = e.calls.map((c) => (c.cmd === "plugin:window|show" && c.args["label"] === "widget" ? "show" : c.args["event"] === "show-proactive" ? "card" : "")).filter((x) => x !== "");
    expect(order.slice(0, 2)).toEqual(["show", "card"]);
    expect(await card.locator(".proactive-text").innerText()).toBe("You asked me to remind you to call the bank.");
    expect(await card.locator(".proactive-kind").innerText()).toBe("Reminder · Call the bank");
    // "Ask each time": a Say it button; nothing was spoken on its own (no voice session anyway).
    await card.getByRole("button", { name: "Say it" }).waitFor();
    await card.getByRole("button", { name: "Why?" }).click();
    expect(await card.locator(".proactive-why").innerText()).toContain("ask each time");
    await e.shot(widget, "speak-first-card");
    await card.getByRole("button", { name: "Never for this" }).click();
    await waitFor("the card to close", async () => ((await widget.locator(".proactive-card").count()) === 0 ? true : undefined));
    await waitFor("Never for this saved", () => {
      const p = settingsJson(e)["proactivity"] as { silenced?: unknown[] } | undefined;
      return p?.silenced?.length === 1 ? true : undefined;
    });
    expect((settingsJson(e)["proactivity"] as { silenced: unknown[] }).silenced).toEqual([{ key: "reminder:c-1", label: "Call the bank", why: "never" }]);
  }, T);
});

describe("one conversation: the palette, the answer card and Memory read the daemon's feed", () => {
  test("turns show once everywhere, survive a reload of the palette, and Memory opens on History and Facts", async () => {
    const model = fakeModelServer("Noted, I will keep that in mind.");
    try {
      const e = await start(asPackaged(model));
      const widget = await e.open("widget", "widget.html");
      const main = await e.open("main", "index.html");
      const ask = async (q: string): Promise<void> => {
        const input = main.getByPlaceholder(/Ask/);
        await input.fill(q);
        await input.press("Enter");
        await waitFor("the answer to be stored", async () => {
          const r = await fetch(`http://127.0.0.1:${e.port}/memory/conversation`, { headers: { authorization: `Bearer ${e.token}` } });
          const body = (await r.json()) as { messages: { content: string }[] };
          return body.messages.some((m) => m.content === q) && body.messages[0]?.content !== q ? true : undefined;
        });
        await waitFor("the turn to end", async () => (await main.locator("body").innerText()).includes("Thinking…") ? undefined : true);
      };
      await ask("first question");
      await ask("second question");
      // The answer card: the earlier turn comes from the daemon, each message once.
      await waitFor("the card to show both turns", async () =>
        (await widget.locator(".conversation .turn").allInnerTexts()).includes("first question") || undefined);
      expect(await widget.locator(".conversation .turn").allInnerTexts()).toEqual([
        "first question", "Noted, I will keep that in mind.", "second question", "Noted, I will keep that in mind.",
      ]);
      await e.shot(widget, "one-conversation-card");

      // The palette after a restart (page reload): the chat opens on what was said, with times.
      await main.reload();
      const chatTurns = main.locator(".pl-chat .turn");
      await main.getByPlaceholder(/Ask/).press("Enter"); // nothing typed: the conversation row opens the chat
      await waitFor("the chat to fill from the daemon", async () => ((await chatTurns.count()) === 4 ? true : undefined));
      expect(await chatTurns.allInnerTexts()).toEqual([
        "first question", "Noted, I will keep that in mind.", "second question", "Noted, I will keep that in mind.",
      ]);
      expect(await main.locator(".pl-chat .feed-time").count()).toBe(4);
      await e.shot(main, "one-conversation-palette-after-reload");

      // Memory: home lists the sections; History is the same conversation in the same order; Back.
      const memory = await e.open("memory", "memory.html");
      const sections = memory.locator("#mem-home .mem-section-title");
      await sections.first().waitFor();
      expect(await sections.allInnerTexts()).toEqual(["History", "Facts"]);
      expect(await memory.locator("body").innerText()).not.toMatch(/thread|[0-9a-f]{8}-[0-9a-f]{4}/i);
      await memory.locator('[data-section="history"]').click();
      const historyTurns = memory.locator("#mem-history .turn");
      await waitFor("History to load", async () => ((await historyTurns.count()) === 4 ? true : undefined));
      expect(await historyTurns.allInnerTexts()).toEqual(await chatTurns.allInnerTexts());
      await e.shot(memory, "one-conversation-memory-history");
      await memory.keyboard.press("Escape");
      await memory.locator("#mem-home").waitFor({ state: "visible" });
      await memory.locator('[data-section="facts"]').click();
      await memory.locator("#mem-facts .empty").waitFor();
      await memory.locator("#mem-back").click();
      await memory.locator("#mem-home").waitFor({ state: "visible" });
    } finally {
      await model.stop();
    }
  }, T);
});

describe("one conversation: a ritual is a labelled block inside it", () => {
  test("Start keeps the chat, runs in the same thread, and a label marks where it began", async () => {
    const model = fakeModelServer("Got it.");
    try {
      const e = await start(asPackaged(model));
      await e.open("widget", "widget.html");
      const main = await e.open("main", "index.html");
      const api = async <T>(path: string): Promise<T> =>
        (await (await fetch(`http://127.0.0.1:${e.port}${path}`, { headers: { authorization: `Bearer ${e.token}` } })).json()) as T;
      const stored = (): Promise<{ messages: { content: string }[] }> => api("/memory/conversation");
      const ask = async (q: string): Promise<void> => {
        const input = main.getByPlaceholder(/Ask/);
        await input.fill(q);
        await input.press("Enter");
        await waitFor("the answer to be stored", async () => ((await stored()).messages[0]?.content === "Got it." && (await stored()).messages.some((m) => m.content === q) ? true : undefined));
        await waitFor("the turn to end", async () => (await main.locator("body").innerText()).includes("Thinking…") ? undefined : true);
      };
      await ask("first question");
      await ask("second question");

      // A due run, written where the scheduler would put it (the daemon reads it on each request).
      const now = Date.now();
      const db = new Database(join(e.dataDir, "rituals.sqlite"));
      try {
        db.query("INSERT INTO rituals (id, name, purpose, times, days, enabled, created_at, updated_at) VALUES ('r1', 'Morning check-in', '', '[\"03:00\"]', '[]', 0, ?, ?)").run(now, now);
        db.query("INSERT INTO ritual_runs (id, ritual_id, scheduled_for, status) VALUES ('run1', 'r1', ?, 'due')").run(now - 60_000);
      } finally {
        db.close();
      }
      await main.keyboard.press("Escape");
      await main.locator('.pl-item[data-id="rituals"]').click();
      await main.locator(".rt-panel").getByRole("button", { name: "Start" }).click();
      await waitFor("the opening's answer to be stored", async () => ((await stored()).messages.length === 6 ? true : undefined));
      await waitFor("the turn to end", async () => (await main.locator("body").innerText()).includes("Thinking…") ? undefined : true);

      // One thread; nothing was reset; the chat holds the earlier words, the label, then the ritual.
      expect((await api<{ threads: unknown[] }>("/memory/threads")).threads).toHaveLength(1);
      expect(e.calls.some((c) => c.cmd === "plugin:event|emit_to" && c.args.event === "conversation-reset")).toBe(false);
      const rowsOf = async (page: Page, root: string): Promise<string[]> => page.locator(`${root} .feed-marker, ${root} .turn`).allInnerTexts();
      const expected = (rows: string[]): void => {
        expect(rows.slice(0, 4)).toEqual(["first question", "Got it.", "second question", "Got it."]);
        expect(rows[4]).toMatch(/^Morning check-in · started \d{1,2}:\d{2}/);
        expect(rows.slice(5)).toEqual(["▶ Morning check-in", "Got it."]);
      };
      await waitFor("the label in the chat", async () => ((await rowsOf(main, ".pl-chat")).length === 7 ? true : undefined));
      expected(await rowsOf(main, ".pl-chat"));
      await e.shot(main, "ritual-block-palette");

      const memory = await e.open("memory", "memory.html");
      await memory.locator('[data-section="history"]').click();
      await waitFor("History with the label", async () => ((await rowsOf(memory, "#mem-history")).length === 7 ? true : undefined));
      expected(await rowsOf(memory, "#mem-history"));
      expect(await memory.locator("body").innerText()).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}|run1|r1\b/i);
      await e.shot(memory, "ritual-block-memory-history");
    } finally {
      await model.stop();
    }
  }, T);
});
