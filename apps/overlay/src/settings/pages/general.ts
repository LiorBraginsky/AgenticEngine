import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { parseHotkeyNotes } from "../../hotkeys/notes.js";
import { background } from "../../lifecycle/background.js";
import { mountAbout } from "../about.js";
import { mountReset } from "../reset.js";
import { shortcutsSection } from "../sections-shortcuts.js";
import { panelRoot, type SettingsPage } from "./page.js";

export const general: SettingsPage = {
  worksAlone: true,
  cards: (_view, draft, ui, cb) => [shortcutsSection(draft, ui, cb)],
  mount(host, ctx) {
    const about = panelRoot("about-root", "About");
    const reset = panelRoot("reset-root", "Reset Engine");
    host.append(about, reset);
    background(mountAbout(about, { version: getVersion, openAdvanced: () => ctx.open("advanced") }), "settings");
    mountReset(reset, {
      reset: () => invoke<unknown>("reset_engine"),
      clearLocal: () => localStorage.clear(),
      restart: () => invoke<unknown>("finish_reset"),
    });
    const applyHotkeys = (): void => {
      invoke<unknown>("apply_hotkeys").then((r) => ctx.controller().setHotkeyNotes(parseHotkeyNotes(r)), () => {});
    };
    let applied = false;
    return {
      onSaved: applyHotkeys,
      onLoaded: () => {
        if (!applied) applyHotkeys();
        applied = true;
      },
    };
  },
};
