import { icon, type IconName } from "../../ui/ds.js";
import { h } from "../dom.js";
import type { Screen } from "./live.js";

export interface MenuItem {
  id: string;
  title: string;
  note?: HTMLElement | string;
  mark?: string;
  lead?: IconName;
  on?: boolean;
  aside?: HTMLElement | null;
  pick(): void;
}

export interface TileOptions {
  key: string;
  label: string;
  title: string;
  lead: IconName;
  state: readonly (Node | null)[];
  menu(): HTMLElement;
  onOpen?(): void;
}

const focusable = (box: HTMLElement): HTMLElement[] => [...box.querySelectorAll<HTMLElement>("button:not(:disabled), input")];

function onKeys(s: Screen, key: string, box: HTMLElement, e: KeyboardEvent): void {
  if (e.key === "Escape") {
    s.set({ open: null }, `menu ${key}`);
    e.preventDefault();
    e.stopPropagation();
    return;
  }
  const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
  if (step === 0) return;
  const all = focusable(box);
  const at = all.findIndex((b) => b === document.activeElement);
  all[(at + step + all.length) % all.length]?.focus();
  e.preventDefault();
  e.stopPropagation();
}

export function menuItem(item: MenuItem): HTMLElement {
  const note = item.note === "" ? null : typeof item.note === "string" ? h("span", { className: "v-item-note", text: item.note }) : (item.note ?? null);
  const attrs = { type: "button", name: `pick ${item.id}`, "data-pick": item.id, ...(item.on === undefined ? {} : { "aria-pressed": String(item.on) }) };
  const b = h("button", { className: "v-item", attrs }, [
    h("span", { className: "v-lead" }, [item.lead === undefined ? null : icon(item.lead, 18)]),
    h("span", { className: "v-item-text" }, [h("span", { className: "v-item-title", text: item.title }), note]),
    item.mark === undefined ? null : h("span", { className: "v-item-mark", text: item.mark }),
  ]);
  b.addEventListener("click", item.pick);
  return item.aside === undefined || item.aside === null ? b : h("div", { className: "v-item-row" }, [b, item.aside]);
}

export function popover(s: Screen, key: string, label: string, children: (Node | null)[]): HTMLElement {
  const box = h("div", { className: "v-pop", attrs: { "data-popover": key, role: "group", "aria-label": label } }, children);
  box.addEventListener("keydown", (e) => onKeys(s, key, box, e));
  return box;
}

export function opener(s: Screen, key: string, button: HTMLButtonElement, focus: (box: HTMLElement) => HTMLElement | null, menu: () => HTMLElement, onOpen?: () => void): HTMLElement {
  const open = s.ui.open === key;
  button.name = `menu ${key}`;
  button.setAttribute("aria-haspopup", "true");
  button.setAttribute("aria-expanded", String(open));
  const box = h("span", { className: "v-menu", attrs: { "data-menu": key } }, [button, open ? menu() : null]);
  button.addEventListener("click", () => {
    if (button.getAttribute("aria-expanded") === "true") return s.set({ open: null }, button.name);
    onOpen?.();
    s.set({ open: key });
    const shown = [...document.querySelectorAll<HTMLElement>("[data-popover]")].find((p) => p.dataset["popover"] === key);
    if (shown === undefined) return;
    focus(shown)?.focus({ preventScroll: true });
    shown.scrollIntoView({ block: "nearest" });
  });
  return box;
}

export const firstChoice = (box: HTMLElement): HTMLElement | null => box.querySelector<HTMLElement>("[aria-pressed=true]") ?? box.querySelector<HTMLElement>("button");

export function tile(s: Screen, o: TileOptions): HTMLElement {
  const button = h("button", { className: "v-tile-pick", attrs: { type: "button", "aria-label": `${o.label}: ${o.title}. Change` } }, [
    h("span", { className: "v-lead" }, [icon(o.lead, 18)]),
    h("span", { className: "v-item-title", text: o.title }),
    icon("down", 14),
  ]);
  const first = (box: HTMLElement): HTMLElement | null => box.querySelector<HTMLElement>("input") ?? firstChoice(box);
  return h("div", { className: "v-tile", attrs: { "data-tile": o.key } }, [opener(s, o.key, button, first, o.menu, o.onOpen), h("div", { className: "v-tile-state" }, [...o.state])]);
}
