/**
 * Flows driven through the overlay's own pages in Chromium (harness.ts): the palette (index.html),
 * the answer card and onboarding (widget.html), Settings (settings.html). Clicks, keys and the
 * shell's events are what a user's hands and the Mac shell produce; the shell's commands are
 * answered by the Tauri stand-in and recorded (shell-calls.json). See the skill's "Stand-in gaps".
 */
import { join } from "node:path";
import { openDb } from "@agentic/kernel";
import type { Page } from "playwright-core";
import { type Engine } from "../harness.js";
import { micShim, pcmToBase64 } from "../mic-shim.js";
import { hasToolResult, lastUserText, type SeenRequest } from "../safety-net/scripted-model.js";
import type { FlowCtx } from "./flow.js";
import { bunTest } from "./flows-daemon.js";
import { engineApi, mainFrames, settingsOf, withOverlay, type OverlayHandle } from "./instances.js";
import { until } from "./proc.js";
import type { Run } from "./run.js";

// Every daemon here runs the fake voice worker without prewarm: withOverlay (instances.ts) sets it.
const echo = (req: SeenRequest): { text: string } => ({ text: `Engine heard: ${lastUserText(req)}` });

/** An event from the Mac shell (lib.rs emits these), delivered to one page. */
async function shellEvent(page: Page, event: string, payload: unknown = null): Promise<void> {
  await page.evaluate(([e, p]) => (globalThis as unknown as { __e2eDeliver(e: string, p: unknown): void }).__e2eDeliver(e, p), [event, payload] as const);
}

/** One monitor, as a MacBook alone: windows that place themselves get answers. */
function oneMonitor(e: Engine): void {
  const ONE = { name: "one", scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 1440, height: 900 }, workArea: { position: { x: 0, y: 25 }, size: { width: 1440, height: 875 } } };
  e.handlers.set("plugin:window|cursor_position", () => ({ x: 700, y: 400 }));
  e.handlers.set("plugin:window|primary_monitor", () => ONE);
  e.handlers.set("plugin:window|available_monitors", () => [ONE]);
  e.handlers.set("plugin:window|current_monitor", () => ONE);
  e.handlers.set("plugin:window|scale_factor", () => 1);
  e.handlers.set("plugin:window|get_all_windows", () => ["main", "widget", "settings", "memory"]);
}

async function bodyText(page: Page): Promise<string> {
  return page.locator("body").innerText();
}

async function typeTurn(main: Page, text: string): Promise<void> {
  const input = main.getByPlaceholder("Ask Engine anything…");
  await input.fill(text);
  await input.press("Enter");
}

async function turnEnded(main: Page): Promise<void> {
  await until("the turn to end", async () => ((await bodyText(main)).includes("Thinking…") ? undefined : true), 20_000);
}

async function tab(page: Page, label: string): Promise<void> {
  await page.locator("#settings-sidebar").getByText(label, { exact: true }).click();
}

// ── F1 a typed turn ────────────────────────────────────────────────────────────────────────────

export async function f1TextTurn(run: Run, ctx: FlowCtx): Promise<void> {
  await withOverlay(run, ctx, { script: echo }, async (h) => {
    const widget = await h.engine.open("widget", "widget.html");
    const main = await h.engine.open("main", "index.html");
    await main.getByPlaceholder("Ask Engine anything…").waitFor();
    await ctx.shot(main, "1-palette-open");
    await typeTurn(main, "hello engine");
    const shown = await until("the answer on screen", async () => {
      const where = (await bodyText(main)).includes("Engine heard: hello engine") ? "palette" : (await bodyText(widget)).includes("Engine heard: hello engine") ? "answer card" : undefined;
      return where;
    }, 20_000);
    await turnEnded(main);
    // The page that shows the answer first, after the answer is on it; then the other one.
    if (shown === "palette") {
      await ctx.shot(main, "2-answer-in-palette");
      await ctx.shot(widget, "3-widget-after-turn");
    } else {
      await ctx.shot(widget, "2-answer-card");
      await ctx.shot(main, "3-palette-after-turn");
    }
    ctx.check("the answer is visible", true, `shown in the ${shown}`);
    const frames = mainFrames(h);
    const types = frames.map((f) => (f.type === "tool_call" ? `tool_call ${f.payload?.tool}` : f.type));
    ctx.check("frames: session_ack, tool_call show_text, session_end", types.includes("session_ack") && types.includes("tool_call show_text") && types.includes("session_end"), types);
    const end = frames.find((f) => f.type === "session_end");
    ctx.check("session_end is not an error", end !== undefined && end.reason !== "error", end);
    ctx.check("the model was asked what was typed", h.model?.chats().some((r) => lastUserText(r) === "hello engine") === true);
  });
}

// ── F2 first run: onboarding, languages, main way; a key into the (fake) Keychain ──────────────

export async function f2Onboarding(run: Run, ctx: FlowCtx): Promise<void> {
  await withOverlay(run, ctx, { script: echo, onboarded: false }, async (h) => {
    const main = await h.engine.open("main", "index.html");
    const widget = await h.engine.open("widget", "widget.html");
    await widget.locator(".ob-next").waitFor();
    await ctx.shot(widget, "1-welcome");
    await widget.locator(".ob-next").click();
    await widget.getByText("How will you mostly use me?").waitFor();
    await widget.locator('.ob-mode[data-usage="keyboard"]').click();
    await ctx.shot(widget, "2-main-way");
    await widget.locator(".ob-next").click();
    await widget.getByText("Which languages do we speak?").waitFor();
    await widget.locator(".ob-choose").click();
    await widget.locator(".ob-add").click();
    await widget.locator('.ob-addlang[data-language="uk"]').click();
    await ctx.shot(widget, "3-languages");
    await widget.locator(".ob-next").click();
    await widget.getByText("Who should do my thinking?").waitFor();
    await ctx.shot(widget, "4-thinking");
    const picked = await widget.locator('.ob-prov[aria-checked="true"]').count();
    ctx.check("the thinking step picks nothing for the user", picked === 0, `${picked} picked`);
    await widget.locator(".ob-next").click();
    await widget.getByText("How should I look?").waitFor();
    await ctx.shot(widget, "5-look");
    const saved = await until("the picks saved through the daemon", () => {
      const v = (settingsOf(h.engine) as { voice?: { tts?: { languages?: Record<string, string> } } }).voice;
      return v?.tts?.languages?.["uk"] !== undefined ? settingsOf(h.engine) : undefined;
    }, 15_000);
    ctx.json("settings-after-onboarding.json", saved);
    const langs = Object.keys((saved as { voice: { tts: { languages: Record<string, string> } } }).voice.tts.languages);
    ctx.check("settings.json holds the languages picked (en first, uk added)", langs.includes("en") && langs.includes("uk"), langs);
    ctx.check("main way keyboard leaves voice off (nothing else turns it on)", (saved as { voice?: { enabled?: boolean } }).voice?.enabled !== true, saved);
    // A key, as Settings sends it (POST /settings/key). The scripted model on loopback needs none,
    // so a second model server is added the way Settings' "Custom model servers" saves it: an
    // https one, which needs a key. Nothing is ever sent to it (it is not used for any role).
    const current = await engineApi<{ settings: Record<string, unknown> & { endpoints: Record<string, unknown> } }>(h.engine, "GET", "/settings");
    const withServer = { ...current.body.settings, endpoints: { ...current.body.settings.endpoints, remote: { baseUrl: "https://models.invalid/v1", profile: "generic" } } };
    const put = await engineApi(h.engine, "PUT", "/settings", withServer);
    ctx.check("a custom https model server is saved (PUT /settings 200)", put.status === 200, put.status);
    const view = await engineApi<{ status: { keys: { name: string; provider: string; state: string }[] } }>(h.engine, "GET", "/settings");
    const endpointKey = view.body.status.keys.find((k) => k.provider === "compat:remote");
    ctx.json("keys-before.json", view.body.status.keys.map((k) => ({ name: k.name, provider: k.provider, state: k.state })));
    if (endpointKey === undefined) {
      ctx.check("Settings lists a key for the https model server", false, view.body.status.keys.map((k) => k.provider));
      return;
    }
    ctx.check("before: its key is missing", endpointKey.state === "missing", endpointKey.state);
    const stored = await engineApi<{ status: { keys: { name: string; state: string }[] } }>(h.engine, "POST", "/settings/key", { provider: endpointKey.provider, value: ["test", "verify", "not-a-real-key"].join("-") });
    const state = stored.body?.status?.keys.find((k) => k.name === endpointKey.name)?.state;
    ctx.json("key-store-reply-states.json", { status: stored.status, keys: stored.body?.status?.keys.map((k) => ({ name: k.name, state: k.state })) });
    ctx.check("POST /settings/key stores it in the (fake) Keychain: its state reads back present", stored.status === 200 && state === "present", { status: stored.status, state });
    await ctx.shot(main, "6-palette-after-onboarding");
  });
}

// ── F4 settings: change, read back, a bad save refused ────────────────────────────────────────

export async function f4Settings(run: Run, ctx: FlowCtx): Promise<void> {
  await withOverlay(run, ctx, { script: echo }, async (h) => {
    const s = await h.engine.open("settings", "settings.html");
    await s.getByText("Engine connected").waitFor();
    await tab(s, "Appearance");
    await ctx.shot(s, "1-appearance-before");
    await s.locator('select[name="pill-position"]').selectOption("bottom-left");
    const saved = await until("the change saved", () => ((settingsOf(h.engine).appearance as { pill?: { position?: string } } | undefined)?.pill?.position === "bottom-left" ? true : undefined), 10_000);
    ctx.check("the change is in settings.json", saved);
    const view = await engineApi<{ settings: { appearance?: { pill?: { position?: string } } } }>(h.engine, "GET", "/settings");
    ctx.check("GET /settings reads it back", view.body.settings.appearance?.pill?.position === "bottom-left", view.body.settings.appearance);
    await s.reload();
    await s.getByText("Engine connected").waitFor();
    await tab(s, "Appearance");
    const shown = await s.locator('select[name="pill-position"]').inputValue();
    ctx.check("Settings opened again shows it", shown === "bottom-left", shown);
    await ctx.shot(s, "2-appearance-after-reopen");
    const before = h.engine.readData("settings.json");
    const bad = await engineApi(h.engine, "PUT", "/settings", { agent: "nope" });
    ctx.json("bad-put.json", bad);
    ctx.check("a bad PUT /settings is refused with 400 and changes nothing", bad.status === 400 && h.engine.readData("settings.json") === before, bad.status);
  });
}

// ── F7 rituals: one made in Settings' route, due, started in the same conversation ─────────────

export async function f7Rituals(run: Run, ctx: FlowCtx): Promise<void> {
  await withOverlay(run, ctx, { script: () => ({ text: "Got it." }) }, async (h) => {
    await h.engine.open("widget", "widget.html");
    const main = await h.engine.open("main", "index.html");
    await typeTurn(main, "first question");
    await turnEnded(main);
    const made = await engineApi<{ ritual?: { id: string } }>(h.engine, "POST", "/rituals", { name: "Morning check-in", times: ["03:00"] });
    ctx.json("ritual-create.json", made);
    const view = await engineApi<{ rituals: { id: string; name: string }[] }>(h.engine, "GET", "/rituals");
    const ritual = view.body.rituals.find((r) => r.name === "Morning check-in");
    ctx.check("POST /rituals makes it; GET /rituals reads it back", (made.status === 200 || made.status === 201) && ritual !== undefined, { status: made.status, rituals: view.body.rituals });
    if (ritual === undefined) return;
    // The scheduler's part (a due run at the ritual's time) is written as the scheduler writes it.
    const db = openDb(join(h.engine.dataDir, "rituals.sqlite"));
    try {
      db.query("INSERT INTO ritual_runs (id, ritual_id, scheduled_for, status) VALUES ('verify-run', ?, ?, 'due')").run(ritual.id, Date.now() - 60_000);
    } finally {
      db.close();
    }
    ctx.note("a due run written into rituals.sqlite as the scheduler would (time is not waited for)");
    await main.keyboard.press("Escape");
    await main.locator('.pl-item[data-id="rituals"]').click();
    await main.locator(".rt-panel").waitFor();
    await ctx.shot(main, "1-rituals-view-due");
    await main.locator(".rt-panel").getByRole("button", { name: "Start" }).click();
    await until("the ritual's turn stored", async () => {
      const c = await engineApi<{ messages: { content: string }[] }>(h.engine, "GET", "/memory/conversation");
      return c.body.messages.some((m) => m.content.startsWith("▶ Morning check-in")) ? true : undefined;
    }, 20_000);
    await turnEnded(main);
    const threads = await engineApi<{ threads: unknown[] }>(h.engine, "GET", "/memory/threads");
    ctx.check("the ritual runs in the same (one) conversation", threads.body.threads.length === 1, threads.body.threads.length);
    const rows = await until("the label in the chat", async () => {
      const r = await main.locator(".pl-chat .feed-marker, .pl-chat .turn").allInnerTexts();
      return r.some((x) => /^Morning check-in · started/.test(x)) ? r : undefined;
    }, 10_000);
    ctx.json("chat-rows.json", rows);
    ctx.check("a label marks where the ritual began, followed by its opening", rows.some((x) => x.startsWith("▶ Morning check-in")), rows);
    await ctx.shot(main, "2-chat-with-ritual-block");
  });
}

// ── F8 a proactive card reaches the widget; Never for this is saved ───────────────────────────

export async function f8Proactive(run: Run, ctx: FlowCtx): Promise<void> {
  await withOverlay(run, ctx, { script: echo, settings: { proactivity: { speakFirst: "once" } } }, async (h) => {
    oneMonitor(h.engine);
    const offer = await engineApi(h.engine, "POST", "/proactive/offer", { trigger: { kind: "reminder", id: "verify-1", label: "Call the bank" }, text: "You asked me to remind you to call the bank. It closes at six." });
    ctx.check("a trigger offers a card (POST /proactive/offer 202)", offer.status === 202, offer.status);
    const widget = await h.engine.open("widget", "widget.html");
    await h.engine.open("main", "index.html");
    const card = widget.locator(".proactive-card");
    await card.waitFor();
    await ctx.shot(widget, "1-card");
    ctx.check("the card shows the reminder", (await card.locator(".proactive-text").innerText()).includes("call the bank"));
    await card.getByRole("button", { name: "Never for this" }).click();
    await until("the card to close", async () => ((await widget.locator(".proactive-card").count()) === 0 ? true : undefined));
    const silenced = await until("Never for this saved", () => {
      const p = settingsOf(h.engine).proactivity as { silenced?: unknown[] } | undefined;
      return p?.silenced?.length === 1 ? p.silenced : undefined;
    });
    ctx.check("Never for this is saved in settings", JSON.stringify(silenced).includes("reminder:verify-1"), silenced);
    const again = await engineApi(h.engine, "POST", "/proactive/offer", { trigger: { kind: "reminder", id: "verify-1", label: "Call the bank" }, text: "Again." });
    const status = await engineApi<unknown>(h.engine, "GET", "/proactive");
    ctx.json("proactive-after-never.json", { offerAgain: again, list: status.body });
  });
}

// ── F11 reset: asks first, then the shell wipes and restarts ───────────────────────────────────

export async function f11Reset(run: Run, ctx: FlowCtx): Promise<void> {
  await withOverlay(run, ctx, { script: echo }, async (h) => {
    h.engine.handlers.set("reset_engine", () => ({ ok: true, failed: [] }));
    const s = await h.engine.open("settings", "settings.html");
    await s.getByText("Engine connected").waitFor();
    await tab(s, "About");
    await s.getByRole("button", { name: "Reset Engine…" }).click();
    ctx.check("the first click only asks: nothing erased yet", h.engine.callsOf("reset_engine").length === 0);
    await ctx.shot(s, "1-reset-asks");
    await s.getByRole("button", { name: "Erase and restart" }).click();
    await until("finish_reset", () => (h.engine.callsOf("finish_reset").length === 1 ? true : undefined));
    ctx.check("confirmed: the shell is asked to wipe (reset_engine) once, then to restart (finish_reset)", h.engine.callsOf("reset_engine").length === 1, h.engine.calls.filter((c) => c.cmd.includes("reset")));
    ctx.note("the wipe itself is the Mac shell's (reset.rs): not run here, see the manual checklist");
  });
}

// ── F13 voice off: the mic is burgundy, a click and the hotkey turn nothing on ─────────────────

export async function f13VoiceOff(run: Run, ctx: FlowCtx): Promise<void> {
  await withOverlay(run, ctx, { script: echo, initScripts: [micShim()] }, async (h) => {
    oneMonitor(h.engine);
    const main = await h.engine.open("main", "index.html");
    await main.getByPlaceholder("Ask Engine anything…").waitFor();
    await until("the mute state read", () => (h.engine.callsOf("voice_muted").length > 0 ? true : undefined));
    await shellEvent(main, "panel-shown");
    const mic = main.locator("#voice-toggle");
    await until("the mic marked off", async () => ((await mic.getAttribute("data-voice")) === "off" ? true : undefined));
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
    const label = await mic.getAttribute("aria-label");
    ctx.check("the palette's mic is marked off and drawn burgundy (panel.css's off colour)", colours.mic === colours.want && label === "Voice is off: turn it on in Settings", { ...colours, label });
    await ctx.shot(main, "1-mic-off");
    // Each action starts on a page that shows the idle "off", so the full refusal text can only
    // come from that action: the page asked the Engine and was told voice is off.
    const OFF_TEXT = "off: turn voice on in Settings";
    const voiceState = async (): Promise<string> => main.locator("#voice-state").innerText();
    const micOpened = async (): Promise<number> => main.evaluate(() => (globalThis as unknown as { __e2eMic: { opened: number } }).__e2eMic.opened);
    const voiceFrames = (): number => h.frames.filter((f) => f.path === "/voice").length;
    ctx.check("before the hotkey the page shows only the idle state", (await voiceState()) !== OFF_TEXT, await voiceState());
    // The voice hotkey, as the shell sends it (lib.rs). Sent again only while the page has not
    // taken it (its listener not registered yet); once taken, the refusal shows within a moment.
    for (let i = 0; i < 3 && (await voiceState()) !== OFF_TEXT; i++) {
      await shellEvent(main, "voice-hotkey");
      await until("the hotkey refused", async () => ((await voiceState()) === OFF_TEXT ? true : undefined), 3_000).catch(() => undefined);
    }
    ctx.check("the voice hotkey says voice is off", (await voiceState()) === OFF_TEXT, await voiceState());
    ctx.check("the voice hotkey opened no voice socket and no mic", voiceFrames() === 0 && (await micOpened()) === 0, { voiceFrames: voiceFrames(), micOpened: await micOpened() });
    await ctx.shot(main, "2-after-voice-hotkey");
    // The click, on a fresh page.
    await main.reload();
    await main.getByPlaceholder("Ask Engine anything…").waitFor();
    await shellEvent(main, "panel-shown");
    await until("the mic marked off again", async () => ((await mic.getAttribute("data-voice")) === "off" ? true : undefined));
    ctx.check("before the click the page shows only the idle state", (await voiceState()) !== OFF_TEXT, await voiceState());
    await mic.click();
    await until("the off message", async () => ((await voiceState()) === OFF_TEXT ? true : undefined));
    ctx.check("a click says voice is off", (await voiceState()) === OFF_TEXT, await voiceState());
    await ctx.shot(main, "3-mic-clicked");
    ctx.check("neither the click nor the voice hotkey event opened a voice socket", voiceFrames() === 0, voiceFrames());
    ctx.check("the mic was never opened", (await micOpened()) === 0);
    const voiceOn = (): boolean => (settingsOf(h.engine).voice as { enabled?: boolean } | undefined)?.enabled === true;
    ctx.check("voice is still off in settings.json", !voiceOn(), settingsOf(h.engine).voice);
    // Other settings: none of them turns voice on.
    const s = await h.engine.open("settings", "settings.html");
    await s.getByText("Engine connected").waitFor();
    await s.locator('select[name="usage"]').selectOption("voice");
    await until("usage saved", () => (settingsOf(h.engine).usage === "voice" ? true : undefined));
    await tab(s, "Appearance");
    await s.locator('select[name="pill-position"]').selectOption("bottom-left");
    await until("pill position saved", () => ((settingsOf(h.engine).appearance as { pill?: { position?: string } } | undefined)?.pill?.position === "bottom-left" ? true : undefined));
    await tab(s, "Voice");
    await ctx.shot(s, "4-settings-voice-tab");
    const view = await engineApi<{ settings: { voice: { enabled: boolean } } }>(h.engine, "GET", "/settings");
    ctx.check("after changing the main way to Talk and the pill's place, voice is still off", !voiceOn() && view.body.settings.voice.enabled === false, settingsOf(h.engine).voice);
    // The control: the explicit switch does turn it on.
    await s.locator('select[name="voice-enabled"]').selectOption("on");
    await until("voice switched on by its own switch", () => (voiceOn() ? true : undefined));
    ctx.check("the Voice switch itself turns voice on (control)", voiceOn());
    ctx.note("the voice hotkey not being bound while voice is off is the Mac shell's (hotkeys.rs plan()): see the manual checklist");
  });
}

// ── F15 "that's all" by voice closes the pill ─────────────────────────────────────────────────

export async function f15VoiceGoodbye(run: Run, ctx: FlowCtx): Promise<void> {
  const brain = (req: SeenRequest): { text: string } | { toolCalls: { name: string; arguments: Record<string, unknown> }[] } => {
    if (hasToolResult(req)) return { text: "Bye, talk soon!" };
    const end = req.tools.find((t) => t.name === "end_conversation");
    return end !== undefined && lastUserText(req).startsWith("fake transcript") ? { toolCalls: [{ name: end.name, arguments: {} }] } : echo(req);
  };
  // AGENTIC_MODEL_TOOLS: the user's switch that lets a local model call Engine's tools.
  await withOverlay(run, ctx, { script: brain, settings: { voice: { enabled: true } }, env: { AGENTIC_MODEL_TOOLS: "1" }, initScripts: [micShim()] }, async (h) => {
    oneMonitor(h.engine);
    const main = await h.engine.open("main", "index.html");
    await main.getByPlaceholder("Ask Engine anything…").waitFor();
    await until("the mute state read", () => (h.engine.callsOf("voice_muted").length > 0 ? true : undefined));
    // The default look has an orb, so the voice surface is the companion (the pill without one).
    const surface = main.locator("#companion");
    // The voice hotkey, as the shell sends it (lib.rs). It toggles, so it is sent again only when
    // the page did not take the first one (its listener not registered yet).
    for (let i = 0; i < 3 && !(await surface.isVisible()); i++) {
      await shellEvent(main, "voice-hotkey");
      await until("the voice surface on screen", async () => ((await surface.isVisible()) ? true : undefined), 3_000).catch(() => undefined);
    }
    await until("voice listening", async () => (/^(listening|hearing)$/.test((await surface.getAttribute("data-state")) ?? "") ? true : undefined), 15_000);
    await ctx.shot(main, "1-voice-listening");
    const hidesBefore = hides(h);
    // The user's phrase: speech, then a pause (the fake worker hears "fake transcript N samples";
    // a real model hears the words; the scripted brain ends the conversation on any spoken turn).
    const pcm = new Int16Array(16_000 * 1.8);
    pcm.fill(6_000, 0, 16_000);
    await main.evaluate(([b64]) => (globalThis as unknown as { __e2eMic: { play(b: string, r: number): Promise<void> } }).__e2eMic.play(b64, 16_000), [pcmToBase64(pcm)] as const);
    const voiceDown = (): { type?: string; reason?: string; text?: string }[] =>
      h.frames.filter((f) => f.path === "/voice" && f.dir === "down" && f.data.startsWith("{")).map((f) => JSON.parse(f.data) as { type?: string });
    await until("voice_end from the daemon", () => (voiceDown().some((m) => m.type === "voice_end") ? true : undefined), 30_000);
    const msgs = voiceDown();
    const endAt = msgs.findIndex((m) => m.type === "voice_end");
    const byeAt = msgs.findIndex((m) => m.type === "speak_text" && m.text === "Bye, talk soon!");
    ctx.check("the daemon ends the voice conversation (voice_end user_asked)", JSON.stringify(msgs[endAt]) === JSON.stringify({ type: "voice_end", reason: "user_asked" }), msgs[endAt]);
    ctx.check("the goodbye was spoken first", byeAt >= 0 && byeAt < endAt, { byeAt, endAt });
    await until("the pill to leave the screen", async () => (hides(h) > hidesBefore || !(await surface.isVisible()) ? true : undefined), 15_000);
    ctx.check("the overlay hides its voice window after the goodbye", hides(h) > hidesBefore, { hideCalls: hides(h) - hidesBefore, surfaceVisible: await surface.isVisible() });
    await ctx.shot(main, "2-after-voice-end");
  });
}

function hides(h: OverlayHandle): number {
  return h.engine.calls.filter((c) => c.from === "main" && c.cmd === "plugin:window|hide").length;
}

// ── F16 the brain model changed in Settings answers the next turn, no restart ─────────────────

export async function f16ModelChange(run: Run, ctx: FlowCtx): Promise<void> {
  const byModel = (req: SeenRequest): { text: string } => ({ text: `This is ${req.model}.` });
  await withOverlay(run, ctx, { script: byModel }, async (h) => {
    const widget = await h.engine.open("widget", "widget.html");
    const main = await h.engine.open("main", "index.html");
    await typeTurn(main, "Which model are you?");
    const answered = async (text: string): Promise<true | undefined> =>
      (await bodyText(main)).includes(text) || (await bodyText(widget)).includes(text) ? true : undefined;
    await until("the first answer", () => answered("This is scripted-brain."), 20_000);
    await turnEnded(main);
    ctx.check("before: the brain is scripted-brain", true);
    const s = await h.engine.open("settings", "settings.html");
    await s.getByText("Engine connected").waitFor();
    await tab(s, "Advanced");
    const model = s.locator('[data-role="brain"] input[name="model-brain"]');
    await model.fill("scripted-brain-two");
    await model.press("Tab");
    await until("the new brain saved", () => ((settingsOf(h.engine).models as { brain?: string } | undefined)?.brain?.endsWith(":scripted-brain-two@scripted") === true ? true : undefined), 10_000);
    await ctx.shot(s, "1-settings-brain-changed");
    const view = await engineApi<{ status: { restartRequired: boolean } }>(h.engine, "GET", "/settings");
    ctx.check("Settings do not ask for a restart", view.body.status.restartRequired === false && (await s.locator('[data-note="restart"]').count()) === 0, view.body.status.restartRequired);
    await main.bringToFront();
    await typeTurn(main, "Which model are you now?");
    await until("the second answer", () => answered("This is scripted-brain-two."), 20_000);
    await turnEnded(main);
    await ctx.shot(widget, "2-answer-from-the-new-model");
    const asked = h.model?.chats().map((r) => r.model) ?? [];
    ctx.check("the next turn went to the new model, with no restart asked of the shell", JSON.stringify(asked) === JSON.stringify(["scripted-brain", "scripted-brain-two"]) && h.engine.callsOf("restart_daemon").length === 0, asked);
  });
  // The restart half (the new model is still used after the daemon restarts): safety net S3.
  const r = await bunTest(["packages/e2e/src/safety-net/s3-settings.test.ts"]);
  ctx.text("bun-test-output.txt", r.output);
  ctx.check("after a restart the new model is still the one used (safety net S3)", r.code === 0, r.output.split("\n").filter((l) => /\bpass\b|\bfail\b/.test(l)).slice(-3).join(" "));
}
