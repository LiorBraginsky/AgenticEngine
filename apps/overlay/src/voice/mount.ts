import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import type { ReplyLang, VoiceTargetName } from "@agentic/voice-wire";
import { MicCapture } from "./mic-capture.js";
import { EV_PRESENCE, presenceFor } from "./presence.js";
import { micStateFor, type MicState } from "./mic-state.js";
import type { CaptionEvent } from "./captions.js";
import { SpeechPlayer } from "./player.js";
import type { VoiceSocketFactory } from "./voice-client.js";
import { VOICE_STATE_LABELS, VoiceController, type VoiceIndicatorState } from "./voice-controller.js";
import { createVoiceStartCheck, VOICE_DISABLED } from "./auto-enable.js";
import { EV_PANEL_SHOWN } from "./quick-voice.js";
import { noteEvent, notingCapture } from "../lifecycle/note-event.js";
import { background } from "../lifecycle/background.js";
import { MODEL_MISSING } from "./voice-missing.js";

export const VOICE_OFF_NAME = "Voice is off: turn it on in Settings";

export const EV_VOICE_MUTE = "voice-mute";

export function getReplyLang(): ReplyLang {
  return "auto";
}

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
  askBrain(text: string, onSent?: (clientSessionId: string) => void, asked?: boolean): Promise<string | undefined>;
  onStateChange?(state: VoiceIndicatorState, detail: string | undefined, active: boolean): void;
  onCaption?(ev: CaptionEvent): void;
  onLevel?(level: number): void;
  onFallback?(model: string): void;
  voiceOn?(): Promise<boolean | undefined>;
  downloadWords?(): Promise<string | undefined>;
}

export interface MountedVoice {
  readonly active: boolean;
  toggle(): void;
  start(): void;
  ask(text: string): void;
  stop(): void;
  readonly target: VoiceTargetName;
  setTarget(target: VoiceTargetName): void;
  readonly muted: boolean;
  setMuted(muted: boolean): void;
  hush(): void;
  answerSkipped(turnId: string): void;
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
      emitTo("widget", EV_PRESENCE, { type }).catch(() => {});
    }
    prevState = state;
    const mic = micStateFor(state, controller.isMuted);
    if (mic !== prevMic) {
      prevMic = mic;
      document.documentElement.dataset["voiceMic"] = mic;
      button.dataset["mic"] = mic;
    }
    label.dataset["state"] = state;
    const text =
      state === "error" && detail === VOICE_DISABLED
        ? "off: turn voice on in Settings"
        : state === "error" && detail
          ? `error: ${detail}`
          : VOICE_STATE_LABELS[state];
    label.textContent = controller.voiceTarget === "claude_code" ? `Claude Code${bridgeConnected ? "" : " (not connected)"} · ${text}` : text;
    label.title = detail ?? "";
    button.setAttribute("aria-pressed", String(isActive()));
    last = { state, detail };
    opts.onStateChange?.(state, detail, isActive());
  };
  const explainMissing = async (): Promise<void> => {
    const shown = last;
    const words = await opts.downloadWords?.();
    if (words !== undefined && last === shown) render("error", words);
  };
  const controller = new VoiceController({
    socketFactory: browserVoiceSocketFactory,
    token: opts.token,
    createCapture: () => notingCapture(new MicCapture(), (name) => noteEvent(invoke, name)),
    createPlayer: () => new SpeechPlayer(),
    askBrain: opts.askBrain,
    onState: (state, detail) => {
      render(state, detail);
      if (state === "error" && detail === MODEL_MISSING) background(explainMissing(), "voice/mount");
    },
    onCaption: (ev) => opts.onCaption?.(ev),
    onLevel: (level) => opts.onLevel?.(level),
    onFallback: (model) => opts.onFallback?.(model),
    onBridgeStatus: (st) => {
      bridgeConnected = st.connected;
      render(last.state, last.detail);
    },
  });

  let muteKnown = false;
  void invoke<boolean>("voice_muted").then(
    (muted) => {
      if (muted) controller.setMuted(true);
      muteKnown = true;
    },
    () => render("error", "could not read the tray mute state"),
  );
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
  let markRun = 0;
  const refreshMark = (): void => {
    const ask = opts.voiceOn;
    if (ask === undefined || isActive()) return;
    const mine = ++markRun;
    const done = (on: boolean | undefined): void => {
      if (mine !== markRun) return;
      markOff(on === false);
      if (on === true && last.detail === VOICE_DISABLED) render("idle");
    };
    ask().then(done, () => done(undefined));
  };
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
  window.addEventListener("keydown", (e) => {
    if (e.altKey && !e.metaKey && !e.ctrlKey && e.code === "KeyV") {
      e.preventDefault();
      toggle();
    }
  });
  background(listen(EV_PANEL_SHOWN, refreshMark), "voice/mount");
  background(listen<unknown>(EV_VOICE_MUTE, (ev) => {
    if (typeof ev.payload === "boolean") controller.setMuted(ev.payload);
  }), "voice/mount");
  render("idle");

  return {
    get active() {
      return isActive();
    },
    toggle,
    start,
    ask: (text) => controller.ask(text),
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
    answerSkipped: (turnId) => controller.answerSkipped(turnId),
  };
}
