import { el } from "../dom/dom.js";
import { hasOpenList } from "../dropdown/dropdown.js";
import { icon } from "../icon/icon.js";

const EDGE = 12;
const GAP = 8;
const AHEAD = 28;
const CORNER = 14;
const OPEN_MS = 120;
const LEAVE_MS = 260;
const BLUR_MS = 180;
const LINE = 40;
const SAME_SPOT = 40;

export interface TooltipPoint {
  title: string;
  text: string;
}

export interface TooltipOptions {
  about: string;
  points: readonly TooltipPoint[];
}

let uid = 0;
let closeCurrent: (() => void) | null = null;
const openers = new WeakMap<Element, (was: { pinned: boolean; pointed: boolean }) => void>();

export function tooltip(name: HTMLElement, { about, points }: TooltipOptions): HTMLElement {
  const panel = el("span", "ds-tip-panel", points.map(({ title, text }) => el("span", "ds-tip-point", [el("strong", "ds-tip-title", [title]), " ", text])));
  panel.id = `ds-tip-${++uid}`;
  panel.setAttribute("role", "tooltip");
  const topLayer = typeof panel.showPopover === "function";
  if (topLayer) panel.popover = "manual";
  const sign = el("span", "ds-tip-sign", [icon("info", 16)]);
  sign.tabIndex = 0;
  for (const [key, value] of Object.entries({ role: "button", name: `about ${about}`, "aria-label": `About ${about}`, "aria-expanded": "false", "aria-describedby": panel.id })) sign.setAttribute(key, value);
  const tip = el("span", "ds-tip", [sign, panel]);
  const line = el("span", "ds-tip-line", [name, tip]);

  let listening: AbortController | null = null;
  let pinned = false;
  let pointed = false;
  let spot = { left: 0, top: 0 };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stay = (): void => { clearTimeout(timer); timer = undefined; };
  const later = (then: () => void, ms: number): void => { stay(); timer = setTimeout(then, ms); };
  const block = (): HTMLElement => (line.closest(".ds-row, [data-tip-row]") === null ? line : line.parentElement ?? line);

  function place(): void {
    if (listening === null) return;
    if (!sign.isConnected) return handOver();
    const at = sign.getBoundingClientRect();
    if (sign.getClientRects().length === 0 || at.bottom < 0 || at.top > window.innerHeight) return close();
    spot = at;
    if (topLayer && !panel.matches(":popover-open")) panel.showPopover();
    const under = Math.max(at.bottom, block().getBoundingClientRect().bottom);
    const below = window.innerHeight - EDGE - under - GAP;
    const above = at.top - GAP - EDGE;
    const scrolled = panel.scrollTop;
    panel.style.maxHeight = "none";
    const wanted = panel.offsetHeight;
    const down = wanted <= below || below >= above;
    const height = Math.min(wanted, down ? below : above);
    const middle = (at.left + at.right) / 2;
    const left = Math.max(EDGE, Math.min(middle - AHEAD, window.innerWidth - panel.offsetWidth - EDGE));
    panel.dataset["side"] = down ? "down" : "up";
    Object.assign(panel.style, { left: `${left}px`, top: `${down ? under + GAP : at.top - GAP - height}px`, maxHeight: `${height}px` });
    panel.scrollTop = scrolled;
    panel.style.setProperty("--ds-tip-at", `${Math.max(CORNER, Math.min(middle - left, panel.offsetWidth - CORNER))}px`);
  }

  function pressed(e: KeyboardEvent): void {
    if (e.isComposing || e.defaultPrevented || hasOpenList(document.body)) return;
    if (e.key === "Escape") close();
    else if (document.activeElement === sign && panel.scrollHeight > panel.clientHeight && (e.key === "ArrowDown" || e.key === "ArrowUp")) panel.scrollTop += e.key === "ArrowDown" ? LINE : -LINE;
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  function listen(signal: AbortSignal): void {
    const inside = (target: EventTarget | null, box: HTMLElement): boolean => target instanceof Node && box.contains(target);
    const leave = (): void => { if (!pinned && timer === undefined && !sign.matches(":focus-visible")) later(close, LEAVE_MS); };
    document.addEventListener("pointerover", (e) => { if (inside(e.target, block())) stay(); else leave(); }, { signal });
    document.documentElement.addEventListener("pointerleave", leave, { signal });
    window.addEventListener("pointerdown", (e) => { if (!inside(e.target, tip)) close(); }, { capture: true, signal });
    window.addEventListener("blur", close, { signal });
    window.addEventListener("resize", place, { signal });
    window.addEventListener("scroll", (e) => { if (!inside(e.target, panel)) place(); }, { capture: true, signal });
    document.addEventListener("keydown", pressed, { capture: true, signal });
    const redraws = new window.MutationObserver(place);
    redraws.observe(document, { childList: true, subtree: true });
    const views = "IntersectionObserver" in window ? new window.IntersectionObserver((seen) => { if (seen.at(-1)?.isIntersecting === false) close(); }) : null;
    views?.observe(sign);
    signal.addEventListener("abort", () => { redraws.disconnect(); views?.disconnect(); });
  }

  function open(): void {
    stay();
    if (listening !== null || !line.isConnected) return;
    closeCurrent?.();
    closeCurrent = close;
    listening = new AbortController();
    listen(listening.signal);
    sign.setAttribute("aria-expanded", "true");
    panel.setAttribute("data-open", "");
    place();
  }

  function close(): void {
    stay();
    if (listening === null) return;
    listening.abort();
    listening = null;
    pinned = false;
    closeCurrent = null;
    sign.setAttribute("aria-expanded", "false");
    panel.removeAttribute("data-open");
    if (topLayer && panel.isConnected) panel.hidePopover();
  }

  function handOver(): void {
    const was = { pinned, pointed };
    const isLeaving = timer !== undefined;
    close();
    if (isLeaving) return;
    const redrawn = [...document.querySelectorAll(".ds-tip-sign")].filter((s) => {
      const at = s.getBoundingClientRect();
      return s.getAttribute("name") === sign.getAttribute("name") && s.getClientRects().length > 0 && Math.hypot(at.left - spot.left, at.top - spot.top) < SAME_SPOT;
    });
    if (redrawn.length === 1) openers.get(redrawn[0]!)?.(was);
  }

  openers.set(sign, (was) => {
    open();
    pinned = was.pinned && listening !== null;
    pointed = was.pointed;
  });
  sign.addEventListener("pointermove", (e) => {
    if (pointed || listening !== null || e.pointerType === "touch" || hasOpenList(document.body)) return;
    pointed = true;
    later(open, OPEN_MS);
  });
  sign.addEventListener("pointerleave", () => { pointed = false; if (listening === null) stay(); });
  sign.addEventListener("focus", (e) => { if (e.relatedTarget !== null && sign.matches(":focus-visible")) open(); });
  sign.addEventListener("blur", () => { if (!pinned) later(close, BLUR_MS); });
  sign.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    if (!e.repeat) sign.click();
  });
  sign.addEventListener("click", (e) => {
    if (e.detail > 0) pointed = true;
    if (pinned) return close();
    open();
    pinned = listening !== null;
  });
  tip.addEventListener("click", (e) => e.preventDefault());
  return line;
}
