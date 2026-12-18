/**
 * The companion's DOM (companion.ts; DOM-only, no Tauri): a large orb and, under it, a bubble with
 * the words of whoever is talking. Nothing else: no wave, no dots, no buttons.
 *
 * Built with createElement / textContent only: the bubble's text comes from the daemon (speech)
 * and from the model (replies), never set as HTML. Styles: #companion in panel.css.
 */
import { mountPresence, type PresenceDeps, type PresenceHandle } from "../presence/render.js";
import type { PresencePref } from "../presence/prefs.js";
import { DRAG_SLOP } from "../lifecycle/drag-window.js";
import { EMPTY_CAPTIONS, reduceCaptions, type CaptionEvent, type Captions } from "./captions.js";
import { bubbleText, DOUBLE_CLICK_MS, type TuckSide } from "./companion.js";
import type { VoiceIndicatorState } from "./voice-controller.js";

export interface CompanionViewOptions {
  /** One click on the orb (a press that became a drag is not a click), once no second one followed. */
  onOrbClick(): void;
  /** Two quick clicks on the orb. */
  onOrbDoubleClick?(): void;
  /** A right click (or Control-click) anywhere on the companion. */
  onMenu?(): void;
  /** Timer seam (tests pass a manual clock). */
  timers?: { set(fn: () => void, ms: number): unknown; clear(id: unknown): void };
  /** The bubble appeared or went away: the window makes room for it, or gives the room back. */
  onBubble?(shown: boolean): void;
  presenceDeps?: PresenceDeps;
}

export interface CompanionView {
  readonly el: HTMLElement;
  readonly presence: PresenceHandle;
  /** The bubble is on screen. */
  readonly bubble: boolean;
  /** `detail` (from the daemon) is shown as text, never as HTML. */
  setState(state: VoiceIndicatorState, detail?: string): void;
  caption(ev: CaptionEvent): void;
  /** Half behind the screen edge: dimmed, no bubble. `side` is the edge it is tucked behind. */
  setTucked(side: TuckSide | null): void;
  /** "Show text in bubble": off leaves only the state lines (muted, loading, errors). */
  setWords(on: boolean): void;
}

export function createCompanionView(host: HTMLElement, pref: PresencePref, opts: CompanionViewOptions): CompanionView {
  const el = document.createElement("div");
  el.id = "companion";

  const orb = document.createElement("div");
  orb.className = "cp-orb";
  const presence = mountPresence(orb, pref, "xl", "idle", opts.presenceDeps);

  const bubble = document.createElement("div");
  bubble.className = "cp-bubble";
  bubble.hidden = true;
  // Screen readers get the bubble's finished text; a growing phrase would chatter (aria-busy).
  bubble.setAttribute("role", "log");
  bubble.setAttribute("aria-live", "polite");
  // Three lines at most: a longer phrase keeps its newest words in view (cut at the top by CSS).
  const clip = document.createElement("div");
  clip.className = "cp-clip";
  const words = document.createElement("span");
  words.className = "cp-words";
  clip.appendChild(words);
  bubble.appendChild(clip);

  el.append(orb, bubble);
  host.appendChild(el);

  const timers = opts.timers ?? {
    set: (fn: () => void, ms: number): unknown => setTimeout(fn, ms),
    clear: (id: unknown): void => clearTimeout(id as ReturnType<typeof setTimeout>),
  };
  let pendingClick: unknown;
  // A click on the orb, unless the press moved far enough to be a drag of the window. Heard on the
  // root: a dragged window captures the pointer there (drag-window.ts), and the click follows it.
  let press: { x: number; y: number } | null = null;
  el.addEventListener("pointerdown", (e) => {
    const onOrb = e.button === 0 && e.target instanceof Node && orb.contains(e.target);
    press = onOrb ? { x: e.screenX, y: e.screenY } : null;
  });
  el.addEventListener("click", (e) => {
    const p = press;
    press = null;
    if (p === null || Math.hypot(e.screenX - p.x, e.screenY - p.y) >= DRAG_SLOP) return;
    // A single click waits to see that it is not the first half of a double click.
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
    e.preventDefault(); // never the WebView's own menu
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
    bubble.dataset["kind"] = state === "error" ? "error" : state === "speaking" ? "engine" : "user";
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
