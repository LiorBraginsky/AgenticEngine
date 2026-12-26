import { afterEach, beforeEach, expect, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import type { SettingsApiDeps } from "../../settings/api.js";
import { engineVoiceOn } from "../auto-enable.js";
import { mountVoice, VOICE_OFF_NAME, type MountedVoice } from "../mount.js";
import { mountQuickVoice, type QuickVoice } from "../quick-voice-mount.js";
import { EV_PANEL_SHOWN, EV_VOICE_HOTKEY } from "../quick-voice.js";
import type { CompanionMenuEntry, CompanionMenuId } from "../companion.js";

type Callback = (data: unknown) => void;
const g = globalThis as unknown as Record<string, unknown>;
const SAVED = ["window", "document", "WebSocket", "AudioContext"] as const;
let saved: Record<string, unknown> = {};
let win: GlobalWindow;
let sockets: string[];
let settingsCalls: string[];
let deliver: (event: string) => void;
let shellAnswers: Record<string, unknown>;
let daemonSays: (message: object) => void;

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
    invoke: (cmd: string, args: { event?: string; handler?: number } = {}) => {
      if (cmd === "plugin:event|listen" && args.event !== undefined && args.handler !== undefined) {
        listeners.set(args.event, [...(listeners.get(args.event) ?? []), args.handler]);
        return Promise.resolve(args.handler);
      }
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
  await win.happyDOM.close();
  for (const k of SAVED) g[k] = saved[k];
});

type EngineVoice = boolean | "down";

function engine(on: EngineVoice): SettingsApiDeps {
  return {
    baseUrl: "http://engine",
    token: "t",
    fetchFn: (u, init) => {
      settingsCalls.push(`${init?.method ?? "GET"} ${new URL(u).pathname}`);
      if (on === "down") return Promise.reject(new TypeError("connection refused"));
      const body = { whoAnswers: null, voice: { enabled: on, stt: "s", tts: {} }, recentTurns: [] };
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    },
  };
}
const READ = "GET /settings/turns";

async function until(what: string, ok: () => boolean): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (ok()) return;
    await new Promise<void>((r) => setTimeout(r, 0));
  }
  throw new Error(`${what}: not reached`);
}

function mount(on: EngineVoice, look: "orb" | "voice-only" = "orb") {
  const button = document.createElement("button");
  button.title = "Voice (Alt+V)";
  button.setAttribute("aria-label", "Voice");
  const label = document.createElement("span");
  document.body.append(button, label);
  const ref: { quick?: QuickVoice } = {};
  const st = { on, answers: 0 };
  const voice: MountedVoice = mountVoice({
    button,
    label,
    token: "t",
    askBrain: () => Promise.resolve(undefined),
    onStateChange: (state, detail, active) => ref.quick?.voiceState(state, detail, active),
    voiceOn: async () => {
      const r = await engineVoiceOn(engine(st.on));
      st.answers += 1;
      return r;
    },
  });
  const menu: { entries: CompanionMenuEntry[]; pick(id: CompanionMenuId): void } = { entries: [], pick: () => {} };
  ref.quick = mountQuickVoice({
    menu: (entries, pick) => { menu.entries = entries; menu.pick = pick; },
    voice: () => voice,
    pref: { mode: look, character: "ember" },
    onCollapsed: () => {},
    onExpanded: () => {},
    pill: () => ({ position: "top-right", custom: null, style: "captions" }),
  });
  const quick = ref.quick;
  const pillText = (): string | null | undefined => document.querySelector<HTMLElement>("#voice-pill .vp-status")?.textContent;
  const bubbleText = (): string | null | undefined => {
    const b = document.querySelector<HTMLElement>("#companion .cp-bubble");
    return b === null || b.hidden ? undefined : b.textContent;
  };
  const openMenu = (): typeof menu => {
    const W = (win as unknown as { MouseEvent: new (t: string, i: object) => Event }).MouseEvent;
    document.querySelector("#companion")!.dispatchEvent(new W("contextmenu", { bubbles: true, cancelable: true }));
    return menu;
  };
  return { button, label, voice, quick, pillText, bubbleText, openMenu, st };
}

const muteRead = (): Promise<void> => new Promise<void>((r) => setTimeout(r, 0));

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

test("voice off: the palette's voice command (Claude Code) shows that voice is off and connects nothing", async () => {
  const m = mount(false);
  await muteRead();
  m.voice.setTarget("claude_code");
  await until("voice is off shown", () => !m.voice.active && m.label.textContent === `Claude Code (not connected) · ${OFF_LABEL}`);
  expect(settingsCalls).toEqual([READ]);
  expect(sockets).toEqual([]);
});

test("voice off, look with an orb: the Talk shortcut brings the companion up, which says voice is off and opens nothing", async () => {
  const m = mount(false);
  await muteRead();
  deliver(EV_VOICE_HOTKEY);
  await until("the bubble says voice is off", () => m.bubbleText() === "Voice is off: turn it on in Settings");
  expect(document.documentElement.dataset["layout"]).toBe("companion");
  expect(m.quick.isPill).toBe(true);
  expect(m.voice.active).toBe(false);
  expect(settingsCalls).toEqual([READ]);
  expect(sockets).toEqual([]);
  deliver(EV_PANEL_SHOWN);
  await until("the palette", () => !m.quick.isPill && document.documentElement.dataset["layout"] === undefined);
  expect(sockets).toEqual([]);
});

test("voice off: the Talk shortcut brings the pill up, which says voice is off, then closes like an error", async () => {
  const m = mount(false, "voice-only");
  await muteRead();
  deliver(EV_VOICE_HOTKEY);
  await until("the pill says voice is off", () => m.pillText() === "Voice is off: turn it on in Settings");
  expect(document.documentElement.dataset["layout"]).toBe("pill");
  expect(m.quick.isPill).toBe(true);
  expect(m.voice.active).toBe(false);
  expect(settingsCalls).toEqual([READ]);
  expect(sockets).toEqual([]);
  deliver(EV_PANEL_SHOWN);
  await until("the pill gone", () => !m.quick.isPill && document.documentElement.dataset["layout"] === undefined);
});

test("voice off: the companion's menu cannot turn voice on (mute and stop are greyed, and picking mute starts nothing)", async () => {
  const m = mount(false);
  await muteRead();
  deliver(EV_VOICE_HOTKEY);
  await until("the bubble says voice is off", () => m.bubbleText() === "Voice is off: turn it on in Settings");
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
