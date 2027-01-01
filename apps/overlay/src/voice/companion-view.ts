import type { WindowKind } from "@agentic/contracts";
import { mountPresence, type PresenceDeps, type PresenceHandle } from "../presence/render.js";
import type { PresencePref } from "../presence/prefs.js";
import { dimLine, icon, iconButton } from "../ui/index.js";
import { DRAG_SLOP } from "../lifecycle/drag-window.js";
import { EMPTY_CAPTIONS, reduceCaptions, type CaptionEvent, type Captions } from "./captions.js";
import { bubbleText, DOUBLE_CLICK_MS, type TuckSide } from "./companion.js";
import { createLiveWords } from "./live-words.js";
import type { VoiceIndicatorState } from "./voice-controller.js";
import type { OfferSurface, VoiceOffer } from "./voice-off.js";

export const MIC_OFF_SHOWN_MS = 5000;

export interface CompanionViewOptions {
  onOrbClick(): void;
  onOrbDoubleClick?(): void;
  onMicOn?(): void;
  onClose?(): void;
  onAnswer?(turnId: string): void;
  onMenu?(): void;
  timers?: { set(fn: () => void, ms: number): unknown; clear(id: unknown): void };
  onBubble?(shown: boolean): void;
  presenceDeps?: PresenceDeps;
}

export interface CompanionView extends OfferSurface {
  readonly el: HTMLElement;
  readonly presence: PresenceHandle;
  readonly bubble: boolean;
  setState(state: VoiceIndicatorState, detail?: string): void;
  caption(ev: CaptionEvent): void;
  setTucked(side: TuckSide | null): void;
  setWords(on: boolean): void;
  setVisible(on: boolean): void;
}

export function createCompanionView(host: HTMLElement, pref: PresencePref, opts: CompanionViewOptions): CompanionView {
  const el = document.createElement("div");
  el.id = "companion";
  el.dataset["window"] = "pill" satisfies WindowKind;

  const orb = document.createElement("div");
  orb.className = "cp-orb";
  const presence = mountPresence(orb, pref, "xl", "idle", opts.presenceDeps);

  const bubble = document.createElement("div");
  bubble.className = "cp-bubble";
  bubble.hidden = true;
  bubble.setAttribute("role", "log");
  bubble.setAttribute("aria-live", "polite");
  const clip = document.createElement("div");
  clip.className = "cp-clip";
  const words = document.createElement("span");
  words.className = "cp-words";
  clip.appendChild(words);
  bubble.appendChild(clip);
  const micOff = document.createElement("button");
  micOff.type = "button";
  micOff.className = "cp-mic-off";
  micOff.setAttribute("aria-label", "Unmute microphone");
  micOff.title = "Unmute microphone";
  micOff.appendChild(icon("micOff", 18));

  el.append(orb, bubble);
  host.appendChild(el);

  const timers = opts.timers ?? {
    set: (fn: () => void, ms: number): unknown => setTimeout(fn, ms),
    clear: (id: unknown): void => clearTimeout(id as ReturnType<typeof setTimeout>),
  };
  let pendingClick: unknown;
  const dropPendingClick = (): void => {
    if (pendingClick !== undefined) timers.clear(pendingClick);
    pendingClick = undefined;
  };
  micOff.addEventListener("click", () => {
    dropPendingClick();
    opts.onMicOn?.();
  });
  const close = iconButton("x", "Close", {
    size: "small",
    className: "cp-dismiss",
    onClick: () => {
      dropPendingClick();
      opts.onClose?.();
    },
  });
  const skipped = dimLine("Answer", () => {
    dropPendingClick();
    if (captions.skipped === undefined) return;
    answering = true;
    opts.onAnswer?.(captions.skipped.turnId);
  });
  const skippedLine = document.createElement("div");
  skippedLine.className = "cp-skipped";
  skippedLine.appendChild(skipped.el);
  let press: { x: number; y: number } | null = null;
  el.addEventListener("pointerdown", (e) => {
    const onOrb = e.button === 0 && e.target instanceof Node && orb.contains(e.target);
    press = onOrb ? { x: e.screenX, y: e.screenY } : null;
  });
  el.addEventListener("click", (e) => {
    const p = press;
    press = null;
    if (p === null || Math.hypot(e.screenX - p.x, e.screenY - p.y) >= DRAG_SLOP) return;
    if (pendingClick !== undefined) {
      dropPendingClick();
      opts.onOrbDoubleClick?.();
      return;
    }
    pendingClick = timers.set(() => {
      pendingClick = undefined;
      opts.onOrbClick();
    }, DOUBLE_CLICK_MS);
  });
  el.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    opts.onMenu?.();
  });

  const live = createLiveWords(words);
  let liveId: number | undefined;
  let captions: Captions = EMPTY_CAPTIONS;
  let state: VoiceIndicatorState = "idle";
  let detail: string | undefined;
  let offer: VoiceOffer | null = null;
  let action: HTMLElement | null = null;
  let tucked = false;
  let shown = false;
  let micOffTimer: unknown;
  let micOffOver = false;
  let visible = true;

  const countMicOff = (): void => {
    const onScreen = state === "muted" && visible && !tucked && !micOffOver;
    if (onScreen === (micOffTimer !== undefined)) return;
    if (!onScreen) {
      timers.clear(micOffTimer);
      micOffTimer = undefined;
      return;
    }
    micOffTimer = timers.set(() => {
      micOffTimer = undefined;
      micOffOver = true;
      render();
    }, MIC_OFF_SHOWN_MS);
  };
  let wordsOn = true;
  let answering = false;

  const render = (): void => {
    el.dataset["state"] = state;
    const text = tucked || (state === "muted" && micOffOver) ? "" : (offer?.text ?? bubbleText(answering ? "thinking" : state, detail, captions, wordsOn));
    const phrase = tucked || offer !== null || !wordsOn ? undefined : captions.skipped;
    const next = text !== "" || phrase !== undefined;
    bubble.setAttribute("aria-live", phrase === undefined ? "polite" : "off");
    if (phrase !== undefined) skipped.set(phrase.text);
    bubble.dataset["kind"] = offer !== null ? "offer" : state === "error" ? "error" : state === "muted" ? "muted" : state === "speaking" ? "engine" : "user";
    const wanted = !next ? null : state === "muted" ? micOff : (offer?.button ?? (phrase === undefined ? null : skippedLine));
    if (wanted !== action) {
      action?.remove();
      if (wanted !== null) bubble.appendChild(wanted);
      action = wanted;
      if (wanted !== null && wanted === offer?.button) bubble.appendChild(close);
      else close.remove();
    }
    const last = captions.lines.at(-1);
    if (last?.kind === "user" && last.text === text) {
      if (last.id !== liveId) live.set("");
      liveId = last.id;
      live.set(text, last.draft);
    } else {
      liveId = undefined;
      words.textContent = text;
    }
    if (next && last?.live === true) bubble.setAttribute("aria-busy", "true");
    else bubble.removeAttribute("aria-busy");
    bubble.hidden = !next;
    if (next !== shown) {
      shown = next;
      opts.onBubble?.(next);
    }
    countMicOff();
  };
  render();

  return {
    el,
    presence,
    get bubble() {
      return shown;
    },
    setState(next, d) {
      if (next !== "muted") micOffOver = false;
      answering = false;
      state = next;
      detail = d;
      captions = reduceCaptions(captions, { type: "state", state: next });
      render();
    },
    setOffer(next) {
      offer = next;
      if (next === null) [state, detail] = ["idle", undefined];
      render();
    },
    caption(ev) {
      if (ev.type !== "user") answering = false;
      captions = reduceCaptions(captions, ev);
      render();
    },
    setTucked(side) {
      tucked = side !== null;
      if (side === null) delete el.dataset["tucked"];
      else el.dataset["tucked"] = side;
      render();
    },
    setWords(on) {
      wordsOn = on;
      render();
    },
    setVisible(on) {
      visible = on;
      el.hidden = !on;
      countMicOff();
    },
  };
}
