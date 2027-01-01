import { lead, type SettingsPage } from "./page.js";

export const thinks: SettingsPage = {
  cards: (view, _draft, _ui, cb) => [lead("Which model answers you."), ...(cb.models?.show("thinks", view, cb) ?? [])],
};

export const getModels: SettingsPage = {
  cards: (view, _draft, _ui, cb) => cb.models?.show("get-models", view, cb) ?? [],
};

export const modelTasks: SettingsPage = {
  cards: (view, _draft, _ui, cb) => cb.models?.show("model-tasks", view, cb) ?? [],
};

export const addForTasks: SettingsPage = {
  cards: (view, _draft, _ui, cb) => cb.models?.show("add-for-tasks", view, cb) ?? [],
};
