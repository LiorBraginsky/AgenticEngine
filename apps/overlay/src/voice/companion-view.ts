import type { WindowKind } from "@agentic/contracts";
import { mountPresence, type PresenceDeps, type PresenceHandle } from "../presence/render.js";
import type { PresencePref } from "../presence/prefs.js";
import { icon } from "../ui/ds.js";
import { DRAG_SLOP } from "../lifecycle/drag-window.js";
import { EMPTY_CAPTIONS, reduceCaptions, type CaptionEvent, type Captions } from "./captions.js";
import { bubbleText, DOUBLE_CLICK_MS, type TuckSide } from "./companion.js";
import type { VoiceIndicatorState } from "./voice-controller.js";

export interface CompanionViewOptions {
  onOrbClick(): void;
  onOrbDoubleClick?(): void;
  onMenu?(): void;
  timers?: { set(fn: () => void, ms: number): unknown; clear(id: unknown): void };
  onBubble?(shown: boolean): void;
  presenceDeps?: PresenceDeps;
}

export interface CompanionView {
  readonly el: HTMLElement;
  readonly presence: PresenceHandle;
  readonly bubble: boolean;
  setState(state: VoiceIndicatorState, detail?: string): void;
  caption(ev: CaptionEvent): void;
  setTucked(side: TuckSide | null): void;
  setWords(on: boolean): void;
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
  const micOff = icon("micOff", 18);

  el.append(orb, bubble);
  host.appendChild(el);

  const timers = opts.timers ?? {
    set: (fn: () => void, ms: number): unknown => setTimeout(fn, ms),
    clear: (id: unknown): void => clearTimeout(id as ReturnType<typeof setTimeout>),
  };
  let pendingClick: unknown;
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
      timers.clear(pendingClick);
      pendingClick = undefined;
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

  let captions: Captions = EMPTY_CAPTIONS;
  let state: VoiceIndicatorState = "idle";
  let detail: string | undefined;
  let tucked = false;
  let shown = false;
  let wordsOn = true;

  const render = (): void => {
    el.dataset["state"] = state;
    const text = tucked ? "" : bubbleText(state, detail, captions, wordsOn);
    const next = text !== "";
    words.textContent = text;
    bubble.dataset["kind"] = state === "error" ? "error" : state === "muted" ? "muted" : state === "speaking" ? "engine" : "user";
    if (state === "muted") bubble.appendChild(micOff);
    else micOff.remove();
    const last = captions.lines.at(-1);
    if (next && last?.live === true) bubble.setAttribute("aria-busy", "true");
    else bubble.removeAttribute("aria-busy");
    bubble.hidden = !next;
    if (next !== shown) {
      shown = next;
      opts.onBubble?.(next);
    }
  };
  render();

  return {
    el,
    presence,
    get bubble() {
      return shown;
    },
    setState(next, d) {
      state = next;
      detail = d;
      captions = reduceCaptions(captions, { type: "state", state: next });
      render();
    },
    caption(ev) {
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
  };
}
