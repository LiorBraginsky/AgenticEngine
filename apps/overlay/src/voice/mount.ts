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
import { createVoiceAutoEnable, VOICE_DISABLED } from "./auto-enable.js";
import { noteEvent, notingCapture } from "../lifecycle/note-event.js";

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
    addEventListener: (t, cb) => s.addEventListener(t, (e) => cb({ data: (e as MessageEvent).data })),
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
   * Voice was used while it is off in Settings: turn it on in the Engine (auto-enable.ts). True
   * once it is on. Absent: the "voice is off" error is shown as before.
   */
  enableVoice?(): Promise<boolean>;
}

export interface MountedVoice {
  /** A session is on, or voice is being turned on for one (auto-enable.ts). */
  readonly active: boolean;
  toggle(): void;
  /** Starts a session if none is on (the quick-voice hotkey). */
  start(): void;
  stop(): void;
  /** Who answers spoken turns: Engine's brain or the connected Claude Code session. */
  readonly target: VoiceTargetName;
  /** Switch target; switching to Claude Code also turns voice on. */
  setTarget(target: VoiceTargetName): void;
}

export function mountVoice(opts: MountVoiceOptions): MountedVoice {
  const { button, label } = opts;
  let prevState: VoiceIndicatorState = "idle";
  let prevMic: MicState | undefined;
  let bridgeConnected = false;
  let last: { state: VoiceIndicatorState; detail: string | undefined } = { state: "idle", detail: undefined };
  const isActive = (): boolean => controller.active || auto.pending;
  const render = (state0: VoiceIndicatorState, detail0?: string): void => {
    let state = state0;
    let detail = detail0;
    // Voice is off in Settings and the user just asked for it: turn it on and start again
    // instead of sending them to Settings. Shown as "starting" meanwhile.
    if (state === "error" && !controller.active && auto.sessionFailed(detail)) {
      state = "loading";
      detail = "connecting";
    } else if (state === "error" && controller.active && auto.armed && last.state === "loading") {
      // The daemon's message for a refusal comes just before the fatal state with its code
      // (voice_error, then voice_state error): not shown (or read out) for the moment in between.
      return;
    }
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
  const auto = createVoiceAutoEnable({
    enable: () => opts.enableVoice?.() ?? Promise.resolve(false),
    restart: () => controller.start(getReplyLang()),
    failed: () => render("error", VOICE_DISABLED),
  });
  const start = (): void => {
    if (isActive() || !muteKnown) return;
    if (opts.enableVoice !== undefined) auto.userStarted();
    controller.start(getReplyLang());
  };
  const stop = (): void => {
    auto.cancel();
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
  };
}
