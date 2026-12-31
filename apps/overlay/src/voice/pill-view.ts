import type { WindowKind } from "@agentic/contracts";
import { mountPresence, type PresenceHandle } from "../presence/render.js";
import type { PresencePref } from "../presence/prefs.js";
import { EMPTY_CAPTIONS, reduceCaptions, type CaptionEvent, type Captions } from "./captions.js";
import { createLiveWords, type LiveWords } from "./live-words.js";
import type { VoiceIndicatorState } from "./voice-controller.js";
import { pillLabel } from "./quick-voice.js";
import type { OfferSurface, VoiceOffer } from "./voice-off.js";
import { dimLine } from "../ui/index.js";

const SVG_NS = "http://www.w3.org/2000/svg";

export const WAVE_BARS = 24;
export const WAVE_STEP_MS = 60;
const WAVE_MIN_PX = 3;
const WAVE_MAX_PX = 16;

export function pushWave(heights: readonly number[], level: number): number[] {
  const v = Math.min(1, Math.max(0, level));
  const h = Math.round(WAVE_MIN_PX + v * (WAVE_MAX_PX - WAVE_MIN_PX));
  return [...heights.slice(1), h];
}

export const FLAT_WAVE: readonly number[] = Array.from({ length: WAVE_BARS }, () => WAVE_MIN_PX);

const STATUS_STATES = new Set<VoiceIndicatorState>(["loading", "muted", "error", "idle"]);

export interface PillView extends OfferSurface {
  readonly el: HTMLElement;
  readonly presence: PresenceHandle;
  setState(state: VoiceIndicatorState, detail?: string): void;
  caption(ev: CaptionEvent): void;
  setLevel(level: number, now?: number): void;
}

export function createPillView(host: HTMLElement, pref: PresencePref, onStop: () => void, onAnswer: (turnId: string) => void = () => {}): PillView {
  const el = document.createElement("div");
  el.id = "voice-pill";
  el.dataset["window"] = "pill" satisfies WindowKind;

  const top = document.createElement("div");
  top.className = "vp-top";
  const presenceHost = document.createElement("div");
  presenceHost.className = "vp-presence";
  const presence = mountPresence(presenceHost, pref);

  const wave = document.createElement("span");
  wave.className = "vp-wave";
  wave.setAttribute("aria-hidden", "true");
  const bars: HTMLElement[] = [];
  for (let i = 0; i < WAVE_BARS; i++) {
    const b = document.createElement("span");
    b.style.opacity = String(0.35 + (0.65 * i) / (WAVE_BARS - 1));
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
  top.append(presenceHost, wave, dots, spacer, stop);

  const text = document.createElement("div");
  text.className = "vp-text";
  const log = document.createElement("div");
  log.className = "vp-log";
  log.setAttribute("role", "log");
  log.setAttribute("aria-live", "polite");
  const status = document.createElement("span");
  status.className = "vp-status";
  log.appendChild(status);
  const skipped = dimLine("Answer", () => {
    if (captions.skipped !== undefined) onAnswer(captions.skipped.turnId);
  });
  text.append(log, skipped.el);

  el.append(top, text);
  host.appendChild(el);

  let captions: Captions = EMPTY_CAPTIONS;
  let state: VoiceIndicatorState = "idle";
  let detail: string | undefined;
  let offer: VoiceOffer | null = null;
  let onlySkipped = false;
  const nodes = new Map<number, { node: HTMLElement; words: LiveWords }>();
  let heights: number[] = [...FLAT_WAVE];
  let lastStep = 0;

  const paintWave = (): void => {
    for (let i = 0; i < WAVE_BARS; i++) bars[i]!.style.height = `${heights[i]}px`;
  };

  const render = (): void => {
    el.dataset["state"] = offer === null ? state : "offer";
    const seen = new Set<number>();
    const n = captions.lines.length;
    const { skipped: phrase } = captions;
    const showStatus = STATUS_STATES.has(state) || (n === 0 && phrase === undefined);
    const offset = showStatus || phrase !== undefined ? 1 : 0;
    captions.lines.forEach((line, i) => {
      seen.add(line.id);
      let entry = nodes.get(line.id);
      if (entry === undefined) {
        const span = document.createElement("span");
        span.className = "vp-line";
        entry = { node: span, words: createLiveWords(span) };
        nodes.set(line.id, entry);
      }
      const { node, words } = entry;
      if (line.kind === "user") words.set(line.text, line.draft);
      else node.textContent = line.text;
      node.dataset["kind"] = line.kind;
      node.dataset["age"] = String(n - 1 - i + offset);
      if (line.live) node.setAttribute("aria-hidden", "true");
      else node.removeAttribute("aria-hidden");
      if (node.parentNode !== log) log.insertBefore(node, status);
    });
    for (const [id, { node }] of nodes) {
      if (!seen.has(id)) {
        node.remove();
        nodes.delete(id);
      }
    }
    status.hidden = !showStatus;
    status.textContent = showStatus ? (offer?.text ?? pillLabel(state, detail)) : "";
    if (onlySkipped) status.setAttribute("aria-hidden", "true");
    else status.removeAttribute("aria-hidden");
    skipped.el.hidden = phrase === undefined;
    if (phrase !== undefined) skipped.set(phrase.text);
  };

  paintWave();
  render();

  return {
    el,
    presence,
    setState(next, d) {
      state = next;
      detail = d;
      if (STATUS_STATES.has(next)) onlySkipped = false;
      captions = reduceCaptions(captions, { type: "state", state: next });
      if (next !== "hearing" && next !== "speaking" && next !== "listening") {
        heights = [...FLAT_WAVE];
        paintWave();
      }
      render();
    },
    setOffer(next) {
      if (next?.button !== offer?.button) {
        offer?.button.remove();
        if (next !== null) top.insertBefore(next.button, stop);
      }
      offer = next;
      if (next === null) [state, detail] = ["idle", undefined];
      render();
    },
    caption(ev) {
      captions = reduceCaptions(captions, ev);
      if (ev.type !== "partial" && ev.type !== "skip_over") onlySkipped = ev.type === "skipped";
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
