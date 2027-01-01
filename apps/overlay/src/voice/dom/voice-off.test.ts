import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import type { SettingsApiDeps } from "../../settings/api.js";
import { engineVoiceOn } from "../auto-enable.js";
import { mountVoice, VOICE_OFF_NAME, type MountedVoice } from "../mount.js";
import { mountQuickVoice, type QuickVoice } from "../quick-voice-mount.js";
import { ERROR_LINGER_MS, EV_PANEL_SHOWN, EV_VOICE_HOTKEY } from "../quick-voice.js";
import { OFFER_LINGER_MS, SIZE_RECHECK_MS, turnVoiceOn } from "../voice-off.js";
import type { DownloadSize } from "../voice-missing.js";
import type { PillPosition } from "../../appearance/prefs.js";
import { COMPANION_FULL_HEIGHT, type CompanionMenuEntry, type CompanionMenuId } from "../companion.js";

type Callback = (data: unknown) => void;
const g = globalThis as unknown as Record<string, unknown>;
const SAVED = ["window", "document", "WebSocket", "AudioContext", "setTimeout"] as const;
let saved: Record<string, unknown> = {};
let win: GlobalWindow;
let sockets: string[];
let settingsCalls: string[];
let deliver: (event: string) => void;
let shellAnswers: Record<string, unknown>;
let daemonSays: (message: object) => void;
let placedAt: { x: number; y: number }[];
let rechecks: (() => void)[];
let lingers: { fn: () => void; ms: number; id: unknown }[];

class FakeSocket {
  binaryType = "blob";
  addEventListener(type: string, cb: (ev: { data: string }) => void): void {
    if (type === "message") daemonSays = (message) => cb({ data: JSON.stringify(message) });
  }
  send(): void {}
  close(): void {}
}
function socketsFor(real: new (url: string, protocols?: string[]) => object) {
  return function (url: string, protocols?: string[]): object {
    if (!url.endsWith("/voice")) return new real(url, protocols);
    sockets.push(url);
    return new FakeSocket();
  };
}
class FakeAudioContext {
  state = "running";
  createGain() {
    return { gain: { setValueAtTime() {}, setTargetAtTime() {} }, connect() {} };
  }
  close(): Promise<void> {
    return Promise.resolve();
  }
}

beforeEach(() => {
  saved = Object.fromEntries(SAVED.map((k) => [k, g[k]]));
  win = new GlobalWindow();
  g["window"] = win;
  g["document"] = win.document;
  g["WebSocket"] = socketsFor(saved["WebSocket"] as new (url: string, protocols?: string[]) => object);
  g["AudioContext"] = FakeAudioContext;
  sockets = [];
  settingsCalls = [];
  lingers = [];
  rechecks = [];
  placedAt = [];
  const realTimeout = setTimeout;
  g["setTimeout"] = (fn: () => void, ms: number, ...rest: unknown[]) => {
    if (new Error().stack?.includes("/voice/voice-off.ts") !== true) return realTimeout(fn, ms, ...rest);
    if (ms === SIZE_RECHECK_MS) return rechecks.push(fn);
    const id = realTimeout(fn, ms, ...rest);
    if (ms === ERROR_LINGER_MS || ms === OFFER_LINGER_MS) lingers.push({ fn, ms, id });
    return id;
  };
  const callbacks = new Map<number, Callback>();
  const listeners = new Map<string, number[]>();
  let next = 1;
  daemonSays = () => { throw new Error("no voice socket"); };
  shellAnswers = {
    voice_muted: true,
    "plugin:window|cursor_position": new Error("no pointer"),
  };
  (win as unknown as Record<string, unknown>)["__TAURI_INTERNALS__"] = {
    transformCallback: (cb: Callback) => {
      const id = next++;
      callbacks.set(id, cb);
      return id;
    },
    unregisterCallback: (id: number) => callbacks.delete(id),
    invoke: (cmd: string, args: { event?: string; handler?: number; value?: { position: { x: number; y: number } } } = {}) => {
      if (cmd === "plugin:event|listen" && args.event !== undefined && args.handler !== undefined) {
        listeners.set(args.event, [...(listeners.get(args.event) ?? []), args.handler]);
        return Promise.resolve(args.handler);
      }
      if (cmd === "plugin:window|set_position") placedAt.push(args.value!.position);
      const a = shellAnswers[cmd];
      return a instanceof Error ? Promise.reject(a) : Promise.resolve(a ?? null);
    },
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
  };
  deliver = (event) => {
    for (const id of listeners.get(event) ?? []) callbacks.get(id)?.({ event, id, payload: null });
  };
});

afterEach(async () => {
  for (const l of lingers) clearTimeout(l.id as number);
  await win.happyDOM.close();
  for (const k of SAVED) g[k] = saved[k];
});

type EngineVoice = boolean | "down";
interface EngineState {
  on: EngineVoice;
  answers: number;
  refuses: boolean;
  arrives: Promise<void>;
  saved: Promise<void>;
}

function engine(st: EngineState): SettingsApiDeps {
  const settings = () => ({ voice: { enabled: st.on, stt: "s", tts: {} } });
  return {
    baseUrl: "http://engine",
    token: "t",
    fetchFn: async (u, init) => {
      const { pathname } = new URL(u);
      const method = init?.method ?? "GET";
      settingsCalls.push(`${method} ${pathname}`);
      if (st.on === "down") throw new TypeError("connection refused");
      if (method === "PUT") {
        await st.arrives;
        if (st.refuses) return new Response("{}", { status: 400 });
        st.on = (JSON.parse(String(init?.body)) as { voice: { enabled: boolean } }).voice.enabled;
        await st.saved;
      }
      const body = pathname === "/settings/turns" ? { whoAnswers: null, ...settings(), recentTurns: [] } : { settings: settings(), status: {}, catalog: {} };
      return new Response(JSON.stringify(body), { status: 200 });
    },
  };
}
const READ = "GET /settings/turns";
const WRITE = ["GET /settings", "PUT /settings"];

async function until(what: string, ok: () => boolean): Promise<void> {
  for (const end = Date.now() + 4_000; !ok(); await new Promise<void>((r) => setTimeout(r, 0))) if (Date.now() > end) throw new Error(`${what}: not reached`);
}

function mount(on: EngineVoice, look: "orb" | "voice-only" = "orb", position: PillPosition = "top-right", downloadWords?: () => Promise<string | undefined>, downloadSize: () => Promise<DownloadSize> = () => Promise.resolve({ mb: 0, checking: false })) {
  const button = document.createElement("button");
  button.title = "Voice (Alt+V)";
  button.setAttribute("aria-label", "Voice");
  const label = document.createElement("span");
  document.body.append(button, label);
  const ref: { quick?: QuickVoice } = {};
  const st: EngineState = { on, answers: 0, refuses: false, arrives: Promise.resolve(), saved: Promise.resolve() };
  const voice: MountedVoice = mountVoice({
    ...(downloadWords !== undefined ? { downloadWords } : {}),
    button,
    label,
    token: "t",
    askBrain: () => Promise.resolve(undefined),
    onStateChange: (state, detail, active) => ref.quick?.voiceState(state, detail, active),
    voiceOn: async () => {
      const r = await engineVoiceOn(engine(st));
      st.answers += 1;
      return r;
    },
  });
  const spot = { position };
  const menu: { entries: CompanionMenuEntry[]; pick(id: CompanionMenuId): void } = { entries: [], pick: () => {} };
  ref.quick = mountQuickVoice({
    menu: (entries, pick) => { menu.entries = entries; menu.pick = pick; },
    voice: () => voice,
    turnVoiceOn: () => turnVoiceOn(engine(st)),
    downloadSize,
    pref: { mode: look, character: "ember" },
    onCollapsed: () => {},
    onExpanded: () => {},
    pill: () => ({ position: spot.position, custom: null, style: "captions" }),
  });
  const quick = ref.quick;
  const bubbleText = (): string | null | undefined => {
    const b = document.querySelector<HTMLElement>("#companion .cp-bubble");
    return b === null || b.hidden ? undefined : b.textContent;
  };
  const openMenu = (): typeof menu => {
    const W = (win as unknown as { MouseEvent: new (t: string, i: object) => Event }).MouseEvent;
    document.querySelector("#companion")!.dispatchEvent(new W("contextmenu", { bubbles: true, cancelable: true }));
    return menu;
  };
  return { button, label, voice, quick, bubbleText, openMenu, st, spot };
}

const muteRead = (): Promise<void> => new Promise<void>((r) => setTimeout(r, 0));

interface Offer {
  text: string | null | undefined;
  button: HTMLButtonElement;
}
const SURFACES = {
  orb: { bar: "#companion .cp-bubble", words: ".cp-bubble .cp-words", look: () => document.querySelector<HTMLElement>("#companion .cp-bubble")?.dataset["kind"] },
  "voice-only": { bar: "#voice-pill .vp-top", words: "#voice-pill .vp-status", look: () => document.querySelector<HTMLElement>("#voice-pill")?.dataset["state"] },
} as const;
type Look = keyof typeof SURFACES;
const LOOKS = ["orb", "voice-only"] as const;

function offerOf(look: Look): Offer | undefined {
  const { bar, words } = SURFACES[look];
  const button = document.querySelector<HTMLButtonElement>(`${bar} > .ds-btn-primary`);
  return button === null ? undefined : { text: document.querySelector(words)?.textContent, button };
}
const said = (o: Offer | undefined) => o && [o.text, o.button.textContent, o.button.disabled];
const OFFERED = ["Voice is off.", "Turn voice on", false];

async function offered(look: Look): Promise<Offer> {
  await until("the offer", () => offerOf(look) !== undefined);
  return offerOf(look)!;
}

function lingerEnds(): void {
  const last = lingers.at(-1)!;
  clearTimeout(last.id as number);
  last.fn();
}

const OFF_LABEL = "off: turn voice on in Settings";

test("voice off: the mic button and Alt+V show that voice is off; no settings write, no socket", async () => {
  const m = mount(false);
  await muteRead();
  m.button.click();
  await until("voice is off shown", () => m.label.textContent === OFF_LABEL);
  expect(m.label.dataset["state"]).toBe("error");
  expect(m.voice.active).toBe(false);
  const Keyboard = (win as unknown as { KeyboardEvent: new (t: string, i: object) => Event }).KeyboardEvent;
  window.dispatchEvent(new Keyboard("keydown", { code: "KeyV", altKey: true, bubbles: true }));
  expect(m.voice.active).toBe(true);
  await until("voice is off shown again", () => !m.voice.active && m.label.textContent === OFF_LABEL);
  expect(settingsCalls).toEqual([READ, READ]);
  expect(sockets).toEqual([]);
});

test("the palette stops saying that voice is off when it is shown after voice was turned on", async () => {
  const m = mount(false);
  await muteRead();
  m.button.click();
  await until("voice is off shown", () => m.label.textContent === OFF_LABEL);
  deliver(EV_PANEL_SHOWN);
  await until("the panel's own check", () => m.st.answers === 2);
  expect(m.label.textContent).toBe(OFF_LABEL);
  m.st.on = true;
  deliver(EV_PANEL_SHOWN);
  await until("the text gone", () => m.label.textContent === "off");
  expect(m.label.dataset["state"]).toBe("idle");
  expect(m.button.getAttribute("aria-label")).toBe("Voice");
  expect(sockets).toEqual([]);
});

test("voice off: the palette's voice command (Claude Code) shows that voice is off and connects nothing", async () => {
  const m = mount(false);
  await muteRead();
  m.voice.setTarget("claude_code");
  await until("voice is off shown", () => !m.voice.active && m.label.textContent === `Claude Code (not connected) · ${OFF_LABEL}`);
  expect(settingsCalls).toEqual([READ]);
  expect(sockets).toEqual([]);
});

for (const look of LOOKS) {
  describe(`voice off, the Talk shortcut, look ${look}`, () => {
    async function pressShortcut() {
      const m = mount(false, look);
      await muteRead();
      deliver(EV_VOICE_HOTKEY);
      return { m, offer: await offered(look) };
    }

    test("it comes and offers one button, in a neutral colour; nothing is written or opened before the press", async () => {
      const { m, offer } = await pressShortcut();
      expect(said(offer)).toEqual(OFFERED);
      expect(document.querySelectorAll(".ds-btn-primary")).toHaveLength(1);
      expect(SURFACES[look].look()).toBe("offer");
      expect(document.documentElement.dataset["layout"]).toBe(look === "orb" ? "companion" : "pill");
      expect(m.quick.isPill).toBe(true);
      expect(m.voice.active).toBe(false);
      expect(lingers.at(-1)?.ms).toBe(OFFER_LINGER_MS);
      expect(settingsCalls).toEqual([READ]);
      expect(sockets).toEqual([]);
      deliver(EV_PANEL_SHOWN);
      await until("the palette", () => !m.quick.isPill && document.documentElement.dataset["layout"] === undefined);
      expect(offerOf(look)).toBeUndefined();
      expect(sockets).toEqual([]);
    });

    test("the press writes the setting once and starts the talk there", async () => {
      const { m, offer } = await pressShortcut();
      offer.button.click();
      expect(offer.button.disabled).toBe(true);
      offer.button.click();
      await until("the session started", () => sockets.length === 1);
      expect(settingsCalls).toEqual([READ, ...WRITE, READ]);
      expect(m.voice.active).toBe(true);
      expect(m.quick.isPill).toBe(true);
      expect(offerOf(look)).toBeUndefined();
      m.voice.stop();
    });

    test("the shortcut pressed while the write runs starts the talk, and the write's end does not stop it", async () => {
      const { m, offer } = await pressShortcut();
      const save = Promise.withResolvers<void>();
      m.st.saved = save.promise;
      offer.button.click();
      await until("the write left", () => settingsCalls.includes("PUT /settings"));
      deliver(EV_VOICE_HOTKEY);
      await until("the session started", () => sockets.length === 1);
      save.resolve();
      await muteRead();
      await muteRead();
      expect(m.voice.active).toBe(true);
      expect(m.quick.isPill).toBe(true);
      expect(sockets).toHaveLength(1);
      m.voice.stop();
    });

    test("the shortcut pressed before the write is stored offers anew, and the write's end starts the talk", async () => {
      const { m, offer } = await pressShortcut();
      const way = Promise.withResolvers<void>();
      m.st.arrives = way.promise;
      offer.button.click();
      deliver(EV_VOICE_HOTKEY);
      await until("a new offer", () => offerOf(look) !== undefined && offerOf(look)!.button !== offer.button);
      expect(said(offerOf(look))).toEqual(OFFERED);
      way.resolve();
      await until("the session started", () => sockets.length === 1);
      expect(m.voice.active).toBe(true);
      m.voice.stop();
    });

    test("the offer goes in the same tick its time ends, so no late press can turn voice on", async () => {
      const { m, offer } = await pressShortcut();
      lingerEnds();
      expect(offerOf(look)).toBeUndefined();
      expect(offer.button.isConnected).toBe(false);
      await muteRead();
      expect(settingsCalls).toEqual([READ]);
      expect(m.voice.active).toBe(false);
    });

    test("a write that fails says so and can be tried again; the next offer starts from the first words", async () => {
      const { m, offer } = await pressShortcut();
      m.st.refuses = true;
      const before = lingers.length;
      offer.button.click();
      await until("the failure said", () => offerOf(look)?.button.textContent === "Try again");
      expect(said(offerOf(look))).toEqual(["Could not turn voice on.", "Try again", false]);
      expect(lingers.slice(before).map((l) => l.ms)).toEqual([OFFER_LINGER_MS]);
      expect(sockets).toEqual([]);
      lingerEnds();
      expect(offerOf(look)).toBeUndefined();
      await muteRead();
      deliver(EV_VOICE_HOTKEY);
      expect(said(await offered(look))).toEqual(OFFERED);
      offerOf(look)!.button.click();
      await until("the failure said again", () => offerOf(look)?.button.textContent === "Try again");
      m.st.refuses = false;
      offerOf(look)!.button.click();
      await until("the session started", () => sockets.length === 1);
      expect(m.voice.active).toBe(true);
      m.voice.stop();
    });

    for (const [how, close] of [
      ["the shortcut pressed again", () => deliver(EV_VOICE_HOTKEY)],
      ["the cross", () => document.querySelector<HTMLButtonElement>(look === "orb" ? "#companion button[aria-label='Close']" : "#voice-pill .vp-stop")!.click()],
    ] as const) {
      test(`${how} closes the offer at once, also after a failure; nothing is written, and the next press offers anew`, async () => {
        const { m, offer } = await pressShortcut();
        close();
        expect(offerOf(look)).toBeUndefined();
        expect(offer.button.isConnected).toBe(false);
        await muteRead();
        expect(settingsCalls).toEqual([READ]);
        expect([m.voice.active, sockets.length]).toEqual([false, 0]);
        expect(m.quick.isOut).toBe(false);
        deliver(EV_VOICE_HOTKEY);
        const again = await offered(look);
        expect(said(again)).toEqual(OFFERED);
        m.st.refuses = true;
        again.button.click();
        await until("the failure said", () => offerOf(look)?.button.textContent === "Try again");
        close();
        expect(offerOf(look)).toBeUndefined();
        expect(m.quick.isOut).toBe(false);
      });
    }

    test("closed while the write runs: the setting stays written, nothing opens", async () => {
      const { m, offer } = await pressShortcut();
      const save = Promise.withResolvers<void>();
      m.st.saved = save.promise;
      offer.button.click();
      await until("the write left", () => settingsCalls.includes("PUT /settings"));
      const Keyboard = (win as unknown as { KeyboardEvent: new (t: string, i: object) => Event }).KeyboardEvent;
      window.dispatchEvent(new Keyboard("keydown", { key: "Escape", bubbles: true }));
      expect(offerOf(look)).toBeUndefined();
      save.resolve();
      await muteRead();
      await muteRead();
      expect(m.st.on).toBe(true);
      expect(m.voice.active).toBe(false);
      expect(settingsCalls).toEqual([READ, ...WRITE]);
      expect(sockets).toEqual([]);
    });

    test("voice turned on elsewhere meanwhile: the press writes nothing and starts the talk", async () => {
      const { m, offer } = await pressShortcut();
      m.st.on = true;
      offer.button.click();
      await until("the session started", () => sockets.length === 1);
      expect(settingsCalls).toEqual([READ, "GET /settings", READ]);
      m.voice.stop();
    });
  });
}

for (const look of LOOKS) {
  test(`the models are not on this Mac, look ${look}: the offer names the size before the press, and a late answer changes no failure`, async () => {
    const sizes: ((size: DownloadSize) => void)[] = [];
    const m = mount(false, look, "top-right", undefined, () => new Promise((resolve) => sizes.push(resolve)));
    await muteRead();
    deliver(EV_VOICE_HOTKEY);
    const offer = await offered(look);
    expect(said(offer)).toEqual(OFFERED);
    sizes[0]!({ mb: 2634, checking: false });
    await until("the size", () => offerOf(look)?.text !== "Voice is off.");
    expect(said(offerOf(look))).toEqual(["Voice is off. 2.6 GB download.", "Turn voice on", false]);
    expect(offerOf(look)!.button).toBe(offer.button);
    expect([settingsCalls, sockets]).toEqual([[READ], []]);
    lingerEnds();
    await muteRead();
    deliver(EV_VOICE_HOTKEY);
    m.st.refuses = true;
    (await offered(look)).button.click();
    await until("the failure said", () => offerOf(look)?.button.textContent === "Try again");
    sizes[1]!({ mb: 2634, checking: false });
    await muteRead();
    expect(offerOf(look)?.text).toBe("Could not turn voice on.");
  });
}

for (const look of LOOKS) {
  test(`the engine is still checking what is on this Mac, look ${look}: the size is asked again until it knows, and a closed offer stays closed`, async () => {
    const sizes: ((size: DownloadSize) => void)[] = [];
    mount(false, look, "top-right", undefined, () => new Promise((resolve) => sizes.push(resolve)));
    await muteRead();
    deliver(EV_VOICE_HOTKEY);
    await offered(look);
    sizes[0]!({ mb: 0, checking: true });
    await until("the first recheck", () => rechecks.length === 1);
    expect(said(offerOf(look))).toEqual(OFFERED);
    rechecks[0]!();
    sizes[1]!({ mb: 2184, checking: true });
    await until("the second recheck", () => rechecks.length === 2);
    expect(offerOf(look)?.text).toBe("Voice is off. 2.2 GB download.");
    rechecks[1]!();
    sizes[2]!({ mb: 2634, checking: false });
    await until("the full size", () => offerOf(look)?.text === "Voice is off. 2.6 GB download.");
    expect([rechecks.length, sizes.length]).toEqual([2, 3]);
    lingerEnds();
    await muteRead();
    deliver(EV_VOICE_HOTKEY);
    await offered(look);
    lingerEnds();
    sizes[3]!({ mb: 2634, checking: true });
    await muteRead();
    expect(offerOf(look)).toBeUndefined();
    expect(rechecks).toHaveLength(2);
  });
}

test("any other error keeps its words, its colour and its 4 seconds, with no button", async () => {
  const m = mount(true);
  await muteRead();
  deliver(EV_VOICE_HOTKEY);
  await until("the session started", () => sockets.length === 1);
  daemonSays({ type: "voice_state", state: "error", detail: "model_missing" });
  expect(m.bubbleText()).toBe("Voice models are not on this Mac yet: see Settings → Voice and language");
  expect(SURFACES.orb.look()).toBe("error");
  expect(lingers.map((l) => l.ms)).toEqual([ERROR_LINGER_MS]);
  expect(document.querySelector(".ds-btn-primary")).toBeNull();
});

for (const look of LOOKS) {
  test(`called while the voice downloads, look ${look}: it says how much is here, and a late answer changes no newer words`, async () => {
    const answers: ((words: string | undefined) => void)[] = [];
    const m = mount(true, look, "top-right", () => new Promise((resolve) => answers.push(resolve)));
    const said = (): string | null | undefined => document.querySelector(SURFACES[look].words)?.textContent;
    await muteRead();
    deliver(EV_VOICE_HOTKEY);
    await until("the session started", () => sockets.length === 1);
    daemonSays({ type: "voice_error", code: "model_missing", message: "m is not downloaded" });
    daemonSays({ type: "voice_state", state: "error", detail: "model_missing" });
    expect(said()).toBe("Voice models are not on this Mac yet: see Settings → Voice and language");
    answers[0]!("My voice is still downloading: 1.0 of 1.6 GB.");
    await until("the progress said", () => said() === "My voice is still downloading: 1.0 of 1.6 GB.");
    expect(lingers.map((l) => l.ms)).toEqual([ERROR_LINGER_MS]);
    deliver(EV_VOICE_HOTKEY);
    await until("the session started again", () => sockets.length === 2);
    daemonSays({ type: "voice_state", state: "error", detail: "model_missing" });
    m.voice.start();
    await until("a newer session", () => sockets.length === 3);
    answers[1]!("My voice is still downloading: 1.2 of 1.6 GB.");
    await muteRead();
    expect(m.label.textContent).not.toContain("downloading");
    m.voice.stop();
  });
}

test("voice off: the companion's menu cannot turn voice on (mute and stop are greyed, and picking mute starts nothing)", async () => {
  const m = mount(false);
  await muteRead();
  deliver(EV_VOICE_HOTKEY);
  await offered("orb");
  const menu = m.openMenu();
  const enabled = (id: string): boolean | undefined => menu.entries.find((e) => e.kind === "item" && e.id === id && e.enabled) !== undefined;
  expect([enabled("hush"), enabled("mic")]).toEqual([false, false]);
  menu.pick("mic");
  expect(m.voice.active).toBe(false);
  expect(m.voice.muted).toBe(true);
  expect(settingsCalls).toEqual([READ]);
  expect(sockets).toEqual([]);
});

test("the orb was summoned but its conversation has not begun: picking mute starts no voice and lifts no mute", async () => {
  const m = mount(true);
  await muteRead();
  deliver(EV_VOICE_HOTKEY);
  const menu = m.openMenu();
  menu.pick("mic");
  expect(m.voice.active).toBe(false);
  menu.pick("hide");
  await new Promise<void>((shellAnswered) => setTimeout(shellAnswered, 0));
  await until("hidden completely", () => !m.quick.isPill && document.documentElement.dataset["layout"] === undefined);
  expect(m.voice.active).toBe(false);
  expect(m.voice.muted).toBe(true);
  expect(settingsCalls).toEqual([]);
  expect(sockets).toEqual([]);
});

test("voice on: the companion's menu offers the mic of the running conversation and hides the orb completely; the tray's mute is not lifted", async () => {
  const m = mount(true);
  await muteRead();
  deliver(EV_VOICE_HOTKEY);
  await until("the session started", () => sockets.length === 1);
  expect(document.documentElement.dataset["layout"]).toBe("companion");
  const mic = (): CompanionMenuEntry | undefined => m.openMenu().entries.find((e) => e.kind === "item" && e.id === "mic");
  expect(m.voice.muted).toBe(true);
  expect(mic()).toMatchObject({ label: "Unmute microphone", enabled: true });
  m.openMenu().pick("hide");
  await until("hidden completely", () => !m.quick.isPill && document.documentElement.dataset["layout"] === undefined);
  expect(m.voice.active).toBe(false);
  expect(m.voice.muted).toBe(true);
  expect(sockets.length).toBe(1);
  expect(settingsCalls).toEqual([READ]);
});

test("voice on: the mic button opens one socket, as before, and writes no settings", async () => {
  const m = mount(true);
  await muteRead();
  m.button.click();
  await until("the session started", () => sockets.length === 1);
  expect(m.voice.active).toBe(true);
  m.button.click();
  expect(m.voice.active).toBe(false);
  expect(settingsCalls).toEqual([READ]);
  expect(sockets.length).toBe(1);
});

async function showPalette(m: ReturnType<typeof mount>): Promise<void> {
  const before = m.st.answers;
  deliver(EV_PANEL_SHOWN);
  await until("the Engine answered", () => m.st.answers === before + 1);
  await new Promise<void>((r) => setTimeout(r, 0));
}
const offMark = (b: HTMLButtonElement): string | undefined => b.dataset["voice"];

test("voice off: the palette shown marks the mic button off (named so for screen readers); no write, no socket", async () => {
  const m = mount(false);
  await muteRead();
  expect(offMark(m.button)).toBeUndefined();
  await showPalette(m);
  expect(offMark(m.button)).toBe("off");
  expect(m.button.getAttribute("aria-label")).toBe(VOICE_OFF_NAME);
  expect(m.button.title).toBe(VOICE_OFF_NAME);
  expect(m.button.getAttribute("aria-pressed")).toBe("false");
  expect(settingsCalls).toEqual([READ]);
  expect(sockets).toEqual([]);
  m.button.click();
  await until("voice is off shown", () => !m.voice.active && m.label.textContent === OFF_LABEL);
  expect(offMark(m.button)).toBe("off");
  expect(sockets).toEqual([]);
});

test("voice turned on, then the palette shown again: the mark clears and the button is named as before", async () => {
  const m = mount(false);
  await muteRead();
  await showPalette(m);
  expect(offMark(m.button)).toBe("off");
  m.st.on = true;
  await showPalette(m);
  expect(offMark(m.button)).toBeUndefined();
  expect(m.button.getAttribute("aria-label")).toBe("Voice");
  expect(m.button.title).toBe("Voice (Alt+V)");
  expect(settingsCalls).toEqual([READ, READ]);
});

test("a start that finds voice off marks the button; a start that connects clears it", async () => {
  const m = mount(false);
  await muteRead();
  m.button.click();
  await until("voice is off shown", () => !m.voice.active && m.label.textContent === OFF_LABEL);
  expect(offMark(m.button)).toBe("off");
  m.st.on = true;
  m.button.click();
  await until("the session started", () => sockets.length === 1);
  expect(offMark(m.button)).toBeUndefined();
  m.button.click();
});

test("the Engine cannot be asked when the palette is shown: the button is not marked off (unknown is not off)", async () => {
  const m = mount(false);
  await muteRead();
  await showPalette(m);
  expect(offMark(m.button)).toBe("off");
  m.st.on = "down";
  await showPalette(m);
  expect(offMark(m.button)).toBeUndefined();
  expect(m.button.getAttribute("aria-label")).toBe("Voice");
});

for (const position of ["bottom-left", "bottom-right", "top-right"] as const) {
  test(`the orb at ${position}: the whole offer is on the screen, above the Dock`, async () => {
    const area = { position: { x: 0, y: 50 }, size: { width: 2880, height: 1600 } };
    shellAnswers["plugin:window|current_monitor"] = { name: "one", scaleFactor: 2, position: { x: 0, y: 0 }, size: { width: 2880, height: 1800 }, workArea: area };
    const m = mount(false, "orb", position);
    await muteRead();
    deliver(EV_VOICE_HOTKEY);
    await offered("orb");
    const bottom = () => (placedAt.at(-1)?.y ?? Infinity) + COMPANION_FULL_HEIGHT;
    await until("room for the button", () => bottom() <= 825);
    const there = placedAt.length;
    offerOf("orb")!.button.click();
    await until("the session started", () => sockets.length === 1);
    expect(placedAt.slice(there).every((at) => at.y === placedAt[there - 1]!.y)).toBe(true);
    m.voice.stop();
  });
}

const SCREEN = { name: "one", scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 1440, height: 900 }, workArea: { position: { x: 0, y: 25 }, size: { width: 1440, height: 800 } } };

test("another place chosen in Settings while the orb waits at the edge: it goes to that side at once, and comes out there", async () => {
  shellAnswers["plugin:window|current_monitor"] = SCREEN;
  const m = mount(false, "orb", "top-right");
  await muteRead();
  deliver(EV_VOICE_HOTKEY);
  await offered("orb");
  lingerEnds();
  await until("tucked right", () => placedAt.at(-1)?.x === 1320);
  m.spot.position = "bottom-left";
  shellAnswers["plugin:window|current_monitor"] = { ...SCREEN, name: "two", position: { x: 1440, y: 0 }, workArea: { ...SCREEN.workArea, position: { x: 1440, y: 25 } } };
  m.quick.replace();
  await until("tucked left, low", () => placedAt.at(-1)?.x === -120 && placedAt.at(-1)!.y === 589);
  expect(document.querySelector<HTMLElement>("#companion")?.dataset["tucked"]).toBe("left");
  shellAnswers["plugin:window|current_monitor"] = SCREEN;
  deliver(EV_VOICE_HOTKEY);
  await offered("orb");
  await until("out on the left, with room for the button", () => placedAt.at(-1)?.x === 12 && placedAt.at(-1)!.y === 825 - COMPANION_FULL_HEIGHT);
});

test("another place chosen in Settings while the offer is up: the orb moves there and the button stays on the screen", async () => {
  shellAnswers["plugin:window|current_monitor"] = SCREEN;
  const m = mount(false, "orb", "top-right");
  await muteRead();
  deliver(EV_VOICE_HOTKEY);
  await offered("orb");
  m.spot.position = "bottom-left";
  m.quick.replace();
  await until("moved, with room for the button", () => placedAt.at(-1)?.x === 12 && placedAt.at(-1)!.y === 825 - COMPANION_FULL_HEIGHT);
});

test("another place chosen in Settings while the palette is open: the orb goes back to the new side", async () => {
  shellAnswers["plugin:window|current_monitor"] = SCREEN;
  const m = mount(false, "orb", "top-right");
  await muteRead();
  deliver(EV_VOICE_HOTKEY);
  await offered("orb");
  deliver(EV_PANEL_SHOWN);
  await until("the palette", () => document.documentElement.dataset["layout"] === undefined);
  await muteRead();
  const before = placedAt.length;
  m.spot.position = "bottom-left";
  m.quick.replace();
  await muteRead();
  await muteRead();
  expect(document.documentElement.dataset["layout"]).toBeUndefined();
  expect(placedAt).toHaveLength(before);
  m.quick.paletteHidden();
  await until("tucked left", () => placedAt.at(-1)?.x === -120);
});

test("an error text from the daemon is shown as text: its markup makes no element", async () => {
  const m = mount(true);
  await muteRead();
  m.button.click();
  await until("the session started", () => sockets.length === 1);
  const message = 'no <img class="injected" src="x"> voice';
  daemonSays({ type: "voice_error", code: "tts_failed", message });
  expect(m.label.textContent).toBe(`error: ${message}`);
  expect(m.label.childElementCount).toBe(0);
  expect(document.querySelector(".injected")).toBeNull();
  m.voice.stop();
});

test("the tray's mute state cannot be read: no way of starting voice opens a session, as the tray may say muted", async () => {
  shellAnswers["voice_muted"] = new Error("the shell did not answer");
  const m = mount(true);
  await until("the failure shown", () => m.label.textContent === "error: could not read the tray mute state");
  m.button.click();
  expect(m.voice.active).toBe(false);
  m.voice.start();
  expect(m.voice.active).toBe(false);
  m.voice.setTarget("claude_code");
  expect(m.voice.active).toBe(false);
  await muteRead();
  expect(settingsCalls).toEqual([]);
  expect(sockets).toEqual([]);
});

test("a card that comes while the palette is open goes below the orb kept on screen, as it does while the orb talks", async () => {
  const area = { position: { x: 0, y: 25 }, size: { width: 1440, height: 875 } };
  const one = { name: "one", scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 1440, height: 900 }, workArea: area };
  shellAnswers["plugin:window|current_monitor"] = one;
  const m = mount(true);
  await muteRead();
  expect(await m.quick.widgetTop()).toBeUndefined();
  deliver(EV_VOICE_HOTKEY);
  await until("the session started", () => sockets.length === 1);
  const talking = await m.quick.widgetTop();
  expect(talking).toBeGreaterThan(200);
  deliver(EV_PANEL_SHOWN);
  await until("the palette", () => !m.quick.isPill && document.documentElement.dataset["layout"] === undefined);
  expect(await m.quick.widgetTop()).toBeGreaterThan(200);
  m.voice.stop();
});
