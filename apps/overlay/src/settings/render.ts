/**
 * Settings screen renderer: a pure function of (view, draft, ui) plus callbacks.
 * DOM via createElement/textContent only.
 */
import { h, section } from "./dom.js";
import { assistantSection, endpointsSection, keysSection, modelsSection } from "./sections-models.js";
import { presenceSection, proactivitySection, voiceLanguagesSection, voiceSection } from "./sections-voice.js";
import { shortcutsSection } from "./sections-shortcuts.js";
import { claudeCodeSection } from "./sections-claude-code.js";
import { lookSection, pillSection } from "./sections-appearance.js";
import type { EngineSettings, SettingsView } from "./types.js";
import type { Callbacks, ConnState, UiState } from "./ui-types.js";
import { SECTION_TAB } from "./tabs.js";

const CONN_TEXT: Record<ConnState, string> = {
  connecting: "Connecting to the engine…",
  connected: "Connected",
  unreachable: "Engine unreachable — is it running?",
  unauthorized: "🔒 The engine did not accept this app's token.",
  "no-token": "🔒 No auth token found — is the engine installed?",
};

/**
 * Problems only. A healthy connection is a dot in the sidebar footer (audit A-02), so this card
 * exists only when something needs the user's attention, and then it shows in every section.
 */
function statusSection(view: SettingsView | null, ui: UiState): HTMLElement | null {
  const children: (Node | null)[] = [];
  if (ui.conn !== "connected" && ui.conn !== "connecting") children.push(h("p", { className: `conn ${ui.conn}`, attrs: { "data-conn": ui.conn }, text: CONN_TEXT[ui.conn] }));
  if (view?.status.loadError) children.push(h("p", { className: "error", text: `Settings file problem: ${view.status.loadError}` }));
  if (view?.status.restartRequired) children.push(h("p", { className: "warn", attrs: { "data-note": "restart" }, text: "Some saved changes are not in use yet. Quit Engine from the menu bar icon and open it again." }));
  return children.length ? section("status", "Needs attention", children) : null;
}

/** Settings the environment sets win over this screen; that detail lives in Advanced. */
function envSection(view: SettingsView): HTMLElement | null {
  if (!view.status.overriddenByEnv.length) return null;
  return section("env", "Set by the environment", [
    h("p", { className: "hint", text: `These win over the settings here: ${view.status.overriddenByEnv.join(", ")}` }),
  ]);
}

/** The engine's connection state in words, for the sidebar footer. */
export function connText(conn: ConnState): string {
  return conn === "connected" ? "Engine connected" : CONN_TEXT[conn];
}

/** "Saved · Undo", "Undone", or why a change was not saved, plus the engine's issues. */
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

/** Refresh only the toast, keeping the form's DOM (and the field being typed in). */
export function updateToast(root: HTMLElement, ui: UiState, cb: Callbacks): void {
  const old = root.querySelector("[data-toast]");
  const next = toast(ui, cb);
  if (old) old.replaceWith(next);
  else root.appendChild(next);
}

export function render(root: HTMLElement, view: SettingsView | null, draft: EngineSettings | null, ui: UiState, cb: Callbacks): void {
  root.replaceChildren();
  const status = statusSection(view, ui);
  if (status) root.appendChild(status);
  if (!view || !draft) {
    root.appendChild(toast(ui, cb));
    return;
  }
  const cards = [
    shortcutsSection(draft, ui, cb),
    claudeCodeSection(draft, cb),
    keysSection(view, ui, cb),
    voiceSection(view, draft, cb),
    voiceLanguagesSection(view, draft, cb),
    presenceSection(view, draft, cb),
    pillSection(view, draft, cb),
    lookSection(view, draft, cb),
    proactivitySection(view, draft, cb),
    modelsSection(view, draft, cb),
    endpointsSection(draft, cb),
    assistantSection(view, draft, cb),
    envSection(view),
  ].filter((c): c is HTMLElement => c !== null);
  // Each card belongs to one section (tabs.ts); a problem card shows in every section.
  for (const c of cards) {
    const tab = SECTION_TAB[c.dataset["section"] ?? ""];
    if (tab) c.dataset["tab"] = tab;
  }
  root.append(...cards, toast(ui, cb));
}
