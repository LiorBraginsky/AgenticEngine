import { lead, type SettingsPage } from "./page.js";

export const connect: SettingsPage = {
  cards: (view, _draft, _ui, cb) => [lead("One key can think, listen and speak, if the service does all three."), ...(cb.models?.show("connect", view, cb) ?? [])],
};

export const service: SettingsPage = {
  cards: (view, _draft, _ui, cb) => cb.models?.show("service", view, cb) ?? [],
};

export const serviceData: SettingsPage = {
  cards: (view, _draft, _ui, cb) => cb.models?.show("service-data", view, cb) ?? [],
};

export const serviceKey: SettingsPage = {
  cards: (view, _draft, _ui, cb) => cb.models?.show("service-key", view, cb) ?? [],
};
