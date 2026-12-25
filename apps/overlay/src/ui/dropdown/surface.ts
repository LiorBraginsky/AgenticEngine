const EDGE = 8;
const GAP = 5;
const MAX_HEIGHT = 360;
const MAX_WIDTH = 340;

export interface SurfaceOptions {
  root: HTMLElement;
  anchor: HTMLElement;
  panel: HTMLElement;
  scroller: HTMLElement;
  minWidth?: () => number;
  onClose?: () => void;
  onReturn?: () => void;
}

export interface Surface {
  isOpen(): boolean;
  open(): boolean;
  close(refocus?: boolean): void;
  place(): void;
}

export const composing = (e: KeyboardEvent): boolean => e.isComposing || Reflect.get(e, "keyCode") === 229;
export const focusLost = (): boolean => document.activeElement === null || document.activeElement === document.body;

let current: Surface | null = null;

export function surface({ root, anchor, panel, scroller, minWidth, onClose, onReturn }: SurfaceOptions): Surface {
  const topLayer = typeof panel.showPopover === "function";
  if (topLayer) panel.popover = "manual";
  let listening: AbortController | null = null;
  let width = 0;
  let hadBox = false;

  function place(): void {
    if (listening === null) return;
    const at = anchor.getBoundingClientRect();
    if (!root.isConnected || (hadBox && at.width === 0) || at.bottom < 0 || at.top > window.innerHeight) return close();
    hadBox ||= at.width > 0;
    if (topLayer && !panel.matches(":popover-open")) panel.showPopover();
    const scrolled = scroller.scrollTop;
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
  }

  function redrawn(): void {
    if (root.isConnected && root.contains(document.activeElement)) return;
    if (!root.isConnected || !focusLost()) return close(false);
    place();
    if (listening !== null) onReturn?.();
  }

  function listen(signal: AbortSignal): void {
    window.addEventListener("pointerdown", (e) => { if (!(e.target instanceof Node && root.contains(e.target))) close(false); }, { capture: true, signal });
    window.addEventListener("blur", () => close(), { signal });
    window.addEventListener("resize", () => { width = 0; place(); }, { signal });
    window.addEventListener("scroll", (e) => { if (!(e.target instanceof Node && panel.contains(e.target))) place(); }, { capture: true, signal });
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || composing(e)) return;
      e.preventDefault();
      e.stopPropagation();
      close();
    }, { capture: true, signal });
    root.addEventListener("focusout", (e) => { if (e.relatedTarget instanceof Node && !root.contains(e.relatedTarget)) close(false); }, { signal });
    const redraws = new window.MutationObserver(redrawn);
    redraws.observe(document, { childList: true, subtree: true });
    const boxes = "ResizeObserver" in window ? new window.ResizeObserver(place) : null;
    boxes?.observe(anchor);
    signal.addEventListener("abort", () => { redraws.disconnect(); boxes?.disconnect(); });
  }

  function open(): boolean {
    if (listening !== null || !root.isConnected) return false;
    current?.close(false);
    current = self;
    listening = new AbortController();
    listen(listening.signal);
    if (topLayer) panel.showPopover();
    panel.setAttribute("data-open", "");
    width = 0;
    hadBox = false;
    place();
    return listening !== null;
  }

  function close(refocus = true): void {
    if (listening === null) return;
    listening.abort();
    listening = null;
    if (current === self) current = null;
    if (refocus && root.contains(document.activeElement)) anchor.focus({ preventScroll: true });
    panel.removeAttribute("data-open");
    if (topLayer) panel.hidePopover();
    onClose?.();
  }

  const self: Surface = { isOpen: () => listening !== null, open, close, place };
  return self;
}
