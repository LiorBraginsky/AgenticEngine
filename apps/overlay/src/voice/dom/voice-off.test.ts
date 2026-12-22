/**
 * Voice never turns itself on: the palette's mic button, Alt+V, the palette's voice command and
 * the Talk shortcut's pill, mounted as main.ts mounts them (mountVoice, mountQuickVoice), against a
 * stand-in shell (window.__TAURI_INTERNALS__) and a stand-in Engine /settings. With voice off a
 * start shows "voice is off", writes no settings and opens no socket; with voice on it opens one.
 * While voice is off the mic button carries an off mark, read when the palette is shown.
 *
 * Runs in a happy-dom window of its own (closed at the end, with the listeners and timers the
 * mounts leave on it) and puts the global WebSocket and AudioContext back afterwards.
 */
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
/** Sockets the overlay opened (the browser factory's `new WebSocket`). */
let sockets: string[];
/** Settings calls the overlay made, by method. */
let settingsCalls: string[];
let deliver: (event: string) => void;

class FakeSocket {
  binaryType = "blob";
  addEventListener(): void {}
  send(): void {}
  close(): void {}
}
/**
 * The global WebSocket while a test runs: a voice socket is recorded and faked; any other (a
 * client left reconnecting by an earlier test file) is the real one, untouched.
 */
function socketsFor(real: new (url: string, protocols?: string[]) => object) {
  return function (url: string, protocols?: string[]): object {
    if (!url.endsWith("/voice")) return new real(url, protocols);
    sockets.push(url);
    return new FakeSocket();
  };
}
class FakeAudioContext {
  state = "running";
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
  const answers: Record<string, unknown> = {
    voice_muted: true, // muted: a session opens no microphone here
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
      const a = answers[cmd];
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

/** Voice on or off in the stand-in Engine, or "down": it cannot be reached. */
type EngineVoice = boolean | "down";

/** A stand-in Engine whose GET /settings/turns says voice is `on`; every call is recorded. */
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

/** Waits for a condition the overlay reaches through promises and the shell's answers (no fixed sleep). */
async function until(what: string, ok: () => boolean): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (ok()) return;
    await new Promise<void>((r) => setTimeout(r, 0));
  }
  throw new Error(`${what}: not reached`);
}

function mount(on: EngineVoice, look: "orb" | "voice-only" = "orb") {
  const button = document.createElement("button");
  button.title = "Voice (Alt+V)"; // as main.ts names it
  button.setAttribute("aria-label", "Voice");
  const label = document.createElement("span");
  document.body.append(button, label);
  const ref: { quick?: QuickVoice } = {};
  /** The Engine's voice setting (changeable mid-test) and how many of its answers the overlay got. */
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
  /** A right click on the companion: the menu it would show, and its `pick`. */
  const openMenu = (): typeof menu => {
    const W = (win as unknown as { MouseEvent: new (t: string, i: object) => Event }).MouseEvent;
    document.querySelector("#companion")!.dispatchEvent(new W("contextmenu", { bubbles: true, cancelable: true }));
    return menu;
  };
  return { button, label, voice, quick, pillText, bubbleText, openMenu, st };
}

/**
 * mountVoice asks the shell for the tray's mute state at once and takes no start until it has the
 * answer; the stand-in shell answers at once, so one turn of the event loop has it read.
 */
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
  expect(m.voice.active).toBe(true); // the start is being checked
  await until("voice is off shown again", () => !m.voice.active && m.label.textContent === OFF_LABEL);
  expect(settingsCalls).toEqual([READ, READ]); // read per start, never written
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
  expect(m.quick.isPill).toBe(true); // closing: the error stays a moment, then the orb tucks away
  expect(m.voice.active).toBe(false);
  expect(settingsCalls).toEqual([READ]);
  expect(sockets).toEqual([]);
  // The palette hotkey ends that moment at once (and its timer with it): the window is the palette.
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
  expect(m.quick.isPill).toBe(true); // closing: the error stays a moment, then the pill hides
  expect(m.voice.active).toBe(false);
  expect(settingsCalls).toEqual([READ]);
  expect(sockets).toEqual([]);
  // The palette hotkey ends that moment at once (and its timer with it).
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
  expect(m.voice.muted).toBe(true); // the tray's mute (this shell starts muted) is untouched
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
  // This shell starts with the tray's mute on: summoning the orb did not lift it.
  expect(m.voice.muted).toBe(true);
  expect(mic()).toMatchObject({ label: "Unmute microphone", enabled: true });
  // Hidden completely: voice stops, the window is the palette's, and a mute that was set in the
  // tray is still on (only a mute made from the orb ends with its conversation).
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
  m.button.click(); // stop
  expect(m.voice.active).toBe(false);
  expect(settingsCalls).toEqual([READ]);
  expect(sockets.length).toBe(1);
});

/** The palette is shown (lib.rs "panel-shown") and the overlay has acted on the Engine's answer. */
async function showPalette(m: ReturnType<typeof mount>): Promise<void> {
  const before = m.st.answers;
  deliver(EV_PANEL_SHOWN);
  await until("the Engine answered", () => m.st.answers === before + 1);
  await new Promise<void>((r) => setTimeout(r, 0)); // the answer's own .then has run
}
const offMark = (b: HTMLButtonElement): string | undefined => b.dataset["voice"];

test("voice off: the palette shown marks the mic button off (named so for screen readers); no write, no socket", async () => {
  const m = mount(false);
  await muteRead();
  expect(offMark(m.button)).toBeUndefined(); // nothing is known before the palette is shown
  await showPalette(m);
  expect(offMark(m.button)).toBe("off");
  expect(m.button.getAttribute("aria-label")).toBe(VOICE_OFF_NAME);
  expect(m.button.title).toBe(VOICE_OFF_NAME);
  expect(m.button.getAttribute("aria-pressed")).toBe("false");
  expect(settingsCalls).toEqual([READ]);
  expect(sockets).toEqual([]);
  // A press still only says voice is off, and the mark stays.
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
  m.button.click(); // stop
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
