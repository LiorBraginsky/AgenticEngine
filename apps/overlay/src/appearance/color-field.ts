import { MAX_COLOR_DOTS, type ColorDot } from "@agentic/contracts";
import { button, el } from "../ui/ds.js";
import type { DotsControl } from "./color-presets.js";
import { dotAt, hueOf, isGray, posOf, swatch } from "./color.js";

const STEP = 0.08;
const EDGE_PX = 17;
const ARROWS: Readonly<Record<string, readonly [x: number, y: number]>> = { ArrowLeft: [-STEP, 0], ArrowRight: [STEP, 0], ArrowUp: [0, -STEP], ArrowDown: [0, STEP] };
const HUES = [[15, "pink"], [45, "red"], [90, "orange"], [120, "yellow"], [165, "green"], [215, "teal"], [280, "blue"], [330, "purple"], [361, "pink"]] as const;

export interface ColorFieldEvents {
  onPreview(dots: ColorDot[]): void;
  onCommit(dots: ColorDot[]): void;
  onCancel(): void;
}

interface Spot {
  readonly x: number;
  readonly y: number;
}

interface Drag {
  readonly pointer: number;
  readonly dot: number;
  readonly from: Spot;
  readonly pressed: Spot;
  readonly reach: Spot;
}

const within = (v: number): number => Math.max(-1, Math.min(1, v));

function spoken(dot: ColorDot): string {
  const hue = HUES.find(([below]) => dot.h < below);
  return isGray(dot) || hue === undefined ? "grey" : `${hue[1]}, ${Math.round(dot.s * 100)}%`;
}

function wheel(ratio: number): string {
  const stops: string[] = [];
  for (let angle = 0; angle <= 360; angle += 5) {
    const turn = (angle * Math.PI) / 180;
    const seen = angle === 360 ? 360 : ((Math.atan2(ratio * Math.sin(turn), Math.cos(turn)) * 180) / Math.PI + 360) % 360;
    stops.push(`oklch(var(--wc-light) 0.115 ${hueOf(angle).toFixed(1)}) ${seen.toFixed(1)}deg`);
  }
  return `radial-gradient(closest-side, var(--wc-mid), transparent), conic-gradient(${stops.join(", ")})`;
}

export function colorField({ onPreview, onCommit, onCancel }: ColorFieldEvents): DotsControl {
  let dots: readonly ColorDot[] = [];
  let moved: ColorDot[] | null = null;
  let drag: Drag | null = null;

  const handles = Array.from({ length: MAX_COLOR_DOTS }, (_, n) => {
    const handle = el("button", "wc-dot");
    handle.type = "button";
    handle.setAttribute("role", "slider");
    handle.setAttribute("aria-label", `Colour ${n + 1}, use arrow keys`);
    handle.addEventListener("keydown", (e) => step(n, e));
    handle.addEventListener("keyup", settle);
    handle.addEventListener("blur", settle);
    return handle;
  });
  const field = el("div", "wc-field", handles);
  field.dataset["noDrag"] = "";
  const remove = button("−", { onClick: () => onCommit(dots.slice(0, -1)) });
  remove.setAttribute("aria-label", "Remove a colour");
  const add = button("+", { onClick: () => onCommit([...dots, another()]) });
  add.setAttribute("aria-label", "Add a colour");

  function another(): ColorDot {
    const last = dots[dots.length - 1]!;
    return { h: (last.h + 75) % 360, s: Math.max(0.6, last.s) };
  }

  function move(n: number, x: number, y: number): void {
    moved = dots.map((dot, k) => (k === n ? dotAt(within(x), within(y)) : dot));
    onPreview(moved);
  }

  function finish(): void {
    const done = moved;
    moved = null;
    if (done) onCommit(done);
  }

  function settle(): void {
    if (!drag) finish();
  }

  function step(n: number, e: KeyboardEvent): void {
    const by = ARROWS[e.key];
    if (!by || drag || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    const { x, y } = posOf(dots[n]!);
    move(n, x + by[0], y + by[1]);
  }

  field.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || drag) return;
    const { left, top, width, height } = field.getBoundingClientRect();
    const reach = { x: width / 2 - EDGE_PX, y: height / 2 - EDGE_PX };
    const at = { x: (e.clientX - left - width / 2) / reach.x, y: (e.clientY - top - height / 2) / reach.y };
    const spots = dots.map(posOf);
    const far = spots.map(({ x, y }) => Math.hypot((x - at.x) * reach.x, (y - at.y) * reach.y));
    const held = handles.findIndex((handle) => handle === e.target);
    const dot = held >= 0 ? held : far.indexOf(Math.min(...far));
    handles[dot]!.focus({ preventScroll: true });
    field.setPointerCapture(e.pointerId);
    drag = { pointer: e.pointerId, dot, from: spots[held] ?? at, pressed: { x: e.screenX, y: e.screenY }, reach };
    if (held < 0) move(dot, at.x, at.y);
  });
  field.addEventListener("mousedown", (e) => e.preventDefault());
  field.addEventListener("pointermove", (e) => {
    if (drag?.pointer !== e.pointerId) return;
    const { dot, from, pressed, reach } = drag;
    const [right, down] = [e.screenX - pressed.x, e.screenY - pressed.y];
    if (moved || right !== 0 || down !== 0) move(dot, from.x + right / reach.x, from.y + down / reach.y);
  });
  field.addEventListener("pointerup", (e) => {
    if (drag?.pointer !== e.pointerId) return;
    drag = null;
    finish();
  });
  field.addEventListener("pointercancel", (e) => {
    if (drag?.pointer !== e.pointerId) return;
    drag = null;
    moved = null;
    onCancel();
  });
  new window.ResizeObserver(([entry]) => {
    const { width = 0, height = 0 } = entry?.contentRect ?? {};
    if (width > 2 * EDGE_PX) field.style.background = wheel((width - 2 * EDGE_PX) / (height - 2 * EDGE_PX));
  }).observe(field);

  function allow(control: HTMLButtonElement, on: boolean, other: HTMLElement): void {
    const focused = document.activeElement === control;
    control.disabled = !on;
    if (focused && !on) other.focus();
  }

  return {
    el: el("div", "wc-mix", [field, el("div", "wc-mix-foot", [el("span", undefined, ["Drag to mix. Add up to three."]), el("span", undefined, [remove, add])])]),
    show(next) {
      dots = next;
      handles.forEach((handle, n) => {
        const dot = next[n];
        if (!dot && document.activeElement === handle) handles[next.length - 1]!.focus();
        handle.hidden = !dot;
        if (!dot) return;
        const { x, y } = posOf(dot);
        handle.style.left = `calc(50% + ${x.toFixed(4)} * (50% - ${EDGE_PX}px))`;
        handle.style.top = `calc(50% + ${y.toFixed(4)} * (50% - ${EDGE_PX}px))`;
        handle.style.setProperty("--wc-fill", swatch([dot]));
        handle.setAttribute("aria-valuenow", String(Math.round(dot.s * 100)));
        handle.setAttribute("aria-valuetext", spoken(dot));
      });
      allow(remove, next.length > 1, add);
      allow(add, next.length < MAX_COLOR_DOTS, remove);
    },
  };
}
