import type { SettingsPage } from "./page.js";

export const voiceModels: SettingsPage = {
  cards: (view, draft, _ui, cb) => [cb.voice?.show("library", view, draft, cb) ?? null],
};
