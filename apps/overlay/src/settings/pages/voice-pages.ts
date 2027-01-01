import type { VoicePart } from "../voice/live.js";
import type { SettingsPage } from "./page.js";

const part = (name: VoicePart): SettingsPage => ({ cards: (view, draft, _ui, cb) => [cb.voice?.show(name, view, draft, cb) ?? null] });

export const listens = part("listens");
export const speaks = part("speaks");
export const getVoice = part("library");
