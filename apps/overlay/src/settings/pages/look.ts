import { emit } from "@tauri-apps/api/event";
import { followAppearance, paintWindows } from "../../appearance/look.js";
import { EV_APPEARANCE_PREF, getAppearance, parseAppearance, setAppearance, type AppearancePref } from "../../appearance/prefs.js";
import { background } from "../../lifecycle/background.js";
import { EV_PRESENCE_PREF } from "../../presence/events.js";
import { parsePresencePref, setPresencePref } from "../../presence/prefs.js";
import { applyTheme } from "../../ui/ds.js";
import { mountColorPicker } from "../color-picker.js";
import { lookSection, pillSection } from "../sections-appearance.js";
import { presenceSection } from "../sections-voice.js";
import { panelRoot, type SettingsPage } from "./page.js";

export const look: SettingsPage = {
  worksAlone: true,
  cards: (view, draft, _ui, cb) => [lookSection(view, draft, cb), presenceSection(view, draft, cb), pillSection(view, draft, cb)],
  mount(host, ctx) {
    const root = panelRoot("color-root", "Window colour");
    root.hidden = true;
    host.append(root);
    const colors = mountColorPicker(root, {
      value: getAppearance(localStorage).color,
      onPreview: paintWindows,
      onCommit: (color) => ctx.controller().edit((d) => { d.appearance = { ...parseAppearance(d.appearance), color }; }),
    });
    let unsaved = (): boolean => false;
    const wear = ({ theme, color }: AppearancePref): void => {
      applyTheme(theme);
      if (!colors.busy() && !unsaved()) paintWindows(color);
    };
    followAppearance(wear);
    unsaved = () => ctx.controller().unsaved();
    return {
      onDraft(draft) {
        root.hidden = false;
        colors.show(parseAppearance(draft.appearance).color);
      },
      onLoaded: (draft) => applyTheme(parseAppearance(draft.appearance).theme),
      onSaved(settings) {
        const pref = setPresencePref(localStorage, parsePresencePref(settings.presence));
        background(emit(EV_PRESENCE_PREF, { ...pref, source: "engine" }), "settings");
        const appearance = setAppearance(localStorage, parseAppearance(settings.appearance));
        wear(appearance);
        background(emit(EV_APPEARANCE_PREF, appearance), "settings");
      },
    };
  },
};
