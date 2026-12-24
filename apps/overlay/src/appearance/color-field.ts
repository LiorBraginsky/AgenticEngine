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

interface Drag {
  readonly pointer: number;
  readonly dot: number;
  readonly grabbed: { readonly x: number; readonly y: number };
  at: { readonly x: number; readonly y: number };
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

  function area(): { midX: number; midY: number; reachX: number; reachY: number } {
    const { left, top, width, height } = field.getBoundingClientRect();
    return { midX: left + width / 2, midY: top + height / 2, reachX: width / 2 - EDGE_PX, reachY: height / 2 - EDGE_PX };
  }

  function follow(drag: Drag, e: PointerEvent): void {
    const { midX, midY, reachX, reachY } = area();
    drag.at = { x: e.clientX, y: e.clientY };
    move(drag.dot, (e.clientX + drag.grabbed.x - midX) / reachX, (e.clientY + drag.grabbed.y - midY) / reachY);
  }

  field.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || drag) return;
    const { midX, midY, reachX, reachY } = area();
    const away = dots.map(posOf).map(({ x, y }) => ({ x: midX + x * reachX - e.clientX, y: midY + y * reachY - e.clientY }));
    const far = away.map(({ x, y }) => Math.hypot(x, y));
    const held = handles.findIndex((handle) => handle === e.target);
    const dot = held >= 0 ? held : far.indexOf(Math.min(...far));
    handles[dot]!.focus({ preventScroll: true });
    field.setPointerCapture(e.pointerId);
    drag = { pointer: e.pointerId, dot, grabbed: away[held] ?? { x: 0, y: 0 }, at: { x: e.clientX, y: e.clientY } };
    if (held < 0) follow(drag, e);
  });
  field.addEventListener("mousedown", (e) => e.preventDefault());
  field.addEventListener("pointermove", (e) => {
    if (drag?.pointer === e.pointerId && (drag.at.x !== e.clientX || drag.at.y !== e.clientY)) follow(drag, e);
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
