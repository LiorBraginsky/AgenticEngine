/**
 * Settings window entry point. Reads the per-install token Rust-side (read_auth_token),
 * loads GET /settings and re-loads when the window regains focus.
 * Token discipline (ADR-0013): Bearer header ONLY, never logged, never in a URL.
 * A normal, user-closed window: no auto-hide timers.
 */
import { invoke } from "@tauri-apps/api/core";
import { createSettingsController } from "./settings/controller.js";
import { render } from "./settings/render.js";
import { emit, listen } from "@tauri-apps/api/event";
import { parsePresencePref, setPresencePref } from "./presence/prefs.js";
import { EV_PRESENCE_PREF } from "./presence/events.js";
import { mountConnectorsPanel } from "./connectors/panel.js";
import { mountVoiceModelsPanel } from "./settings/voice-models-panel.js";
import { mountProviderSetup } from "./settings/provider-setup.js";
import { mountTabs } from "./settings/tabs.js";
import { parseHotkeyNotes } from "./hotkeys/notes.js";
import { EV_USAGE_SAVED } from "./onboarding/usage.js";
import { DEFAULT_USAGE } from "./settings/types.js";

/** Emitted (e.g. by onboarding's last step) to bring a section of Settings into view. */
export const EV_SETTINGS_FOCUS = "settings://focus";

const BASE_URL = "http://127.0.0.1:7777";

async function main(): Promise<void> {
  const root = document.getElementById("settings-root");
  if (root === null) return;
  const mainEl = document.querySelector("main");
  const nav = document.getElementById("settings-tabs");
  const tabs = mainEl && nav ? mountTabs(nav, mainEl, { storage: localStorage }) : null;
  const noToken = (): void =>
    render(root, null, null, { conn: "no-token", saving: false, dirty: false, issues: [], saved: false, keyNotes: {}, hotkeyNotes: {} }, {
      edit: () => undefined, save: () => undefined, revert: () => undefined, copy: () => undefined, storeKey: () => undefined,
    });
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
  const controller = createSettingsController({
    api: { fetchFn: (u, i) => fetch(u, i), baseUrl: BASE_URL, token },
    root,
    // Presence repaints live in the panel and widget (and their local copy stays in step).
    onSaved: (settings) => {
      const pref = setPresencePref(localStorage, parsePresencePref(settings.presence));
      // source:"engine": the Engine already has it, so the panel must not push it back.
      void emit(EV_PRESENCE_PREF, { ...pref, source: "engine" });
      // Main retires an older onboarding write of a different Use.
      void emit(EV_USAGE_SAVED, { usage: settings.usage ?? DEFAULT_USAGE });
      applyHotkeys();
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
    tabs?.select("general");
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
  await Promise.all([controller.load(), voiceModels?.refresh()]);
  applyHotkeys();
  window.addEventListener("focus", () => {
    void controller.load();
    void connectors?.refresh();
    void voiceModels?.refresh();
  });
}

void main();
