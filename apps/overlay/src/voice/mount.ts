/**
 * Wires in-app voice into the panel (DOM + Tauri). Kept out of main.ts so the panel redesign
 * only has to keep two elements (a toggle button and a state label) and one call.
 */
import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import type { ReplyLang, VoiceTargetName } from "@agentic/voice-wire";
import { MicCapture } from "./mic-capture.js";
import { EV_PRESENCE, presenceFor } from "./presence.js";
import { EV_VOICE_MIC, micStateFor, type MicState } from "./mic-state.js";
import type { CaptionEvent } from "./captions.js";
import { SpeechPlayer } from "./player.js";
import type { VoiceSocketFactory } from "./voice-client.js";
import { VOICE_STATE_LABELS, VoiceController, type VoiceIndicatorState } from "./voice-controller.js";
import { createVoiceStartCheck, VOICE_DISABLED } from "./auto-enable.js";
import { EV_PANEL_SHOWN } from "./quick-voice.js";
import { noteEvent, notingCapture } from "../lifecycle/note-event.js";

/** The mic button's name while voice is off in the Engine (title and accessible name). */
export const VOICE_OFF_NAME = "Voice is off: turn it on in Settings";

/** Tauri event from the tray's "Mute microphone" check item (lib.rs); payload: boolean. */
export const EV_VOICE_MUTE = "voice-mute";

/** The reply language seam. The settings window (another thread) will supply this. */
export function getReplyLang(): ReplyLang {
  return "auto";
}

/** Browser WebSocket → VoiceSocketLike (binary frames as ArrayBuffer, set by VoiceClient). */
export const browserVoiceSocketFactory: VoiceSocketFactory = (url, protocols) => {
  const s = new WebSocket(url, protocols);
  return {
    get binaryType() {
      return s.binaryType;
    },
    set binaryType(v: string) {
      s.binaryType = v === "blob" ? "blob" : "arraybuffer";
    },
    send: (d) => s.send(d),
    close: () => s.close(),
    addEventListener: (t, cb) => s.addEventListener(t, (e) => cb(t === "close" ? { code: (e as CloseEvent).code } : { data: (e as MessageEvent).data })),
  };
};

export interface MountVoiceOptions {
  button: HTMLButtonElement;
  label: HTMLElement;
  token: string;
  askBrain(text: string, onSent?: (clientSessionId: string) => void): Promise<string | undefined>;
  /** Every voice state change, after the panel's own label is updated (the quick-voice pill). */
  onStateChange?(state: VoiceIndicatorState, detail: string | undefined, active: boolean): void;
  /** Captions of the conversation (the quick-voice pill). */
  onCaption?(ev: CaptionEvent): void;
  /**
   * The user started voice: whether it is on in the Engine (auto-enable.ts engineVoiceOn), read
   * before the session connects. Off: "voice is off" is shown and nothing connects. Never turns
   * voice on. Absent: it connects at once.
   */
  voiceOn?(): Promise<boolean | undefined>;
}

export interface MountedVoice {
  /** A session is on, or a start is being checked (auto-enable.ts). */
  readonly active: boolean;
  toggle(): void;
  /** Starts a session if none is on (the quick-voice hotkey). */
  start(): void;
  stop(): void;
  /** Who answers spoken turns: Engine's brain or the connected Claude Code session. */
  readonly target: VoiceTargetName;
  /** Switch target; switching to Claude Code also turns voice on. */
  setTarget(target: VoiceTargetName): void;
  /** The mic is closed by a mute (the tray's, its shortcut, or the companion's click). */
  readonly muted: boolean;
  /** Close or reopen the mic; a session stays on. Never starts one. */
  setMuted(muted: boolean): void;
  /** Stop the reply being spoken now; the conversation goes on. */
  hush(): void;
}

export function mountVoice(opts: MountVoiceOptions): MountedVoice {
  const { button, label } = opts;
  let prevState: VoiceIndicatorState = "idle";
  let prevMic: MicState | undefined;
  let bridgeConnected = false;
  let last: { state: VoiceIndicatorState; detail: string | undefined } = { state: "idle", detail: undefined };
  const isActive = (): boolean => controller.active || check.pending;
  const render = (state: VoiceIndicatorState, detail?: string): void => {
    for (const type of presenceFor(prevState, state)) {
      emitTo("widget", EV_PRESENCE, { type }).catch(() => {/* widget may not be up yet */});
    }
    prevState = state;
    // The mic-state seam (mic-state.ts): a root data attribute here, an event for the widget.
    const mic = micStateFor(state, controller.isMuted);
    if (mic !== prevMic) {
      prevMic = mic;
      document.documentElement.dataset["voiceMic"] = mic;
      button.dataset["mic"] = mic;
      emitTo("widget", EV_VOICE_MIC, { state: mic }).catch(() => {/* widget may not be up yet */});
    }
    label.dataset["state"] = state;
    // textContent only: `detail` comes from the daemon / an error message.
    const text =
      state === "error" && detail === VOICE_DISABLED
        ? "off: turn voice on in Settings"
        : state === "error" && detail
          ? `error: ${detail}`
          : VOICE_STATE_LABELS[state];
    // Claude Code mode (spec claude-code-voice-bridge): say where the voice goes.
    label.textContent = controller.voiceTarget === "claude_code" ? `Claude Code${bridgeConnected ? "" : " (not connected)"} · ${text}` : text;
    label.title = detail ?? "";
    button.setAttribute("aria-pressed", String(isActive()));
    last = { state, detail };
    opts.onStateChange?.(state, detail, isActive());
  };
  const controller = new VoiceController({
    socketFactory: browserVoiceSocketFactory,
    token: opts.token,
    // Whether the microphone opened is noted in the Engine's log (first-run diagnosis).
    createCapture: () => notingCapture(new MicCapture(), (name) => noteEvent(invoke, name)),
    createPlayer: () => new SpeechPlayer(),
    askBrain: opts.askBrain,
    onState: render,
    onCaption: (ev) => opts.onCaption?.(ev),
    onBridgeStatus: (st) => {
      bridgeConnected = st.connected;
      render(last.state, last.detail);
    },
  });

  // Privacy: read the tray's mute state before the mic can ever open (a webview reload must not
  // forget a checked "Mute microphone"). If the read fails, start muted-safe: stay closed.
  let muteKnown = false;
  void invoke<boolean>("voice_muted").then(
    (muted) => {
      if (muted) controller.setMuted(true);
      muteKnown = true;
    },
    () => render("error", "could not read the tray mute state"),
  );
  // The mic button shows that voice is off in the Engine (data-voice="off", panel.css), read when
  // the palette is shown and by every start. Unknown (the Engine could not be asked) is not off.
  const named = { title: button.getAttribute("title"), label: button.getAttribute("aria-label") };
  const restore = (attr: string, v: string | null): void => {
    if (v === null) button.removeAttribute(attr);
    else button.setAttribute(attr, v);
  };
  const markOff = (off: boolean): void => {
    if (off) {
      button.dataset["voice"] = "off";
      button.title = VOICE_OFF_NAME;
      button.setAttribute("aria-label", VOICE_OFF_NAME);
    } else if (button.dataset["voice"] !== undefined) {
      delete button.dataset["voice"];
      restore("title", named.title);
      restore("aria-label", named.label);
    }
  };
  // Bumped by every read and start result: an older read must not overwrite a newer answer.
  let markRun = 0;
  const refreshMark = (): void => {
    const ask = opts.voiceOn;
    if (ask === undefined || isActive()) return;
    const mine = ++markRun;
    const done = (on: boolean | undefined): void => {
      if (mine === markRun) markOff(on === false);
    };
    ask().then(done, () => done(undefined));
  };
  // Voice off in Settings: the daemon has no /voice socket, so a start asks first and, when voice
  // is off, says so instead of connecting. It never turns voice on.
  const check = createVoiceStartCheck({
    voiceOn: () => opts.voiceOn?.() ?? Promise.resolve(undefined),
    connect: () => {
      markRun += 1;
      markOff(false);
      controller.start(getReplyLang());
    },
    off: () => {
      markRun += 1;
      markOff(true);
      render("error", VOICE_DISABLED);
    },
  });
  const start = (): void => {
    if (isActive() || !muteKnown) return;
    if (opts.voiceOn === undefined) {
      controller.start(getReplyLang());
      return;
    }
    check.userStarted();
    render("loading", "connecting");
  };
  const stop = (): void => {
    check.cancel();
    controller.stop();
  };
  const toggle = (): void => {
    if (isActive()) stop();
    else start();
  };
  button.addEventListener("click", toggle);
  // Alt+V in the panel. `code`, not `key`: on macOS Option+V types "√".
  window.addEventListener("keydown", (e) => {
    if (e.altKey && !e.metaKey && !e.ctrlKey && e.code === "KeyV") {
      e.preventDefault();
      toggle();
    }
  });
  void listen(EV_PANEL_SHOWN, refreshMark);
  void listen<unknown>(EV_VOICE_MUTE, (ev) => {
    if (typeof ev.payload === "boolean") controller.setMuted(ev.payload);
  });
  render("idle");

  return {
    get active() {
      return isActive();
    },
    toggle,
    start,
    stop,
    get target() {
      return controller.voiceTarget;
    },
    setTarget: (target) => {
      controller.setTarget(target);
      if (target === "claude_code") start();
      render(last.state, last.detail);
    },
    get muted() {
      return controller.isMuted;
    },
    setMuted: (muted) => controller.setMuted(muted),
    hush: () => controller.hush(),
  };
}
