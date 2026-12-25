const EDGE = 8;
const GAP = 5;
const MAX_HEIGHT = 360;
const MAX_WIDTH = 340;

export interface SurfaceOptions {
  root: HTMLElement;
  anchor: HTMLElement;
  panel: HTMLElement;
  scroller: HTMLElement;
  returnTo?: HTMLElement;
  minWidth?: () => number;
  onClose?: () => void;
  onReturn?: () => void;
}

export interface Surface {
  isOpen(): boolean;
  open(): boolean;
  close(refocus?: boolean): void;
  place(): void;
  keepScroll(): void;
}

export const composing = (e: KeyboardEvent): boolean => e.isComposing || Reflect.get(e, "keyCode") === 229;
export const focusLost = (): boolean => document.activeElement === null || document.activeElement === document.body;

let current: Surface | null = null;

export function surface({ root, anchor, panel, scroller, returnTo, minWidth, onClose, onReturn }: SurfaceOptions): Surface {
  const topLayer = typeof panel.showPopover === "function";
  if (topLayer) panel.popover = "manual";
  let listening: AbortController | null = null;
  let width = 0;
  let scrolled = 0;

  const hasBox = (node: HTMLElement): boolean => node.getClientRects().length > 0;
  const keepScroll = (): void => { if (root.isConnected) scrolled = scroller.scrollTop; };

  function place(): void {
    if (listening === null || !root.isConnected) return;
    const at = anchor.getBoundingClientRect();
    if (!hasBox(anchor) || at.bottom < 0 || at.top > window.innerHeight) return close();
    if (topLayer && !panel.matches(":popover-open")) panel.showPopover();
    if (!hasBox(panel)) return close();
    const widest = Math.min(window.innerWidth - 2 * EDGE, Math.max(MAX_WIDTH, at.width));
    Object.assign(panel.style, { left: "0px", top: "0px", width: "max-content", maxWidth: `${widest}px`, maxHeight: "none" });
    width = Math.ceil(Math.min(widest, Math.max(width, panel.offsetWidth + 1, at.width, minWidth?.() ?? 0)));
    panel.style.width = `${width}px`;
    const wanted = Math.min(panel.offsetHeight, MAX_HEIGHT);
    const below = window.innerHeight - EDGE - at.bottom - GAP;
    const above = at.top - GAP - EDGE;
    const down = wanted <= below || below >= above;
    const height = Math.floor(Math.min(MAX_HEIGHT, down ? below : above));
    const top = down ? at.bottom + GAP : at.top - GAP - Math.min(wanted, height);
    const left = (at.left + at.right) / 2 > window.innerWidth / 2 ? at.right - width : at.left;
    panel.dataset["side"] = down ? "down" : "up";
    Object.assign(panel.style, {
      left: `${Math.round(Math.max(EDGE, Math.min(left, window.innerWidth - EDGE - width)))}px`,
      top: `${Math.round(top)}px`,
      maxHeight: `${height}px`,
    });
    scroller.scrollTop = scrolled;
    keepScroll();
  }

  function redrawn(changes: MutationRecord[]): void {
    const focused = root.contains(document.activeElement);
    if (!root.isConnected || !(focused || focusLost())) return close(false);
    const moved = changes.some(({ addedNodes }) => [...addedNodes].some((node) => node.contains(root)));
    if (focused && !moved) return;
    if (moved) panel.setAttribute("data-moved", "");
    place();
    if (listening !== null) onReturn?.();
  }

  function listen(signal: AbortSignal): void {
    window.addEventListener("pointerdown", (e) => { if (!(e.target instanceof Node && root.contains(e.target))) close(false); }, { capture: true, signal });
    window.addEventListener("blur", () => close(), { signal });
    window.addEventListener("resize", () => { width = 0; place(); }, { signal });
    window.addEventListener("scroll", (e) => { if (!(e.target instanceof Node && panel.contains(e.target))) place(); }, { capture: true, signal });
    document.addEventListener("keydown", (e) => {
      if (composing(e)) return e.stopPropagation();
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      close();
    }, { capture: true, signal });
    scroller.addEventListener("scroll", keepScroll, { signal });
    root.addEventListener("focusout", (e) => { if (e.relatedTarget instanceof Node && !root.contains(e.relatedTarget)) close(false); }, { signal });
    const redraws = new window.MutationObserver(redrawn);
    redraws.observe(document, { childList: true, subtree: true });
    const boxes = "ResizeObserver" in window ? new window.ResizeObserver(place) : null;
    boxes?.observe(anchor);
    const views = "IntersectionObserver" in window ? new window.IntersectionObserver((seen) => { if (seen.at(-1)?.isIntersecting === false) close(); }) : null;
    views?.observe(anchor);
    signal.addEventListener("abort", () => { redraws.disconnect(); boxes?.disconnect(); views?.disconnect(); });
  }

  function open(): boolean {
    if (listening !== null || !root.isConnected) return false;
    current?.close(false);
    current = self;
    listening = new AbortController();
    listen(listening.signal);
    panel.removeAttribute("data-moved");
    panel.setAttribute("data-open", "");
    width = 0;
    scrolled = 0;
    place();
    return listening !== null;
  }

  function close(refocus = true): void {
    if (listening === null) return;
    listening.abort();
    listening = null;
    if (current === self) current = null;
    if (refocus && (root.contains(document.activeElement) || (returnTo !== undefined && focusLost()))) (returnTo ?? anchor).focus({ preventScroll: true });
    panel.removeAttribute("data-open");
    if (topLayer) panel.hidePopover();
    onClose?.();
  }

  const self: Surface = { isOpen: () => listening !== null, open, close, place, keepScroll };
  return self;
}
