import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { fetchProactiveStatus, restoreTrigger, unmuteToday } from "./proactive/api.js";
import { createSettingsController } from "./settings/controller.js";
import { connText, render } from "./settings/render.js";
import { emit, listen } from "@tauri-apps/api/event";
import { parsePresencePref, setPresencePref } from "./presence/prefs.js";
import { EV_PRESENCE_PREF } from "./presence/events.js";
import { mountConnectorsPanel } from "./connectors/panel.js";
import { mountVoiceModelsPanel, type VoiceModelsPanel } from "./settings/voice-models-panel.js";
import { createFallbackSlots } from "./voice/fallback.js";
import { mountInstalledModels } from "./settings/installed-models.js";
import { mountMyModels } from "./settings/my-models-panel.js";
import { mountProviderSetup } from "./settings/provider-setup.js";
import { createTasksAwake } from "./settings/tasks-awake.js";
import { mountTasksMode } from "./settings/tasks-mode.js";
import { mountWhoPanel } from "./settings/who-panel.js";
import { loadVoiceModels } from "./settings/api.js";
import { mountTabs, TABS } from "./settings/tabs.js";
import { mountUsagePanel } from "./settings/usage-panel.js";
import { mountAbout } from "./settings/about.js";
import { mountReset } from "./settings/reset.js";
import { mountRulesPanel } from "./rules/settings-panel.js";
import { mountColorPicker } from "./settings/color-picker.js";
import { applyTheme, status } from "./ui/ds.js";
import { followAppearance, paintWindows } from "./appearance/look.js";
import { EV_APPEARANCE_PREF, getAppearance, parseAppearance, setAppearance, type AppearancePref } from "./appearance/prefs.js";
import type { ConnState } from "./settings/ui-types.js";
import { parseHotkeyNotes } from "./hotkeys/notes.js";
import { DAEMON_HTTP_BASE } from "@agentic/contracts";
import { background, noteBackgroundFailures } from "./lifecycle/background.js";
import { noteEvent } from "./lifecycle/note-event.js";

noteBackgroundFailures(() => noteEvent(invoke, "background-failed"));

export const EV_SETTINGS_FOCUS = "settings://focus";

const BASE_URL = DAEMON_HTTP_BASE;

async function main(): Promise<void> {
  let editingColor = (): boolean => false;
  const showLook = ({ theme, color }: AppearancePref): void => {
    applyTheme(theme);
    if (!editingColor()) paintWindows(color);
  };
  followAppearance(showLook);
  const root = document.getElementById("settings-root");
  if (root === null) return;
  const mainEl = document.getElementById("settings-main");
  const side = document.getElementById("settings-sidebar");
  const title = document.getElementById("settings-title");
  let usage: ReturnType<typeof mountUsagePanel> | undefined;
  const tabs = mainEl && side
    ? mountTabs(side, mainEl, {
        storage: localStorage,
        onChange: (id) => {
          if (title) title.textContent = TABS.find((t) => t.id === id)?.label ?? "";
          if (id === "usage") background(usage?.refresh(), "settings");
        },
      })
    : null;
  const showConn = (c: ConnState): void => {
    tabs?.footer.replaceChildren(status(connText(c), c === "connected" ? "ok" : c === "connecting" ? "off" : "bad"));
  };
  showConn("connecting");
  const aboutRoot = document.getElementById("about-root");
  if (aboutRoot) background(mountAbout(aboutRoot, { version: getVersion }), "settings");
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
  const applyHotkeys = (): void => {
    invoke<unknown>("apply_hotkeys").then(
      (r) => controller.setHotkeyNotes(parseHotkeyNotes(r)),
      () => {},
    );
  };
  const proactiveApi = { fetchFn: (u: string, i?: RequestInit) => fetch(u, i), baseUrl: BASE_URL, token };
  let voiceModels: VoiceModelsPanel | null = null;
  const fallbacks = createFallbackSlots((model) => background(voiceModels?.download(model), "settings"));
  const controller = createSettingsController({
    voiceFallback: (lang) => fallbacks.slot(lang),
    api: { fetchFn: (u, i) => fetch(u, i), baseUrl: BASE_URL, token },
    proactive: {
      status: () => fetchProactiveStatus(proactiveApi),
      unmute: () => unmuteToday(proactiveApi),
      restore: (key) => restoreTrigger(proactiveApi, key),
    },
    root,
    onConn: showConn,
    onDraft: (draft) => {
      colorRoot?.removeAttribute("hidden");
      colors?.show(parseAppearance(draft.appearance).color);
    },
    onSaved: (settings) => {
      const pref = setPresencePref(localStorage, parsePresencePref(settings.presence));
      background(emit(EV_PRESENCE_PREF, { ...pref, source: "engine" }), "settings");
      quick?.sync(settings);
      const look = setAppearance(localStorage, parseAppearance(settings.appearance));
      showLook(look);
      background(emit(EV_APPEARANCE_PREF, look), "settings");
      applyHotkeys();
      background(voiceModels?.refresh(), "settings");
      refreshModels();
    },
  });
  const colorRoot = document.getElementById("color-root");
  const colors = colorRoot
    ? mountColorPicker(colorRoot, {
        value: getAppearance(localStorage).color,
        onPreview: paintWindows,
        onCommit: (color) => controller.edit((d) => { d.appearance = { ...parseAppearance(d.appearance), color }; }),
      })
    : null;
  editingColor = () => colors?.busy() === true || controller.unsaved();
  const connectorsRoot = document.getElementById("connectors-root");
  connectorsRoot?.removeAttribute("hidden");
  const connectors = connectorsRoot
    ? mountConnectorsPanel(connectorsRoot, { api: { fetchFn: (u, i) => fetch(u, i), baseUrl: BASE_URL, token } })
    : null;
  const quickRoot = document.getElementById("quick-setup-root");
  const quick = quickRoot
    ? mountProviderSetup(quickRoot, {
        api: { fetchFn: (u, i) => fetch(u, i), baseUrl: BASE_URL, token },
        onDone: () => {
          background(controller.load(), "settings");
          refreshModels();
        },
      })
    : null;
  const focusQuickSetup = (): void => {
    tabs?.select("model");
    quickRoot?.removeAttribute("hidden");
    quick?.reset();
    quickRoot?.scrollIntoView({ block: "start" });
  };
  const modelsRoot = document.getElementById("my-models-root");
  const models = modelsRoot
    ? mountMyModels(modelsRoot, {
        api: { fetchFn: (u, i) => fetch(u, i), baseUrl: BASE_URL, token },
        onSaved: () => {
          quick?.refresh();
          background(controller.load(), "settings");
        },
        onConnect: focusQuickSetup,
      })
    : null;
  const refreshModels = (): void => {
    background(models?.refresh().then(() => {
      if (models.empty()) quickRoot?.removeAttribute("hidden");
    }), "settings");
  };
  refreshModels();
  if (location.hash === "#quick-setup") focusQuickSetup();
  background(listen<{ section?: unknown }>(EV_SETTINGS_FOCUS, (e) => {
    if (e.payload.section === "quick-setup") focusQuickSetup();
  }), "settings");
  const voiceModelsRoot = document.getElementById("voice-models-root");
  voiceModelsRoot?.removeAttribute("hidden");
  voiceModels = voiceModelsRoot
    ? mountVoiceModelsPanel(voiceModelsRoot, { api: { fetchFn: (u, i) => fetch(u, i), baseUrl: BASE_URL, token }, onView: (view) => fallbacks.update(view) })
    : null;
  const installedRoot = document.getElementById("installed-models-root");
  const installed = installedRoot ? mountInstalledModels(installedRoot, { api: { fetchFn: (u, i) => fetch(u, i), baseUrl: BASE_URL, token } }) : null;
  background(installed?.refresh(), "settings");
  const tasksRoot = document.getElementById("tasks-root");
  const tasksApi = { fetchFn: (u: string, i?: RequestInit) => fetch(u, i), baseUrl: BASE_URL, token };
  const tasksAwake = createTasksAwake(tasksApi);
  const tasksMode = tasksRoot ? mountTasksMode(tasksRoot, tasksApi, [tasksAwake.element]) : null;
  background(tasksMode?.refresh(), "settings");
  background(tasksAwake.refresh(), "settings");
  const whoRoot = document.getElementById("who-root");
  whoRoot?.removeAttribute("hidden");
  const voiceLabels = new Map<string, string>();
  const whoApi = { fetchFn: (u: string, i?: RequestInit) => fetch(u, i), baseUrl: BASE_URL, token };
  const who = whoRoot ? mountWhoPanel(whoRoot, { api: whoApi, labelFor: (id) => voiceLabels.get(id) }) : null;
  background(who?.refresh(), "settings");
  background(loadVoiceModels(whoApi).then((r) => {
    if (r.kind !== "ok") return;
    for (const m of r.view.models) voiceLabels.set(m.id, m.label);
    background(who?.refresh(), "settings");
  }), "settings");
  const rulesRoot = document.getElementById("rules-root");
  const rules = rulesRoot ? mountRulesPanel(rulesRoot, whoApi) : null;
  background(rules?.refresh(), "settings");
  const usageRoot = document.getElementById("usage-root");
  const usagePeriod = document.getElementById("usage-period");
  if (usageRoot && usagePeriod) usage = mountUsagePanel(usageRoot, { api: whoApi, period: usagePeriod });
  const refreshUsage = (): void => { if (tabs?.current() === "usage") background(usage?.refresh(), "settings"); };
  refreshUsage();
  const afterLoad = (): void => {
    const d = controller.draft();
    if (!d) return;
    applyTheme(parseAppearance(d.appearance).theme);
    quick?.sync(d);
  };
  await Promise.all([controller.load(), voiceModels?.refresh()]);
  afterLoad();
  applyHotkeys();
  window.addEventListener("blur", () => background(controller.flush(), "settings"));
  window.addEventListener("keydown", (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "z") return;
    const t = e.target as HTMLElement | null;
    if (t && (t.matches("input:not([type=range], [type=radio], [type=checkbox]), textarea") || t.isContentEditable)) return;
    if (controller.undo()) e.preventDefault();
  });
  window.addEventListener("focus", () => {
    background(controller.load().then(afterLoad), "settings");
    refreshModels();
    background(connectors?.refresh(), "settings");
    background(voiceModels?.refresh(), "settings");
    background(who?.refresh(), "settings");
    background(installed?.refresh(), "settings");
    background(tasksMode?.refresh(), "settings");
    background(tasksAwake.refresh(), "settings");
    background(rules?.refresh(), "settings");
    refreshUsage();
  });
}

background(main(), "settings");
