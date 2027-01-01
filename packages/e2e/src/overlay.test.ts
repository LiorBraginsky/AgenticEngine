import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { Database } from "bun:sqlite";
import { join, resolve } from "node:path";
import { CLEANUP_LIMIT_MS, Engine, REPO_ROOT, closeBrowser, settled, waitFor } from "./harness.js";
import { micShim } from "./mic-shim.js";
import { UNPAINTED_ORB } from "./tauri-shim.js";
import { fakeOpenAIFetch } from "../../../test-setup/model-fakes/fake-openai-fetch.js";
import { requestOfTurn } from "../../../test-setup/turn-request.js";

const T = 60_000;
const FAKE_VOICE_WORKER = resolve(REPO_ROOT, "packages/voice-worker/voice_worker.py");
let engine: Engine | undefined;

afterEach(async () => {
  const e = engine;
  engine = undefined;
  if (e) {
    const errors = [...e.pageErrors].flatMap(([w, errs]) => errs.map((x) => `${w}: ${x}`));
    await e.stop();
    expect(errors).toEqual([]);
  }
}, CLEANUP_LIMIT_MS);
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
    await widget.getByRole("button", { name: "Azure" }).waitFor();
    await e.shot(widget, "widget-picker");

    await widget.getByRole("button", { name: "Azure" }).click();
    await waitFor("the turn to end", async () => (await main.locator("body").innerText()).includes("Thinking…") ? undefined : true);
    await e.shot(widget, "widget-after-pick");
    await e.shot(main, "palette-after-answer");

    await main.keyboard.press("Escape");
    const row = main.locator(".pl-item-title", { hasText: "To conversation" });
    await row.waitFor();
    const titles = await main.locator(".pl-item-title").allInnerTexts();
    expect(titles).not.toContain("New conversation");
    expect(titles).not.toContain("Continue conversation");
    await e.shot(main, "palette-one-conversation-row");
    await row.click();
    await main.locator(".pl-back").waitFor();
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
      await widget.locator(".conversation-card", { hasText: "Я тут і чую тебе" }).waitFor();
      await waitFor("the turn to end", async () => (await main.locator("body").innerText()).includes("Thinking…") ? undefined : true);
      await widget.getByRole("button", { name: "Close" }).click();
      await waitFor("the card put away", () => e.calls.some((c) => c.cmd === "plugin:event|emit_to" && c.args.event === "conversation-reset") || undefined);
      await input.fill("А далі?");
      await input.press("Enter");
      const chats = (): { messages: { role: string; content?: unknown }[] }[] => model.bodies().map((b) => ({ messages: (b.messages ?? []) as { role: string; content?: unknown }[] }));
      const asked = await waitFor("the second turn at the model", () => {
        const all = chats();
        return all.some((r) => r.messages.findLast((m) => m.role === "user")?.content === "А далі?") ? all : undefined;
      });
      const { messages } = requestOfTurn(asked, "А далі?");
      expect(messages.some((m) => m.role === "assistant" && JSON.stringify(m.content).includes("Я тут і чую тебе"))).toBe(true);
      await waitFor("the turn to end", async () => (await main.locator("body").innerText()).includes("Thinking…") ? undefined : true);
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
    await s.evaluate(() => {
      const g = globalThis as unknown as { document: { body: { dispatchEvent(e: unknown): boolean } }; KeyboardEvent: new (t: string, i: object) => unknown };
      g.document.body.dispatchEvent(new g.KeyboardEvent("keydown", { key: "k", code: "KeyK", ctrlKey: true, altKey: true, bubbles: true, cancelable: true }));
    });
    await waitFor("the new shortcut saved", () => {
      const hk = settingsJson(e).hotkeys as { palette?: string } | undefined;
      return hk?.palette?.includes("K") === true ? hk.palette : undefined;
    });
    await waitFor("the shell asked to re-apply hotkeys", () => e.callsOf("apply_hotkeys").length >= 2 || undefined);
    await e.shot(s, "settings-shortcut-recorded");
  }, T);

  test("with the main way of an older version stored, both shortcuts are shown and the command window's is in use (no lock-out)", async () => {
    const e = await start({ settings: { version: 1, usage: "voice" } });
    const s = await e.open("settings", "settings.html");
    await s.getByText("Engine connected").waitFor();
    await s.locator('[data-hotkey="voice"]').waitFor();
    expect(await s.locator('[data-hotkey="palette"]').isEnabled()).toBe(true);
    expect(await s.locator('[data-hotkey-off="palette"]').count()).toBe(0);
    expect(await s.locator('select[name="usage"]').count()).toBe(0);
    await e.shot(s, "settings-voice-only");
  }, T);
});

describe("onboarding: languages and their voice models", () => {
  test("the step asks only for languages; an added one is saved on Continue with its own voice; replies stay unlocked", async () => {
    const e = await start();
    await e.open("main", "index.html");
    const widget = await e.open("widget", "widget.html");
    await widget.locator(".ob-next").click();
    await widget.getByText("Which languages do we speak?").waitFor();
    await widget.locator('.ob-row[data-language="en"]').waitFor();
    await widget.locator(".ob-add").click();
    await widget.locator('.ob-addlang[data-language="uk"]').click();
    await widget.locator('.ob-row[data-language="uk"]').waitFor();
    await e.shot(widget, "onboarding-languages");
    await widget.locator(".ob-next").click();
    await widget.getByText("Who should do my thinking?").waitFor();
    await widget.locator('.ob-prov[data-choice="local"]').waitFor();
    await widget.locator('.ob-prov[data-choice="google"] .ob-tile-name').getByText("Gemini", { exact: true }).waitFor();
    await widget.locator('.ob-prov[data-choice="compat:openrouter"] .ob-tile-name').getByText("OpenRouter", { exact: true }).waitFor();
    await widget.locator('.ob-prov[data-choice="compat:openrouter"] .ob-logo path').waitFor({ state: "attached" });
    await e.shot(widget, "onboarding-thinking");
    expect(await widget.locator('.ob-prov[aria-checked="true"]').count()).toBe(0);
    await widget.locator(".ob-next").click();
    await widget.getByText("How should I look?").waitFor();
    const voice = await waitFor("the chosen languages saved by main", () => {
      const v = (settingsJson(e) as { voice?: { stt?: string; tts?: { languages?: Record<string, string> }; replyLanguage?: string } }).voice;
      return v?.tts?.languages?.["uk"] !== undefined ? v : undefined;
    });
    expect(voice.tts?.languages).toMatchObject({ en: "pokka", uk: "pokka" });
    expect(voice.replyLanguage ?? "auto").toBe("auto");
  }, T);
});

describe("onboarding: who does the thinking", () => {
  test("service, key, model: each on its own screen; Continue saves the model picked from the filtered list", async () => {
    const e = await start();
    await e.open("main", "index.html");
    const widget = await e.open("widget", "widget.html");
    let keyGiven = false;
    await widget.route((u) => u.pathname === "/settings" || u.pathname === "/settings/key", async (route) => {
      const url = new URL(route.request().url());
      if (route.request().method() === "OPTIONS") return route.fallback();
      const typed = url.pathname === "/settings/key";
      keyGiven ||= typed;
      const res = await route.fetch({ url: `http://127.0.0.1:${e.port}/settings`, ...(typed ? { method: "GET" } : {}) });
      const view = (await res.json()) as { status: { keys: { provider: string; state: string }[] } };
      const keys = [...view.status.keys.filter((k) => !keyGiven || k.provider !== "compat:openrouter"), ...(keyGiven ? [{ name: "K", label: "OpenRouter", provider: "compat:openrouter", setCommand: "", state: "present" }] : [])];
      return route.fulfill({ response: res, json: { ...view, status: { ...view.status, keys } } });
    });
    const model = (i: number) => ({ id: i === 0 ? "anthropic/claude-sonnet-5.5" : `lab/m-${i}`, name: `Model ${i}`, free: i === 11, maker: "Lab", contextTokens: 128_000, inPrice: i === 11 ? 0 : i, outPrice: i === 11 ? 0 : i * 4, created: i });
    await widget.route((u) => u.pathname === "/settings/remote-models", (route) =>
      route.fulfill({ json: { reachable: true, models: Array.from({ length: 12 }, (_, i) => model(i)) }, headers: { "access-control-allow-origin": "*" } }));
    for (let i = 0; i < 2; i += 1) await widget.locator(".ob-next").click();
    await widget.locator('.ob-prov[data-choice="compat:openrouter"]').click();
    expect(await widget.locator(".ob-flow").count()).toBe(0);
    await widget.locator(".ob-next").click();
    await widget.getByText("Connect OpenRouter").waitFor();
    await widget.locator('input[name="setup-key"]').fill(["test", "not", "a", "key"].join("-"));
    await widget.locator(".ob-next").click();
    await widget.getByText("Pick a model", { exact: true }).waitFor();
    expect(await widget.locator(".ob-prov").count()).toBe(0);
    expect(await widget.locator('.ml-row[aria-checked="true"]').getAttribute("data-model")).toBe("anthropic/claude-sonnet-5.5");
    expect(await widget.locator(".ob-flow .check").isVisible()).toBe(false);
    const free = widget.locator('[data-filter="free"]');
    const image = (): Promise<string> => free.evaluate((n) => n.ownerDocument.defaultView!.getComputedStyle(n).backgroundImage);
    expect(await image()).toBe("none");
    await free.hover();
    expect(await image()).toStartWith("linear-gradient");
    expect(await image()).not.toContain("rgba(0, 0, 0, 0)");
    await free.click();
    await widget.locator('.ml-row[data-model="lab/m-11"]').click();
    expect(await widget.locator(".ml-row").count()).toBe(1);
    const paint = (): Promise<string> => widget.locator(".ml-row").evaluate((n) => { const s = n.ownerDocument.defaultView!.getComputedStyle(n); return `${s.backgroundColor} ${s.backgroundImage}`; });
    await widget.locator(".ob-next").hover();
    const chosen = await paint();
    await widget.locator(".ml-row").hover();
    expect(await paint()).not.toBe(chosen);
    expect(await widget.locator(".ob-flow .check").isVisible()).toBe(true);
    expect(await widget.locator('[data-note="tools-warning"]').isVisible()).toBe(false);
    await e.shot(widget, "onboarding-pick-model");
    await widget.locator(".ob-next").click();
    await widget.getByText("How should I look?").waitFor();
    const saved = settingsJson(e) as { agent?: string; models?: { brain?: string }; endpoints?: Record<string, { tools?: boolean }> };
    expect(saved.agent).toBe("llm");
    expect(saved.models?.brain).toBe("openai-compat:lab/m-11@openrouter");
    expect(saved.endpoints?.["openrouter"]?.tools).toBe(false);
    await widget.locator(".ob-back").click();
    await widget.getByText("I think with Model 11").waitFor();
    await e.shot(widget, "onboarding-model-connected");
  }, T);
});

describe("onboarding: voice and the two shortcuts", () => {
  type Stored = { usage?: string; hotkeys?: { voice?: string; palette?: string }; voice?: { enabled?: boolean; tts?: { languages?: Record<string, string> } } };
  const saved = (e: Engine): Stored => settingsJson(e) as Stored;
  const micOpened = (e: Engine): boolean => e.callsOf("set_pill_mode").some((c) => c.args["on"] === true) || e.callsOf("note_event").some((c) => c.args["name"] === "mic-opened");
  const goTo = async (widget: Page, words: string): Promise<void> => {
    while (!(await widget.getByText(words, { exact: true }).isVisible())) {
      const step = await widget.locator(".onboarding-card").getAttribute("data-step");
      await widget.locator(".ob-next").click();
      await widget.locator(`.onboarding-card:not([data-step="${step}"])`).waitFor();
    }
  };

  test("a shortcut changed on its tile is saved and applied by the shell at once; what an older version stored as the main way stays", async () => {
    const e = await start({ settings: { version: 1, usage: "keyboard" } });
    await e.open("main", "index.html");
    const widget = await e.open("widget", "widget.html");
    await goTo(widget, "Two ways to call me");
    expect(await widget.locator("[data-hotkey]").count()).toBe(2);
    await e.shot(widget, "onboarding-shortcuts");
    await widget.locator('[data-hotkey="voice"]').click();
    const applied = e.callsOf("apply_hotkeys").length;
    await widget.evaluate(() => {
      const g = globalThis as unknown as { document: { body: { dispatchEvent(e: unknown): boolean } }; KeyboardEvent: new (t: string, i: object) => unknown };
      g.document.body.dispatchEvent(new g.KeyboardEvent("keydown", { key: "j", code: "KeyJ", altKey: true, bubbles: true, cancelable: true }));
    });
    await widget.locator('[data-hotkey="voice"] kbd', { hasText: "J" }).waitFor();
    await waitFor("the shortcut saved by main", () => saved(e).hotkeys?.voice === "Alt+J" || undefined);
    await waitFor("the shell asked to re-apply hotkeys", () => e.callsOf("apply_hotkeys").length > applied || undefined);
    await widget.locator(".ob-skip").click();
    await waitFor("the card gone", () => e.callsOf("plugin:window|hide").some((c) => c.from === "widget") || undefined);
    expect(saved(e)).toMatchObject({ usage: "keyboard", voice: { enabled: true }, hotkeys: { voice: "Alt+J", palette: "CommandOrControl+Shift+Space" } });
  }, T);

  test("Continue on the languages turns voice on and starts the download; Start is open while it runs, and the microphone stays closed to the end", async () => {
    const e = await start();
    await e.open("main", "index.html");
    const widget = await e.open("widget", "widget.html");
    const have = new Set<string>();
    const asked: string[] = [];
    await e.context.route((u) => u.pathname.startsWith("/settings/voice-models"), async (route) => {
      if (route.request().method() === "OPTIONS") return route.fallback();
      if (route.request().method() === "POST") asked.push((route.request().postDataJSON() as { model: string }).model);
      const res = await route.fetch({ url: `http://127.0.0.1:${e.port}/settings/voice-models`, method: "GET" });
      const view = (await res.json()) as { states: Record<string, { state: string }> };
      const states = Object.fromEntries(Object.entries(view.states).map(([id, s]) => [id, s.state === "builtin" ? s : have.has(id) ? { state: "installed", bytes: 1 } : { state: asked.includes(id) ? "queued" : "missing", bytes: 0 }]));
      return route.fulfill({ response: res, json: { ...view, canDownload: true, states } });
    });
    await widget.locator(".ob-next").click();
    await widget.getByText("I set up the voice myself").waitFor();
    expect(await widget.locator(".ob-next").isDisabled()).toBe(false);
    expect([asked, saved(e).voice?.enabled ?? false]).toEqual([[], false]);
    await widget.locator(".ob-next").click();
    await waitFor("every needed part asked for", () => (new Set(asked).size === 4 ? true : undefined));
    expect([...new Set(asked)].sort()).toEqual(["pokka", "silero-vad", "smart-turn-v3", "whisper-large-v3-turbo"]);
    await waitFor("voice saved as on before Start", () => saved(e).voice?.enabled || undefined);
    await goTo(widget, "Your memory stays yours");
    await widget.getByText("You can start now", { exact: true }).waitFor();
    await widget.getByText("Typing works already. My voice is on its way.", { exact: true }).waitFor();
    expect(await widget.locator(".ob-next").isEnabled()).toBe(true);
    await e.shot(widget, "onboarding-last-downloading");
    for (const id of asked) have.add(id);
    await widget.getByText("Press ⌘⌃O and speak", { exact: true }).waitFor();
    await e.shot(widget, "onboarding-last-ready");
    await widget.locator(".ob-next").click();
    await waitFor("main opening the command window", () => e.callsOf("open_window").some((c) => c.from === "main" && c.args["label"] === "main") || undefined);
    expect(micOpened(e)).toBe(false);
  }, T);

  test("Skip before the languages are confirmed leaves voice off and still opens the command window", async () => {
    const e = await start();
    await e.open("main", "index.html");
    const widget = await e.open("widget", "widget.html");
    await widget.locator(".ob-next").click();
    await widget.getByText("Which languages do we speak?").waitFor();
    await widget.locator(".ob-skip").click();
    await waitFor("main opening the command window", () => e.callsOf("open_window").some((c) => c.from === "main" && c.args["label"] === "main") || undefined);
    expect(e.calls.some((c) => c.cmd === "plugin:event|emit_to" && c.args.event === "usage-chosen")).toBe(false);
    expect([saved(e).voice?.enabled ?? false, micOpened(e)]).toEqual([false, false]);
  }, T);

  test("Skip keeps the language just added and downloads nothing while voice is off", async () => {
    const e = await start();
    const main = await e.open("main", "index.html");
    const widget = await e.open("widget", "widget.html");
    const asked: string[] = [];
    await e.context.route((u) => u.pathname.startsWith("/settings/voice-models"), async (route) => {
      if (route.request().method() === "OPTIONS") return route.fallback();
      if (route.request().method() === "POST") asked.push((route.request().postDataJSON() as { model: string }).model);
      return route.fulfill({ response: await route.fetch({ url: `http://127.0.0.1:${e.port}/settings/voice-models`, method: "GET" }) });
    });
    await widget.locator(".ob-next").click();
    await widget.locator(".ob-add").click();
    await widget.locator('.ob-addlang[data-language="de"]').click();
    await widget.locator('[data-language="de"] .ob-remove').waitFor();
    const applied = e.callsOf("apply_hotkeys").length;
    await widget.locator(".ob-skip").click();
    await waitFor("the choice saved by main", () => e.callsOf("apply_hotkeys").length > applied || undefined);
    await settled(main);
    expect(Object.keys(saved(e).voice?.tts?.languages ?? {})).toContain("de");
    expect([asked, saved(e).voice?.enabled ?? false]).toEqual([[], false]);
  }, T);

  test("Continue, Back and Skip keep voice on: nothing in the first run turns it off", async () => {
    const e = await start();
    await e.open("main", "index.html");
    const widget = await e.open("widget", "widget.html");
    await goTo(widget, "Who should do my thinking?");
    await waitFor("voice saved as on", () => saved(e).voice?.enabled || undefined);
    await widget.locator(".ob-back").click();
    await widget.locator(".ob-back").click();
    await widget.locator(".ob-skip").click();
    await waitFor("main opening the command window", () => e.callsOf("open_window").some((c) => c.from === "main" && c.args["label"] === "main") || undefined);
    expect(saved(e).voice?.enabled).toBe(true);
  }, T);
});

describe("what Engine remembers: two switches, off until the person turns them on", () => {
  const memoryOf = (e: Engine): { facts: string | null; summaries: string | null } | undefined =>
    (settingsJson(e) as { memory?: { facts: string | null; summaries: string | null } }).memory;
  const onboarded = `localStorage.setItem("engine.ui.onboarded", "1")`;

  test("the onboarding step saves what was picked there; Settings shows it and changes one switch only", async () => {
    const e = await start();
    await e.open("main", "index.html");
    const widget = await e.open("widget", "widget.html");
    for (let i = 0; i < 6; i += 1) await widget.locator(".ob-next").click();
    await widget.getByText("What should Engine remember?").waitFor();
    expect(await widget.locator(".ds-switch:checked").count()).toBe(0);
    await e.shot(widget, "onboarding-memory");
    await widget.locator('input[name="memory-facts"]').check();
    await widget.locator(".ob-next").click();
    await widget.locator(".ob-next").click();
    expect(await waitFor("the answers saved by main", () => (memoryOf(e)?.facts ? memoryOf(e) : undefined))).toMatchObject({ facts: "on", summaries: "off" });

    const settings = await e.open("settings", "settings.html");
    await tab(settings, "Memory");
    expect(await settings.locator('input[name="memory-facts"]').isChecked()).toBe(true);
    await settings.locator('input[name="memory-summaries"]').check();
    await e.shot(settings, "settings-memory");
    expect(await waitFor("the second switch saved", () => (memoryOf(e)?.summaries === "on" ? memoryOf(e) : undefined))).toMatchObject({ facts: "on", summaries: "on" });
  }, T);

  test("a person who already uses Engine is asked once, and the answer opens nothing else", async () => {
    const e = await start({ memoryQuestion: true, initScripts: [onboarded] });
    await e.open("main", "index.html");
    const widget = await e.open("widget", "widget.html");
    await widget.getByText("What should Engine remember?").waitFor();
    await e.shot(widget, "memory-asked-once");
    await widget.locator('input[name="memory-summaries"]').check();
    await widget.locator(".ob-next").click();
    expect(await waitFor("the answer saved by main", () => (memoryOf(e)?.summaries ? memoryOf(e) : undefined))).toMatchObject({ facts: "off", summaries: "on" });
    expect(e.calls.some((c) => c.cmd === "plugin:event|emit_to" && c.args.event === "onboarding-done")).toBe(false);
  }, T);

  test("Skip saves no answer, and the question is marked as asked", async () => {
    const e = await start({ memoryQuestion: true, initScripts: [onboarded] });
    await e.open("main", "index.html");
    const widget = await e.open("widget", "widget.html");
    await widget.locator(".ob-skip").click();
    await waitFor("the card gone", () => e.callsOf("plugin:window|hide").some((c) => c.from === "widget") || undefined);
    expect(e.calls.some((c) => c.cmd === "plugin:event|emit_to" && c.args.event === "usage-chosen")).toBe(false);
    expect(await widget.evaluate(() => (globalThis as unknown as { localStorage: Storage }).localStorage.getItem("engine.ui.memory-asked"))).toBe("1");
    await widget.reload();
    await settled(widget);
    expect(await widget.locator(".onboarding-card").count()).toBe(0);
  }, T);
});

describe("background failures", () => {
  const REFUSE_ONE_LISTEN = `(() => {
    const shell = window.__TAURI_INTERNALS__;
    const invoke = shell.invoke;
    shell.invoke = (cmd, args) => cmd === "plugin:event|listen" && args.event === "presence-level"
      ? Promise.reject(new Error("a private sentence"))
      : invoke(cmd, args);
  })();`;

  test("the command window and the widget report one by a fixed word, without its text", async () => {
    const e = await start({ initScripts: [REFUSE_ONE_LISTEN] });
    for (const [label, page] of [["main", "index.html"], ["widget", "widget.html"]] as const) {
      await e.open(label, page);
      const report = await waitFor(`the report from ${label}`, () => e.callsOf("note_event").find((c) => c.from === label));
      expect(report.args).toEqual({ name: "background-failed" });
    }
  }, T);

  test("Settings, Memory and the corner orb report one by the same word and nothing else", async () => {
    const breakOneTask = `(() => {
      const shell = window.__TAURI_INTERNALS__;
      const invoke = shell.invoke;
      shell.invoke = (cmd, args) => cmd === "plugin:event|listen" && ["settings://focus", "presence-level"].includes(args.event)
        ? Promise.reject(new Error("a private sentence"))
        : invoke(cmd, args);
      const byId = document.getElementById.bind(document);
      document.getElementById = (id) => id === "mem-title" ? null : byId(id);
    })();`;
    const e = await start({ initScripts: [breakOneTask] });
    for (const [label, page] of [["settings", "settings.html"], ["memory", "memory.html"], ["orb", "orb.html"]] as const) {
      await e.open(label, page);
      const reports = () => e.callsOf("note_event").filter((c) => c.from === label).map((c) => c.args);
      await waitFor(`the report from ${label}`, () => reports().length > 0 || undefined);
      expect(reports()).toEqual([{ name: "background-failed" }]);
    }
  }, T);
});

describe("settings: model", () => {
  test("a service whose key the engine already has stands in the list, is not asked for a key and not offered again", async () => {
    const e = await start({ savedAnthropicKey: true });
    const s = await e.open("settings", "settings.html");
    await s.getByText("Engine connected").waitFor();
    await tab(s, "Models");
    const row = s.locator('[data-item="anthropic"]:visible');
    await row.click();
    await s.locator('[data-key="ANTHROPIC_API_KEY"]').getByText("In the macOS Keychain").waitFor();
    await e.shot(s, "settings-saved-key");
    expect(await s.locator('[name="setup-key"], code').count()).toBe(0);
    await s.locator("#settings-back").click();
    await s.locator("[data-action=connect]").click();
    await s.locator("[data-item]:visible").first().waitFor();
    expect(await row.count()).toBe(0);
  }, T);
});

describe("settings: reset", () => {
  test("Reset Engine asks first, then wipes through the shell and restarts", async () => {
    const e = await start();
    e.handlers.set("reset_engine", () => ({ ok: true, failed: [] }));
    const s = await e.open("settings", "settings.html");
    await s.evaluate(() => { (globalThis as unknown as { localStorage: { setItem(k: string, v: string): void } }).localStorage.setItem("e2e-marker", "1"); });
    await tab(s, "General");
    await s.getByRole("button", { name: "Reset Engine…" }).click();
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

function fakeModelServer(reply: string): { url: string; requests: () => number; bodies: () => Record<string, unknown>[]; stop(): Promise<void> } {
  const fake = fakeOpenAIFetch([{ text: reply }]);
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (req) => fake.fetch(req.url, { method: req.method, headers: req.headers, body: await req.text() }),
  });
  return { url: `http://127.0.0.1:${server.port}/v1`, requests: () => fake.requests.length, bodies: () => fake.requests.map((r) => r.body), stop: () => server.stop(true) };
}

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
      const input = main.getByPlaceholder("Ask Engine anything…");
      await input.fill("Привіт");
      await input.press("Enter");
      await waitFor("the model's answer on screen", async () =>
        (await main.locator("body").innerText()).includes("Я тут і чую тебе") ||
        (await widget.locator("body").innerText()).includes("Я тут і чую тебе") || undefined);
      expect(model.requests()).toBeGreaterThan(0);
      expect(await widget.getByRole("button", { name: "Azure" }).count()).toBe(0);
      expect(await main.locator("body").innerText()).not.toContain("Which color do you want?");
      await waitFor("the turn to end", async () => (await main.locator("body").innerText()).includes("Thinking…") ? undefined : true);
      await e.shot(widget, "live-1210-default-agent-answers");
    } finally {
      await model.stop();
    }
  }, T);
});

describe("an answer that cannot come says why and leads to Settings", () => {
  const opened = (e: Engine): Record<string, unknown>[] => e.callsOf("open_window").map((c) => c.args);
  const KEY = "Your AI key or sign-in is missing or was refused. Check it in Settings.";

  test("in the palette", async () => {
    const e = await start({ llmProvider: null });
    const main = await e.open("main", "index.html");
    await main.evaluate(() => { (globalThis as unknown as { dispatchEvent(e: Event): void }).dispatchEvent(new Event("focus")); });
    await main.locator("#query-input").fill("hello");
    await main.locator("#query-input").press("Enter");
    const error = main.locator(".pl-error");
    await error.getByText(KEY).waitFor();
    await e.shot(main, "palette-no-key");
    await error.getByRole("button", { name: "Open Settings" }).click();
    await waitFor("Settings to be asked for", () => opened(e).length > 0 || undefined);
    expect(opened(e)).toEqual([{ label: "settings", section: "quick-setup" }]);
  }, T);

  test("on the card, when the palette is away", async () => {
    const e = await start({ llmProvider: null });
    await e.context.addInitScript(() => { (globalThis as unknown as { localStorage: Storage }).localStorage.setItem("engine.ui.onboarded", "1"); });
    e.handlers.set("plugin:window|get_all_windows", () => ["main", "widget", "settings", "memory"]);
    const widget = await e.open("widget", "widget.html");
    const main = await e.open("main", "index.html");
    await main.locator("#query-input").fill("hello");
    await main.locator("#query-input").press("Enter");
    await widget.locator(".status-card").getByText(KEY).waitFor();
    await e.shot(widget, "widget-no-key");
    await widget.locator(".status-card").getByRole("button", { name: "Open Settings" }).click();
    await waitFor("Settings to be asked for", () => opened(e).length > 0 || undefined);
    expect(opened(e)).toEqual([{ label: "settings", section: "quick-setup" }]);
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

describe("a card hidden while its window is still opening stays hidden (main.ts)", () => {
  for (const [step, cmd] of [
    ["finding the window", "plugin:window|get_all_windows"],
    ["placing it", "plugin:window|set_position"],
    ["raising it", "plugin:window|set_always_on_top"],
  ] as const) {
    test(`hidden while ${step}`, async () => {
      const model = fakeModelServer("Я тут і чую тебе.");
      const windows = ["main", "widget", "settings", "memory"];
      let release = (): void => {};
      const held = new Promise<void>((r) => { release = r; });
      let holding = false;
      try {
        const e = await start(asPackaged(model));
        e.handlers.set("plugin:window|get_all_windows", () => windows);
        await e.context.addInitScript(() => { (globalThis as unknown as { localStorage: Storage }).localStorage.setItem("engine.ui.onboarded", "1"); });
        const widget = await e.open("widget", "widget.html");
        const main = await e.open("main", "index.html");
        e.handlers.set(cmd, async (c) => {
          const first = !holding && c.from === "main" && (cmd === "plugin:window|get_all_windows" || c.args.label === "widget");
          if (first) {
            holding = true;
            await held;
          }
          return cmd === "plugin:window|get_all_windows" ? windows : null;
        });
        const ofCard = (what: string): number => e.callsOf(`plugin:window|${what}`).filter((c) => c.from === "main" && c.args.label === "widget").length;

        const input = main.getByPlaceholder("Ask Engine anything…");
        await input.fill("Привіт");
        await input.press("Enter");
        await waitFor("the first opening of the card window to be held", () => holding || undefined);
        await widget.locator(".conversation-card", { hasText: "Я тут і чую тебе" }).waitFor();
        await settled(main);
        const shows = ofCard("show");
        await widget.getByRole("button", { name: "Close" }).click();
        await waitFor("the card hidden", () => ofCard("hide") > 0 || undefined);
        release();
        await settled(main);
        expect(ofCard("show")).toBe(shows);
      } finally {
        release();
        await model.stop();
      }
    }, T);
  }
});

describe("live test 2026-12-24: the palette's rows answer the mouse", () => {
  test("a press opens the row though the mouse moves a little while the button is down", async () => {
    const e = await start();
    const main = await e.open("main", "index.html");
    const row = main.locator("#pl-opt-memory");
    const box = (await row.boundingBox())!;
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await main.mouse.move(at.x, at.y);
    await main.locator("#query-input").press("ArrowUp");
    expect(await row.getAttribute("aria-selected")).toBe("false");
    await main.mouse.down();
    await main.mouse.move(at.x + 1, at.y);
    await main.mouse.up();
    await main.locator('.palette[data-view="memory"]').waitFor();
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
    expect((settingsJson(e).presence as unknown) ?? null).toEqual(before);
    expect(await main.locator("body").innerText()).not.toContain("⌘.");
  }, T);

  test("onboarding's look step points to Settings, not to a hotkey", async () => {
    const e = await start();
    const widget = await e.open("widget", "widget.html");
    await widget.getByText("Continue", { exact: true }).click();
    await widget.getByText("Continue", { exact: true }).click();
    await widget.getByText("Continue", { exact: true }).click();
    await widget.getByText("How should I look?").waitFor();
    expect(await widget.locator("body").innerText()).toContain("You can change this later in Settings.");
    expect(await widget.locator("body").innerText()).not.toContain("⌘");
    await e.shot(widget, "live-1210-onboarding-look");
  }, T);
});

describe("live test 2026-12-10: windows open on the monitor in use, and cards can be dragged", () => {
  const MAIN = { name: "main", scaleFactor: 2, position: { x: 0, y: 0 }, size: { width: 3456, height: 2234 }, workArea: { position: { x: 0, y: 74 }, size: { width: 3456, height: 2160 } } };
  const SECOND = { name: "second", scaleFactor: 1, position: { x: 1728, y: 0 }, size: { width: 2560, height: 1440 }, workArea: { position: { x: 1728, y: 25 }, size: { width: 2560, height: 1415 } } };

  function twoMonitors(e: Engine): void {
    e.handlers.set("plugin:window|cursor_position", () => ({ x: 5000, y: 1200 }));
    e.handlers.set("plugin:window|primary_monitor", () => MAIN);
    e.handlers.set("plugin:window|available_monitors", () => [MAIN, SECOND]);
    e.handlers.set("plugin:window|current_monitor", () => MAIN);
    e.handlers.set("plugin:window|outer_position", () => ({ x: 4000, y: 200 }));
    e.handlers.set("plugin:window|scale_factor", () => 2);
    e.handlers.set("plugin:window|get_all_windows", () => ["main", "widget", "settings", "memory"]);
  }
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
    expect(xs[0]!).toBeGreaterThanOrEqual(1728);
    expect(xs[0]!).toBeLessThan(4288);
  }, T);

  test("an answer card goes to the monitor in use, and dragging it moves the window", async () => {
    const e = await start();
    twoMonitors(e);
    await e.context.addInitScript(() => { (globalThis as unknown as { localStorage: Storage }).localStorage.setItem("engine.ui.onboarded", "1"); });
    const widget = await e.open("widget", "widget.html");
    const main = await e.open("main", "index.html");
    await main.keyboard.press("Escape");
    const input = main.getByPlaceholder("Ask Engine anything…");
    await input.fill("hello engine");
    await input.press("Enter");
    const card = widget.getByRole("button", { name: "Azure" });
    await card.waitFor();
    const xs = await waitFor("card placed", () => { const p = positions(e, "main", "widget"); return p.length > 0 ? p : undefined; });
    expect(xs[0]!).toBeGreaterThan(3648);
    expect(xs[0]!).toBeLessThan(4288);

    const before = positions(e, "widget", "widget").length;
    const box = await widget.locator("#widget-host").boundingBox();
    if (box === null) throw new Error("no widget host");
    await widget.mouse.move(box.x + 8, box.y + 8);
    await widget.mouse.down();
    await widget.mouse.move(box.x + 60, box.y + 48, { steps: 4 });
    await widget.mouse.up();
    await waitFor("the card window moved by the drag", () => positions(e, "widget", "widget").length > before || undefined);
    expect(positions(e, "main", "widget")).toHaveLength(1);
  }, T);

  test("the voice surface (the companion) opens on the monitor in use; a drag is remembered and shown in Settings", async () => {
    const e = await start({
      initScripts: [micShim(), UNPAINTED_ORB],
      env: { AGENTIC_VOICE: "1", AGENTIC_VOICE_PREWARM: "0", AGENTIC_VOICE_WORKER_CMD: JSON.stringify(["python3", FAKE_VOICE_WORKER, "--fake"]) },
    });
    twoMonitors(e);
    await e.context.addInitScript(() => { (globalThis as unknown as { localStorage: Storage }).localStorage.setItem("engine.ui.onboarded", "1"); });
    const main = await e.open("main", "index.html");
    await main.getByPlaceholder("Ask Engine anything…").waitFor();
    await waitFor("the mute state read", () => e.callsOf("voice_muted").length > 0 || undefined);
    const pill = main.locator("#companion");
    await settled(main);
    await main.evaluate(() => (globalThis as unknown as { __e2eDeliver(e: string, p: unknown): void }).__e2eDeliver("voice-hotkey", null));
    await pill.waitFor();
    const shown = await waitFor("the pill placed", () => { const p = positions(e, "main", "main"); return p.length > 0 ? p : undefined; });
    const x0 = shown.at(-1)!;
    await waitFor("voice listening", async () => /^(listening|hearing|thinking|speaking)$/.test((await pill.getAttribute("data-state")) ?? "") || undefined);
    expect(x0).toBeGreaterThan(4288 - 420);
    expect(x0).toBeLessThan(4288);

    e.handlers.set("plugin:window|current_monitor", () => SECOND);
    const before = positions(e, "main", "main").length;
    const box = await pill.boundingBox();
    if (box === null) throw new Error("no pill");
    await main.mouse.move(box.x + 60, box.y + box.height - 10);
    await main.mouse.down();
    await main.mouse.move(box.x - 240, box.y + box.height + 190, { steps: 6 });
    await main.mouse.up();
    const moved = await waitFor("the pill window moved by the drag", () => { const p = positions(e, "main", "main"); return p.length > before ? p : undefined; });
    expect(moved.at(-1)!).toBeLessThan(x0);

    const saved = await waitFor("the dragged place saved", () => {
      const a = settingsJson(e).appearance as { pill?: { position?: string; custom?: { x: number; y: number } | null } } | undefined;
      return a?.pill?.position === "custom" && a.pill.custom ? a.pill : undefined;
    });
    expect(saved.custom!.x).toBeGreaterThan(0);
    expect(saved.custom!.x).toBeLessThan(1);
    expect(saved.custom!.y).toBeGreaterThan(0);

    const settings = await e.open("settings", "settings.html");
    await tab(settings, "Look");
    await settings.getByText("You dragged the voice pill here.").waitFor();
    expect(await settings.locator('[data-place][aria-pressed="true"]').count()).toBe(0);

    const n = positions(e, "main", "main").length;
    await settings.getByRole("button", { name: "Bottom left" }).click();
    const back = await waitFor("the pill moved to the picked corner", () => { const p = positions(e, "main", "main"); return p.length > n ? p : undefined; });
    expect(back.at(-1)!).toBeGreaterThanOrEqual(1728);
    expect(back.at(-1)!).toBeLessThan(1728 + 60);
    await waitFor("the picked corner saved", () => (settingsJson(e).appearance as { pill?: { position?: string } } | undefined)?.pill?.position === "bottom-left" || undefined);
  }, T);

  test("with no orb on screen, the palette's orb floats above it in a window of its own, and leaves with the palette", async () => {
    const e = await start();
    twoMonitors(e);
    e.handlers.set("plugin:window|outer_size", () => ({ width: 1500, height: 948 }));
    e.handlers.set("plugin:window|get_all_windows", () => ["main", "widget", "orb", "settings", "memory"]);
    await e.context.addInitScript(() => { (globalThis as unknown as { localStorage: Storage }).localStorage.setItem("engine.ui.onboarded", "1"); });
    const main = await e.open("main", "index.html");
    await main.getByPlaceholder("Ask Engine anything…").waitFor();
    expect(await main.locator(".pl-search .presence").count()).toBe(0);
    const shows = (): number => e.callsOf("plugin:window|show").filter((c) => c.from === "main" && c.args.label === "orb").length;
    const hides = (): number => e.callsOf("plugin:window|hide").filter((c) => c.from === "main" && c.args.label === "orb").length;
    expect(shows()).toBe(0);

    await main.evaluate(() => { (globalThis as unknown as { dispatchEvent(e: Event): void }).dispatchEvent(new Event("focus")); });
    await waitFor("the orb window shown", () => shows() > 0 || undefined);
    const at = e.callsOf("plugin:window|set_position").filter((c) => c.from === "main" && c.args.label === "orb").map((c) => findXY(c.args.value)).at(-1)!;
    expect(at).toEqual({ x: 2000 + 375 - 112, y: 100 - 58 - 112 });
    const told = e.calls.findIndex((c) => c.args["event"] === "orb-state");
    const shown = e.calls.findIndex((c) => c.cmd === "plugin:window|show" && c.args["label"] === "orb");
    expect(told).toBeGreaterThanOrEqual(0);
    expect(told).toBeLessThan(shown);

    const look = (mode: string): Promise<void> => main.evaluate((m) => (globalThis as unknown as { __e2eDeliver(e: string, p: unknown): void }).__e2eDeliver("presence-pref", { mode: m, character: "ember" }), mode);
    await look("voice-only");
    await waitFor("no orb with voice only", () => hides() > 0 || undefined);
    const [shownBefore, hiddenBefore] = [shows(), hides()];
    await look("orb");
    await waitFor("the orb back with its look", () => shows() > shownBefore || undefined);

    await main.evaluate(() => (globalThis as unknown as { __e2eDeliver(e: string, p: unknown): void }).__e2eDeliver("panel-hidden", null));
    await waitFor("the orb window hidden", () => hides() > hiddenBefore || undefined);
  }, T);

  test("the companion: a click closes and reopens the mic; it tucks behind the screen edge with the mic closed; a click brings it back listening", async () => {
    const e = await start({
      initScripts: [micShim(), UNPAINTED_ORB],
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

    await settled(main);
    await hotkey();
    await companion.waitFor();
    await waitFor("voice listening", listening);
    expect(await micOpened()).toBe(1);
    expect(await companion.getAttribute("data-tucked")).toBeNull();
    expect(e.callsOf("set_window_bare").at(-1)?.args).toMatchObject({ bare: true });
    const out = positions(e, "main", "main").at(-1)!;
    e.handlers.set("plugin:window|current_monitor", () => SECOND);

    await main.locator("#companion .cp-orb").click();
    await waitFor("the mic closed", async () => (await companion.getAttribute("data-state")) === "muted" || undefined);
    expect(await companion.getAttribute("data-tucked")).toBeNull();
    await main.locator("#companion .cp-orb").click();
    await waitFor("listening after the second click", listening);
    expect(await micOpened()).toBe(2);
    await main.locator("#companion .cp-orb").click();
    await waitFor("the mic closed again", async () => (await companion.getAttribute("data-state")) === "muted" || undefined);

    const before = positions(e, "main", "main").length;
    await hotkey();
    await waitFor("the companion tucked", async () => (await companion.getAttribute("data-tucked")) === "right" || undefined);
    await waitFor("the window at the edge", () => positions(e, "main", "main").at(-1) === 4288 - 120 || undefined);
    const path = positions(e, "main", "main").slice(before);
    expect(path.length).toBeGreaterThan(2);
    expect(path.every((x) => x >= out && x <= 4288 - 120)).toBe(true);
    await waitFor("voice ended", async () => (await companion.getAttribute("data-state")) === "idle" || undefined);
    expect(await companion.isVisible()).toBe(true);
    expect(await micOpened()).toBe(2);

    await main.locator("#companion .cp-orb").click();
    await waitFor("the companion out again", async () => (await companion.getAttribute("data-tucked")) === null || undefined);
    await waitFor("back at its place", () => positions(e, "main", "main").at(-1) === out || undefined);
    await waitFor("voice listening again", listening);
    expect(await micOpened()).toBe(3);
  }, T);

  test("the companion: a press on the crossed-out microphone opens the mic again; left alone, it goes and the mic stays closed", async () => {
    const e = await start({
      initScripts: [micShim(), UNPAINTED_ORB],
      env: { AGENTIC_VOICE: "1", AGENTIC_VOICE_PREWARM: "0", AGENTIC_VOICE_WORKER_CMD: JSON.stringify(["python3", FAKE_VOICE_WORKER, "--fake"]) },
    });
    twoMonitors(e);
    await e.context.addInitScript(() => { (globalThis as unknown as { localStorage: Storage }).localStorage.setItem("engine.ui.onboarded", "1"); });
    const main = await e.open("main", "index.html");
    await main.getByPlaceholder("Ask Engine anything…").waitFor();
    await waitFor("the mute state read", () => e.callsOf("voice_muted").length > 0 || undefined);
    const companion = main.locator("#companion");
    const micOff = companion.getByRole("button", { name: "Unmute microphone" });
    const listening = async (): Promise<true | undefined> => /^(listening|hearing)$/.test((await companion.getAttribute("data-state")) ?? "") || undefined;
    await settled(main);
    await main.evaluate(() => (globalThis as unknown as { __e2eDeliver(e: string, p: unknown): void }).__e2eDeliver("voice-hotkey", null));
    await companion.waitFor();
    await waitFor("voice listening", listening);

    await main.locator("#companion .cp-orb").click();
    await micOff.click();
    await waitFor("listening after the press on the microphone", listening);

    await main.locator("#companion .cp-orb").click();
    await micOff.waitFor();
    await micOff.waitFor({ state: "hidden" });
    expect(await companion.getAttribute("data-state")).toBe("muted");
  }, T);
});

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
    expect(e.callsOf("open_window").some((c) => c.from === "main" && c.args["label"] === "main")).toBe(true);
    await main.locator(".rt-panel").waitFor();
  }, T);

  test("a trigger's card reaches the widget from the real daemon; Never speak for this is saved", async () => {
    const e = await start({ settings: { proactivity: { speakFirst: "once" } } });
    const res = await fetch(`http://127.0.0.1:${e.port}/proactive/offer`, {
      method: "POST",
      headers: { authorization: `Bearer ${e.token}`, "content-type": "application/json" },
      body: JSON.stringify({ trigger: { kind: "ritual", id: "c-1", label: "Call the bank" }, text: "You asked me to remind you to call the bank. It closes at six." }),
    });
    expect(res.status).toBe(202);
    await e.context.addInitScript(() => { (globalThis as unknown as { localStorage: Storage }).localStorage.setItem("engine.ui.onboarded", "1"); });
    oneMonitor(e);
    const widget = await e.open("widget", "widget.html");
    await e.open("main", "index.html");
    const card = widget.locator(".proactive-card");
    await card.waitFor();
    const order = e.calls.map((c) => (c.cmd === "plugin:window|show" && c.args["label"] === "widget" ? "show" : c.args["event"] === "show-proactive" ? "card" : "")).filter((x) => x !== "");
    expect(order.slice(0, 2)).toEqual(["show", "card"]);
    expect(await card.locator(".proactive-text").innerText()).toBe("You asked me to remind you to call the bank.");
    expect(await card.locator(".proactive-kind").innerText()).toBe("Ritual · Call the bank");
    await card.getByRole("button", { name: "Say it" }).waitFor();
    await card.getByRole("button", { name: "Why?" }).click();
    expect(await card.locator(".proactive-why").innerText()).toContain("ask each time");
    await e.shot(widget, "speak-first-card");
    await card.getByRole("button", { name: "Never speak for this" }).click();
    await waitFor("the card to close", async () => ((await widget.locator(".proactive-card").count()) === 0 ? true : undefined));
    await waitFor("Never speak for this saved", () => {
      const p = settingsJson(e)["proactivity"] as { silenced?: unknown[] } | undefined;
      return p?.silenced?.length === 1 ? true : undefined;
    });
    expect((settingsJson(e)["proactivity"] as { silenced: unknown[] }).silenced).toEqual([{ key: "ritual:c-1", label: "Call the bank", why: "never" }]);
  }, T);

  test("a card waits while the palette is open and shows after the palette is closed", async () => {
    const POLL_MS = 10_000;
    const e = await start({ settings: { proactivity: { speakFirst: "once" } } });
    oneMonitor(e);
    await e.context.addInitScript(() => { (globalThis as unknown as { localStorage: Storage }).localStorage.setItem("engine.ui.onboarded", "1"); });
    await e.context.clock.install();
    const widget = await e.open("widget", "widget.html");
    const main = await e.open("main", "index.html");
    await main.getByPlaceholder("Ask Engine anything…").waitFor();
    await main.evaluate(() => { (globalThis as unknown as { dispatchEvent(e: Event): void }).dispatchEvent(new Event("focus")); });
    const offered = await fetch(`http://127.0.0.1:${e.port}/proactive/offer`, {
      method: "POST",
      headers: { authorization: `Bearer ${e.token}`, "content-type": "application/json" },
      body: JSON.stringify({ trigger: { kind: "reminder", id: "c-3", label: "Call the bank" }, text: "You asked me to remind you to call the bank." }),
    });
    expect(offered.status).toBe(202);
    const poll = async (): Promise<string> => {
      const reply = main.waitForResponse((r) => new URL(r.url()).pathname === "/proactive");
      await main.clock.runFor(POLL_MS);
      return (await reply).text();
    };
    const cards = (): number => e.calls.filter((c) => c.args["event"] === "show-proactive").length;

    let seen = "";
    await waitFor("main to hear about the card", async () => { seen += await poll(); return seen.includes("call the bank") || undefined; });
    await poll();
    expect(cards()).toBe(0);
    expect(e.callsOf("plugin:window|show").filter((c) => c.args["label"] === "widget")).toEqual([]);

    await main.evaluate(() => (globalThis as unknown as { __e2eDeliver(e: string, p: unknown): void }).__e2eDeliver("panel-hidden", null));
    await poll();
    await widget.locator(".proactive-card", { hasText: "call the bank" }).waitFor();
    expect(cards()).toBe(1);
  }, T);

  test("a card says how many more wait behind it, and the last one says nothing", async () => {
    const e = await start({ settings: { proactivity: { speakFirst: "once" } } });
    oneMonitor(e);
    await e.context.addInitScript(() => { (globalThis as unknown as { localStorage: Storage }).localStorage.setItem("engine.ui.onboarded", "1"); });
    for (const [id, text] of [["c-4", "Call the bank."], ["c-5", "Water the plants."]]) {
      const offered = await fetch(`http://127.0.0.1:${e.port}/proactive/offer`, {
        method: "POST",
        headers: { authorization: `Bearer ${e.token}`, "content-type": "application/json" },
        body: JSON.stringify({ trigger: { kind: "reminder", id, label: `Call the bank about ${"mortgage".repeat(9)}` }, text }),
      });
      expect(offered.status).toBe(202);
    }
    const widget = await e.open("widget", "widget.html");
    await e.open("main", "index.html");
    const card = widget.locator(".proactive-card");
    await card.filter({ hasText: "Call the bank." }).getByText("1 more", { exact: true }).waitFor();
    await widget.setViewportSize({ width: 384, height: 260 });
    const [sign, close] = await Promise.all([card.getByText("1 more", { exact: true }).boundingBox(), card.getByRole("button", { name: "Close" }).boundingBox()]);
    expect(sign!.x + sign!.width).toBeLessThanOrEqual(close!.x);
    expect(close!.x + close!.width).toBeLessThanOrEqual(384);
    await e.shot(widget, "card-with-one-more");
    await card.getByRole("button", { name: "Close" }).click();
    await card.filter({ hasText: "Water the plants." }).waitFor();
    await waitFor("no sign on the last card", async () => ((await card.getByText(/ more$/).count()) === 0 ? true : undefined));
  }, T);
});

describe("one conversation: the palette, the answer card and Memory read the daemon's feed", () => {
  test("turns show once everywhere, survive a reload of the palette, and Memory opens on Right now, History, Facts and Rules", async () => {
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
      await waitFor("the card to show both turns", async () =>
        (await widget.locator(".conversation .turn").allInnerTexts()).includes("first question") || undefined);
      expect(await widget.locator(".conversation .turn").allInnerTexts()).toEqual([
        "first question", "Noted, I will keep that in mind.", "second question", "Noted, I will keep that in mind.",
      ]);
      await e.shot(widget, "one-conversation-card");

      await main.reload();
      const chatTurns = main.locator(".pl-chat .turn");
      await main.getByPlaceholder(/Ask/).press("Enter");
      await waitFor("the chat to fill from the daemon", async () => ((await chatTurns.count()) === 4 ? true : undefined));
      expect(await chatTurns.allInnerTexts()).toEqual([
        "first question", "Noted, I will keep that in mind.", "second question", "Noted, I will keep that in mind.",
      ]);
      expect(await main.locator(".pl-chat .feed-time").count()).toBe(4);
      await e.shot(main, "one-conversation-palette-after-reload");

      const memory = await e.open("memory", "memory.html");
      const sections = memory.locator("#mem-home .mem-section-title");
      await sections.first().waitFor();
      expect(await sections.allInnerTexts()).toEqual(["Right now", "History", "Facts", "Rules"]);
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
