import { background } from "../../lifecycle/background.js";
import { createFallbackSlots } from "../../voice/fallback.js";
import { setting } from "../dom.js";
import { voiceSection } from "../sections-voice.js";
import { mountVoiceModelsPanel } from "../voice-models-panel.js";
import { panelRoot, type SettingsPage } from "./page.js";

export const voice: SettingsPage = {
  cards: (view, draft, _ui, cb) => [voiceSection(view, draft, cb)],
  mount(host, { api }) {
    const root = setting("voice-models", panelRoot("voice-models-root", "Voice models"));
    host.append(root);
    const fallbacks = createFallbackSlots((model) => background(models.download(model), "settings"));
    const models = mountVoiceModelsPanel(root, { api, onView: (view) => fallbacks.update(view) });
    const refresh = (): void => background(models.refresh(), "settings");
    refresh();
    return { controls: { voiceFallback: (lang) => fallbacks.slot(lang) }, onSaved: refresh, onFocus: refresh };
  },
};
