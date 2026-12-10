/**
 * Settings screen renderer: a pure function of (view, draft, ui) plus callbacks.
 * DOM via createElement/textContent only.
 */
import { h, section } from "./dom.js";
import { assistantSection, endpointsSection, keysSection, modelsSection } from "./sections-models.js";
import { presenceSection, proactivitySection, voiceSection } from "./sections-voice.js";
import { shortcutsSection } from "./sections-shortcuts.js";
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

function statusSection(view: SettingsView | null, ui: UiState): HTMLElement {
  const children: (Node | null)[] = [h("p", { className: `conn ${ui.conn}`, attrs: { "data-conn": ui.conn }, text: CONN_TEXT[ui.conn] })];
  if (view) {
    if (view.status.loadError) children.push(h("p", { className: "error", text: `Settings file problem: ${view.status.loadError}` }));
    if (view.status.restartRequired) children.push(h("p", { className: "warn", attrs: { "data-note": "restart" }, text: "Some saved changes are not in use yet. Quit Engine from the menu bar icon and open it again." }));
    if (view.status.overriddenByEnv.length) {
      children.push(h("p", { className: "hint", text: `Set by environment (wins over these settings): ${view.status.overriddenByEnv.join(", ")}` }));
    }
  }
  const card = section("status", "Connection status", children);
  // All fine: shown on General only. A problem or a note: on every tab.
  if (ui.conn === "connected" && children.length === 1) card.dataset["tab"] = "general";
  return card;
}

function actionsBar(ui: UiState, cb: Callbacks): HTMLElement {
  const save = h("button", { text: ui.saving ? "Saving…" : "Save", attrs: { type: "button", "data-action": "save" } });
  save.disabled = !ui.dirty || ui.saving;
  save.addEventListener("click", () => cb.save());
  const revert = h("button", { className: "secondary", text: "Revert", attrs: { type: "button", "data-action": "revert" } });
  revert.disabled = !ui.dirty || ui.saving;
  revert.addEventListener("click", () => cb.revert());
  const children: (Node | null)[] = [save, revert];
  if (ui.saved && !ui.dirty) children.push(h("span", { className: "saved", text: "Saved" }));
  if (ui.issues.length) {
    children.push(h("ul", { className: "issues", attrs: { "data-issues": "" } }, ui.issues.map((i) => h("li", { text: i }))));
  }
  return h("div", { className: "actions" }, children);
}

/** Refresh only the Save/Revert state, keeping focus in the field being typed in. */
export function updateActions(root: HTMLElement, ui: UiState): void {
  for (const b of root.querySelectorAll<HTMLButtonElement>("[data-action=save], [data-action=revert]")) {
    b.disabled = !ui.dirty || ui.saving;
  }
  if (ui.dirty) root.querySelector(".saved")?.remove();
}

export function render(root: HTMLElement, view: SettingsView | null, draft: EngineSettings | null, ui: UiState, cb: Callbacks): void {
  root.replaceChildren();
  root.appendChild(statusSection(view, ui));
  if (!view || !draft) return;
  const cards = [
    assistantSection(view, draft, cb),
    shortcutsSection(draft, ui, cb),
    modelsSection(view, draft, cb),
    endpointsSection(draft, cb),
    keysSection(view, ui, cb),
    voiceSection(view, draft, cb),
    presenceSection(view, draft, cb),
    proactivitySection(view, draft, cb),
  ];
  // Each card belongs to one tab (tabs.ts); status and Save/Revert show on every tab.
  for (const c of cards) {
    const tab = SECTION_TAB[c.dataset["section"] ?? ""];
    if (tab) c.dataset["tab"] = tab;
  }
  root.append(...cards, actionsBar(ui, cb));
}
