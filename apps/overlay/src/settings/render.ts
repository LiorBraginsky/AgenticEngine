import { h, section } from "./dom.js";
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
    if (t.kind === "saved") {
      const undo = h("button", { className: "st-toast-undo", text: "Undo", attrs: { type: "button", "data-action": "undo" } });
      undo.addEventListener("click", () => cb.undo());
      box.appendChild(undo);
    }
    if (t.discard) {
      const discard = h("button", { className: "st-toast-undo", text: "Discard", attrs: { type: "button", "data-action": "discard" } });
      discard.addEventListener("click", () => cb.discard());
      box.appendChild(discard);
    }
  }
  if (ui.issues.length) {
    box.appendChild(h("ul", { className: "issues", attrs: { "data-issues": "" } }, ui.issues.map((i) => h("li", { text: i }))));
  }
  box.hidden = !t && !ui.issues.length;
  return box;
}

export function updateToast(root: HTMLElement, ui: UiState, cb: Callbacks): void {
  const old = root.querySelector("[data-toast]");
  const next = toast(ui, cb);
  if (old) old.replaceWith(next);
  else root.appendChild(next);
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
  const put = (host: Element | null, cards: readonly (HTMLElement | null)[]): void => host?.replaceChildren(...cards.filter((c) => c !== null));
  for (const id of PAGE_IDS) {
    put(pageHost(root, id).querySelector(`[data-cards="${id}"]`), view && draft ? (PAGES[id].cards?.(view, draft, ui, cb) ?? []) : []);
  }
  put(root.querySelector('[data-cards="status"]'), [statusSection(view, ui)]);
  updateToast(root, ui, cb);
}
