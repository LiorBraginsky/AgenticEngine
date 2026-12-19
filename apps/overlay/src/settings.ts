/**
 * Settings window entry point. Reads the per-install token Rust-side (read_auth_token),
 * loads GET /settings and re-loads when the window regains focus.
 * Token discipline (ADR-0013): Bearer header ONLY, never logged, never in a URL.
 * A normal, user-closed window: no auto-hide timers.
 */
import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { fetchProactiveStatus, restoreTrigger, unmuteToday } from "./proactive/api.js";
import { createSettingsController } from "./settings/controller.js";
import { connText, render } from "./settings/render.js";
import { emit, listen } from "@tauri-apps/api/event";
import { parsePresencePref, setPresencePref } from "./presence/prefs.js";
import { EV_PRESENCE_PREF } from "./presence/events.js";
import { mountConnectorsPanel } from "./connectors/panel.js";
import { mountVoiceModelsPanel } from "./settings/voice-models-panel.js";
import { mountInstalledModels } from "./settings/installed-models.js";
import { mountProviderSetup } from "./settings/provider-setup.js";
import { mountWhoPanel } from "./settings/who-panel.js";
import { loadVoiceModels } from "./settings/api.js";
import { mountTabs, TABS } from "./settings/tabs.js";
import { mountAbout } from "./settings/about.js";
import { mountReset } from "./settings/reset.js";
import { applyTheme, status } from "./ui/ds.js";
import { EV_APPEARANCE_PREF, parseAppearance, setAppearance } from "./appearance/prefs.js";
import type { ConnState } from "./settings/ui-types.js";
import { parseHotkeyNotes } from "./hotkeys/notes.js";
import { DAEMON_HTTP_BASE } from "@agentic/contracts";

/** Emitted (e.g. by onboarding's last step) to bring a section of Settings into view. */
export const EV_SETTINGS_FOCUS = "settings://focus";

const BASE_URL = DAEMON_HTTP_BASE;

async function main(): Promise<void> {
  const root = document.getElementById("settings-root");
  if (root === null) return;
  const mainEl = document.getElementById("settings-main");
  const side = document.getElementById("settings-sidebar");
  const title = document.getElementById("settings-title");
  const tabs = mainEl && side
    ? mountTabs(side, mainEl, {
        storage: localStorage,
        onChange: (id) => { if (title) title.textContent = TABS.find((t) => t.id === id)?.label ?? ""; },
      })
    : null;
  // The connection state is a status dot at the foot of the sidebar (audit A-02).
  const showConn = (c: ConnState): void => {
    tabs?.footer.replaceChildren(status(connText(c), c === "connected" ? "ok" : c === "connecting" ? "off" : "bad"));
  };
  showConn("connecting");
  const aboutRoot = document.getElementById("about-root");
  if (aboutRoot) void mountAbout(aboutRoot, { version: getVersion });
  // Works without the daemon's token too: the shell does the reset, not the daemon.
  const resetRoot = document.getElementById("reset-root");
  if (resetRoot) mountReset(resetRoot, {
    reset: () => invoke<unknown>("reset_engine"),
    clearLocal: () => localStorage.clear(),
    restart: () => invoke<unknown>("finish_reset"),
  });
  const noToken = (): void => {
    showConn("no-token");
    render(root, null, null, { conn: "no-token", saving: false, dirty: false, issues: [], toast: null, keyNotes: {}, hotkeyNotes: {} }, {
      edit: () => undefined, undo: () => undefined, discard: () => undefined, copy: () => undefined, storeKey: () => undefined,
    });
  };
  let token: string;
  try {
    token = (await invoke<string>("read_auth_token")).trim();
  } catch {
    noToken();
    return;
  }
  if (!token) {
    noToken();
    return;
  }
  // The app shell re-reads the saved hotkeys and says which ones it could not take.
  const applyHotkeys = (): void => {
    invoke<unknown>("apply_hotkeys").then(
      (r) => controller.setHotkeyNotes(parseHotkeyNotes(r)),
      () => {/* an older shell without the command: nothing to show */},
    );
  };
  const proactiveApi = { fetchFn: (u: string, i?: RequestInit) => fetch(u, i), baseUrl: BASE_URL, token };
  const controller = createSettingsController({
    api: { fetchFn: (u, i) => fetch(u, i), baseUrl: BASE_URL, token },
    proactive: {
      status: () => fetchProactiveStatus(proactiveApi),
      unmute: () => unmuteToday(proactiveApi),
      restore: (key) => restoreTrigger(proactiveApi, key),
    },
    root,
    onConn: showConn,
    // Presence repaints live in the panel and widget (and their local copy stays in step).
    onSaved: (settings) => {
      const pref = setPresencePref(localStorage, parsePresencePref(settings.presence));
      // source:"engine": the Engine already has it, so the panel must not push it back.
      void emit(EV_PRESENCE_PREF, { ...pref, source: "engine" });
      quick?.sync(settings);
      // Appearance: this window takes the theme now; the main window re-places the pill.
      const look = setAppearance(localStorage, parseAppearance(settings.appearance));
      applyTheme(look.theme);
      void emit(EV_APPEARANCE_PREF, look);
      applyHotkeys();
      // A voice model chosen just now starts downloading in the Engine: show it.
      void voiceModels?.refresh();
    },
  });
  // Connectors (MCP servers, Phase 3a) live in Settings too; the panel owns its own DOM and
  // re-lists on focus, e.g. after an OAuth sign-in finished in the browser.
  const connectorsRoot = document.getElementById("connectors-root");
  connectorsRoot?.removeAttribute("hidden");
  const connectors = connectorsRoot
    ? mountConnectorsPanel(connectorsRoot, { api: { fetchFn: (u, i) => fetch(u, i), baseUrl: BASE_URL, token } })
    : null;
  // Quick setup ("How should Engine think?"): its own DOM; a finished setup reloads the form.
  const quickRoot = document.getElementById("quick-setup-root");
  quickRoot?.removeAttribute("hidden");
  const quick = quickRoot
    ? mountProviderSetup(quickRoot, {
        api: { fetchFn: (u, i) => fetch(u, i), baseUrl: BASE_URL, token },
        onDone: () => void controller.load(),
      })
    : null;
  const focusQuickSetup = (): void => {
    tabs?.select("model");
    quick?.reset();
    quickRoot?.scrollIntoView({ block: "start" });
  };
  if (location.hash === "#quick-setup") focusQuickSetup();
  void listen<{ section?: unknown }>(EV_SETTINGS_FOCUS, (e) => {
    if (e.payload.section === "quick-setup") focusQuickSetup();
  });
  // Voice model downloads: its own DOM, polls only while a download runs.
  const voiceModelsRoot = document.getElementById("voice-models-root");
  voiceModelsRoot?.removeAttribute("hidden");
  const voiceModels = voiceModelsRoot
    ? mountVoiceModelsPanel(voiceModelsRoot, { api: { fetchFn: (u, i) => fetch(u, i), baseUrl: BASE_URL, token } })
    : null;
  // Models on this Mac (Model tab): Engine's own (remove) and other apps' (read only).
  const installedRoot = document.getElementById("installed-models-root");
  const installed = installedRoot ? mountInstalledModels(installedRoot, { api: { fetchFn: (u, i) => fetch(u, i), baseUrl: BASE_URL, token } }) : null;
  void installed?.refresh();
  // Who answers (top of Model): what thinks, hears and speaks now, and the last turns.
  const whoRoot = document.getElementById("who-root");
  whoRoot?.removeAttribute("hidden");
  const voiceLabels = new Map<string, string>();
  const whoApi = { fetchFn: (u: string, i?: RequestInit) => fetch(u, i), baseUrl: BASE_URL, token };
  const who = whoRoot ? mountWhoPanel(whoRoot, { api: whoApi, labelFor: (id) => voiceLabels.get(id) }) : null;
  void who?.refresh(); // ids until the labels arrive; never waits on the voice-models call
  void loadVoiceModels(whoApi).then((r) => {
    if (r.kind !== "ok") return;
    for (const m of r.view.models) voiceLabels.set(m.id, m.label);
    void who?.refresh();
  });
  // After every load (first one and focus reloads) the theme and the "In use" check follow it.
  const afterLoad = (): void => {
    const d = controller.draft();
    if (!d) return;
    applyTheme(parseAppearance(d.appearance).theme);
    quick?.sync(d);
  };
  await Promise.all([controller.load(), voiceModels?.refresh()]);
  afterLoad();
  applyHotkeys();
  // Leaving the window saves a change still waiting for a pause in typing.
  window.addEventListener("blur", () => void controller.flush());
  // ⌘Z undoes the last saved change, except inside a text field (its own undo wins there).
  window.addEventListener("keydown", (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "z") return;
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
    if (controller.undo()) e.preventDefault();
  });
  window.addEventListener("focus", () => {
    void controller.load().then(afterLoad);
    void connectors?.refresh();
    void voiceModels?.refresh();
    void who?.refresh();
    void installed?.refresh();
  });
}

void main();
