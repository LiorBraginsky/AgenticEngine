/**
 * The voice pill's DOM (redesign v1, PRS-NEW variant B; DOM-only, no Tauri).
 *
 * Always one size (PILL_WIDTH × PILL_HEIGHT in quick-voice.ts). Top row: the orb or character,
 * then a sound wave (listening, hearing, speaking) or three thinking dots, then the end button.
 * Under it, two lines of captions (captions.ts): the newest in full colour, older ones faded and
 * scrolling up out of a top fade. When there is nothing to caption yet, or on loading, muted and
 * error, the bottom line shows the state instead.
 *
 * Built with createElement / textContent only: caption text comes from the daemon (speech) and
 * from the model (replies), never set as HTML. Styles: #voice-pill in panel.css.
 */
import { mountPresence, type PresenceHandle } from "../presence/render.js";
import type { PresencePref } from "../presence/prefs.js";
import { EMPTY_CAPTIONS, reduceCaptions, type CaptionEvent, type Captions } from "./captions.js";
import type { VoiceIndicatorState } from "./voice-controller.js";
import { pillLabel } from "./quick-voice.js";

const SVG_NS = "http://www.w3.org/2000/svg";

/** Bars in the sound wave. */
export const WAVE_BARS = 24;
/** A new bar enters the wave this often while a level is coming in (ms). */
export const WAVE_STEP_MS = 60;
const WAVE_MIN_PX = 3;
const WAVE_MAX_PX = 16;

/** The wave's bar heights in px, newest last: the history shifts left by one per step. */
export function pushWave(heights: readonly number[], level: number): number[] {
  const v = Math.min(1, Math.max(0, level));
  const h = Math.round(WAVE_MIN_PX + v * (WAVE_MAX_PX - WAVE_MIN_PX));
  return [...heights.slice(1), h];
}

export const FLAT_WAVE: readonly number[] = Array.from({ length: WAVE_BARS }, () => WAVE_MIN_PX);

/** States whose bottom line is the state itself, not the captions. */
const STATUS_STATES = new Set<VoiceIndicatorState>(["loading", "muted", "error", "idle"]);

export interface PillView {
  readonly el: HTMLElement;
  readonly presence: PresenceHandle;
  /** `detail` (from the daemon) is shown as text, never as HTML. */
  setState(state: VoiceIndicatorState, detail?: string): void;
  caption(ev: CaptionEvent): void;
  /** Live audio level 0..1 (listening or speaking), fed every animation frame while it moves. */
  setLevel(level: number, now?: number): void;
}

export function createPillView(host: HTMLElement, pref: PresencePref, onStop: () => void): PillView {
  const el = document.createElement("div");
  el.id = "voice-pill";

  const top = document.createElement("div");
  top.className = "vp-top";
  const presenceHost = document.createElement("div");
  presenceHost.className = "vp-presence";
  const presence = mountPresence(presenceHost, pref);
  // Voice-only presence draws nothing: a mic glyph stands in so the pill still says "mic on".
  const mic = svgIcon("M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3", "vp-mic");

  const wave = document.createElement("span");
  wave.className = "vp-wave";
  wave.setAttribute("aria-hidden", "true");
  const bars: HTMLElement[] = [];
  for (let i = 0; i < WAVE_BARS; i++) {
    const b = document.createElement("span");
    b.style.opacity = String(0.35 + (0.65 * i) / (WAVE_BARS - 1)); // older bars fainter
    bars.push(b);
    wave.appendChild(b);
  }
  const dots = document.createElement("span");
  dots.className = "vp-dots";
  dots.setAttribute("aria-hidden", "true");
  for (let i = 0; i < 3; i++) dots.appendChild(document.createElement("span"));

  const spacer = document.createElement("span");
  spacer.className = "vp-spacer";
  const stop = document.createElement("button");
  stop.type = "button";
  stop.className = "vp-stop";
  stop.setAttribute("aria-label", "End voice");
  stop.title = "End voice";
  stop.appendChild(svgIcon("M6 6l12 12M18 6L6 18", "vp-x"));
  stop.addEventListener("click", onStop);
  top.append(presenceHost, mic, wave, dots, spacer, stop);

  const text = document.createElement("div");
  text.className = "vp-text";
  // Screen readers get finished lines (the live partial would chatter): see renderCaptions.
  text.setAttribute("role", "log");
  text.setAttribute("aria-live", "polite");
  const status = document.createElement("span");
  status.className = "vp-status";
  text.appendChild(status);

  el.append(top, text);
  host.appendChild(el);

  let captions: Captions = EMPTY_CAPTIONS;
  let state: VoiceIndicatorState = "idle";
  let detail: string | undefined;
  const nodes = new Map<number, HTMLElement>();
  let heights: number[] = [...FLAT_WAVE];
  let lastStep = 0;

  const paintWave = (): void => {
    for (let i = 0; i < WAVE_BARS; i++) bars[i]!.style.height = `${heights[i]}px`;
  };

  const render = (): void => {
    el.dataset["state"] = state;
    // Lines: keep a node per line id, so a growing partial does not re-create its node.
    const seen = new Set<number>();
    const n = captions.lines.length;
    // The state line (when shown) is the newest line: captions above it fade one step more.
    const showStatus = STATUS_STATES.has(state) || n === 0;
    const offset = showStatus ? 1 : 0;
    captions.lines.forEach((line, i) => {
      seen.add(line.id);
      let node = nodes.get(line.id);
      if (node === undefined) {
        node = document.createElement("span");
        node.className = "vp-line";
        nodes.set(line.id, node);
      }
      node.textContent = line.text;
      node.dataset["kind"] = line.kind;
      node.dataset["age"] = String(n - 1 - i + offset); // 0 = newest
      if (line.live) node.setAttribute("aria-hidden", "true");
      else node.removeAttribute("aria-hidden");
      text.insertBefore(node, status); // keeps order; moving a node in place is a no-op
    });
    for (const [id, node] of nodes) {
      if (!seen.has(id)) {
        node.remove();
        nodes.delete(id);
      }
    }
    status.hidden = !showStatus;
    status.textContent = showStatus ? pillLabel(state, detail) : "";
  };

  paintWave();
  render();

  return {
    el,
    presence,
    setState(next, d) {
      state = next;
      detail = d;
      captions = reduceCaptions(captions, { type: "state", state: next });
      if (next !== "hearing" && next !== "speaking" && next !== "listening") {
        heights = [...FLAT_WAVE];
        paintWave();
      }
      render();
    },
    caption(ev) {
      captions = reduceCaptions(captions, ev);
      render();
    },
    setLevel(level, now = performance.now()) {
      if (now - lastStep < WAVE_STEP_MS) return;
      lastStep = now;
      heights = pushWave(heights, level);
      paintWave();
    },
  };
}

function svgIcon(d: string, cls: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", cls);
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", d);
  svg.appendChild(path);
  return svg;
}
