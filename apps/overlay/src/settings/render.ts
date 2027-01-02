import { button } from "../ui/index.js";
import { h, put, section } from "./dom.js";
import { PAGE_IDS, type PageId } from "./page-list.js";
import { PAGES } from "./pages/index.js";
import type { EngineSettings, SettingsView } from "./types.js";
import type { Callbacks, ConnState, UiState } from "./ui-types.js";

const CONN_TEXT: Record<ConnState, string> = {
  connecting: "Connecting to the engine…",
  connected: "Connected",
  unreachable: "Engine unreachable — is it running?",
  unauthorized: "🔒 The engine did not accept this app's token.",
  "no-token": "🔒 No auth token found — is the engine installed?",
};

function statusSection(view: SettingsView | null, ui: UiState): HTMLElement | null {
  const children: (Node | null)[] = [];
  if (ui.conn !== "connected" && ui.conn !== "connecting") children.push(h("p", { className: `conn ${ui.conn}`, attrs: { "data-conn": ui.conn }, text: CONN_TEXT[ui.conn] }));
  if (view?.status.loadError) children.push(h("p", { className: "error", text: `Settings file problem: ${view.status.loadError}` }));
  if (view?.status.restartRequired) children.push(h("p", { className: "warn", attrs: { "data-note": "restart" }, text: "Some saved changes are not in use yet. Quit Engine from the menu bar icon and open it again." }));
  return children.length ? section("status", "Needs attention", children) : null;
}

export function connText(conn: ConnState): string {
  return conn === "connected" ? "Engine connected" : CONN_TEXT[conn];
}

function toast(ui: UiState, cb: Callbacks): HTMLElement {
  const box = h("div", { className: "st-toast", attrs: { "data-toast": "", role: "status", "aria-live": "polite" } });
  const t = ui.toast;
  if (t) {
    box.dataset["kind"] = t.kind;
    box.appendChild(h("span", { className: "st-toast-text", text: t.text }));
    if (t.more) {
      box.dataset["more"] = "";
      const about = h("span", { className: "hint", text: t.more.text, attrs: { id: "st-toast-more" } });
      box.append(about, button(t.more.label, { kind: "plain", tight: true, onClick: () => cb.more?.(), attrs: { name: "toast-more", "aria-describedby": about.id } }));
    }
    if (t.kind === "saved") box.appendChild(button("Undo", { kind: "plain", tight: true, onClick: () => cb.undo(), attrs: { name: "toast-undo", "data-action": "undo" } }));
    if (t.discard) box.appendChild(button("Discard", { kind: "danger", size: "small", onClick: () => cb.discard(), attrs: { "data-action": "discard" } }));
  }
  if (ui.issues.length && t?.own === undefined) {
    box.appendChild(h("ul", { className: "issues", attrs: { "data-issues": "" } }, ui.issues.map((i) => h("li", { text: i }))));
  }
  box.hidden = !t && !ui.issues.length;
  return box;
}

const ROOM = "data-notice-room";
const endOf = (pane: HTMLElement): number => Number.parseFloat(window.getComputedStyle(pane).paddingBottom) || 0;

function giveBack(pane: HTMLElement, isNewPage: boolean): void {
  if (!pane.hasAttribute(ROOM) || pane.querySelector("[data-toast]:not([hidden])") !== null) return;
  const room = Math.max(0, endOf(pane) - Number.parseFloat(pane.dataset["end"] ?? "0"));
  const isStill = pane.scrollTop <= Math.max(0, pane.scrollHeight - pane.clientHeight - room);
  if (isNewPage || isStill) {
    pane.removeAttribute(ROOM);
    pane.style.removeProperty("--st-notice");
  } else pane.addEventListener("scroll", () => giveBack(pane, false), { once: true });
}

function keepInSight(root: HTMLElement, notice: HTMLElement, isNewPage: boolean): void {
  const pane = root.closest<HTMLElement>("main");
  if (pane === null) return;
  if (notice.hidden) return giveBack(pane, isNewPage);
  const held = pane.hasAttribute(ROOM) ? Number.parseFloat(pane.style.getPropertyValue("--st-notice")) : -1;
  if (notice.offsetHeight <= held) return;
  if (held < 0) pane.dataset["end"] = `${endOf(pane)}`;
  pane.setAttribute(ROOM, "");
  pane.style.setProperty("--st-notice", `${notice.offsetHeight}px`);
  const active = document.activeElement;
  if (active === null || active === pane || !pane.contains(active) || notice.contains(active) || !active.matches(":focus-visible") || (active.closest("label") ?? active).matches(":hover")) return;
  const at = active.getBoundingClientRect();
  const over = notice.getBoundingClientRect();
  if (at.right > over.left && at.bottom > over.top) pane.scrollTop += at.bottom - over.top + 12;
}

export function updateToast(root: HTMLElement, ui: UiState, cb: Callbacks, isNewPage = false): void {
  const old = root.querySelector<HTMLElement>("[data-toast]");
  const now = toast(ui, cb);
  const held = old?.contains(document.activeElement) === true ? document.activeElement?.getAttribute("name") : undefined;
  const next = old ?? now;
  const size = old?.matches(":hover") === true && !now.hidden ? old.getBoundingClientRect() : undefined;
  if (old === null) root.appendChild(now);
  else {
    for (const key of ["kind", "more"]) {
      if (now.dataset[key] === undefined) delete old.dataset[key];
      else old.dataset[key] = now.dataset[key];
    }
    old.hidden = now.hidden;
    old.replaceChildren(...now.childNodes);
    old.style.minWidth = size === undefined ? "" : `${size.width}px`;
    old.style.minHeight = size === undefined ? "" : `${size.height}px`;
  }
  keepInSight(root, next, isNewPage);
  if (held === undefined) return;
  const buttons = [...next.querySelectorAll("button")];
  const button = buttons.find((b) => b.getAttribute("name") === held) ?? buttons[0];
  if (button === undefined) cb.goBack?.();
  else button.focus({ preventScroll: true });
}

export function pageHost(root: HTMLElement, id: PageId): HTMLElement {
  if (root.querySelector("[data-cards]") === null) {
    root.replaceChildren(
      h("div", { attrs: { "data-cards": "status" } }),
      ...PAGE_IDS.map((page) => h("div", { className: "st-page", attrs: { "data-tab": page } }, [h("div", { attrs: { "data-cards": page } })])),
    );
  }
  return root.querySelector<HTMLElement>(`.st-page[data-tab="${id}"]`)!;
}

export function render(root: HTMLElement, view: SettingsView | null, draft: EngineSettings | null, ui: UiState, cb: Callbacks): void {
  const show = (host: Element | null, cards: readonly (HTMLElement | null)[]): void => { if (host !== null) put(host, cards.filter((c) => c !== null)); };
  for (const id of PAGE_IDS) {
    show(pageHost(root, id).querySelector(`[data-cards="${id}"]`), view && draft ? (PAGES[id].cards?.(view, draft, ui, cb) ?? []) : []);
  }
  show(root.querySelector('[data-cards="status"]'), [statusSection(view, ui)]);
  updateToast(root, ui, cb);
}
