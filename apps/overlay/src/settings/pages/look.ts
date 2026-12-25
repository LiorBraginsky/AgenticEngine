import { emit } from "@tauri-apps/api/event";
import { followAppearance, paintWindows } from "../../appearance/look.js";
import { EV_APPEARANCE_PREF, getAppearance, parseAppearance, setAppearance, type AppearancePref } from "../../appearance/prefs.js";
import { background } from "../../lifecycle/background.js";
import { EV_PRESENCE_PREF } from "../../presence/events.js";
import { parsePresencePref, setPresencePref } from "../../presence/prefs.js";
import { applyTheme } from "../../ui/ds.js";
import { mountColorPicker } from "../color-picker.js";
import { h, section } from "../dom.js";
import { mountLookPreview } from "../look-preview.js";
import { editAppearance, pillSection, themeRow } from "../sections-appearance.js";
import type { Callbacks } from "../ui-types.js";
import type { SettingsPage } from "./page.js";

export const look: SettingsPage = {
  worksAlone: true,
  cards: (view, draft, _ui, cb) => [pillSection(view, draft, cb)],
  mount(host, ctx) {
    const draft: Pick<Callbacks, "edit"> = { edit: (mutate) => ctx.controller().edit(mutate) };
    const root = h("div", { attrs: { id: "color-root" } });
    const themes = themeRow(draft);
    const colour = section("colour", "Colour", [themes.el, root]);
    colour.hidden = true;
    host.prepend(colour);
    const preview = mountLookPreview(host, (at) => editAppearance(draft, (a) => { a.pill.position = at; }));
    const colors = mountColorPicker(root, {
      value: getAppearance(localStorage).color,
      onPreview: paintWindows,
      onCommit: (color) => editAppearance(draft, (a) => { a.color = color; }),
    });
    let unsaved = (): boolean => false;
    const wear = ({ theme, color }: AppearancePref): void => {
      if (unsaved()) return;
      applyTheme(theme);
      if (!colors.busy()) paintWindows(color);
    };
    followAppearance(wear);
    unsaved = () => ctx.controller().unsaved();
    return {
      onDraft({ appearance, presence }) {
        const a = parseAppearance(appearance);
        colour.hidden = false;
        applyTheme(a.theme);
        themes.show(a.theme);
        colors.show(a.color);
        preview.show(a.pill, parsePresencePref(presence).mode);
      },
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
