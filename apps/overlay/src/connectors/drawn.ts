import { h } from "../settings/dom.js";
import { heldDraw } from "./held-draw.js";
import type { ConnectorStore } from "./store.js";

export interface Drawn {
  now(): void;
  stop(): void;
}

export function drawn(store: ConnectorStore, host: HTMLElement, draw: () => void, next: () => HTMLElement | null = () => null): Drawn {
  const held = heldDraw(host, () => false, now);
  function now(): void {
    held.done();
    const wasHere = host.contains(document.activeElement);
    draw();
    if (wasHere && !host.contains(document.activeElement)) next()?.focus({ preventScroll: true });
  }
  const unwatch = store.watch(() => { if (held.pressed()) held.hold(); else now(); });
  return {
    now,
    stop() {
      unwatch();
      held.stop();
    },
  };
}

export function saidLine(store: ConnectorStore): { el: HTMLElement; show(): void } {
  const el = h("p", { className: "cx-said", attrs: { role: "status" } });
  return {
    el,
    show() {
      const { text, isError } = store.said();
      if (el.textContent !== text) el.textContent = text;
      el.dataset["kind"] = isError ? "error" : "info";
    },
  };
}
