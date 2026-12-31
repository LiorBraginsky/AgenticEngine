import { voiceMode, type VoiceMode } from "@agentic/contracts";
import { choice, h, setting } from "../dom.js";
import { nameOf } from "../index-of-settings.js";
import type { Screen } from "./live.js";

export const SETUPS: Readonly<Record<VoiceMode, { label: string; title: string; note: string }>> = {
  easy: { label: "Easy", title: "Engine picks the models", note: "Free, on this Mac. Change the voice if you like." },
  manual: { label: "Manual", title: "You pick a model for each language", note: "Free, on this Mac. Recommended ones are already set." },
  cloud: { label: "Cloud", title: "A paid service hears and speaks", note: "Optional. Needs internet and your own key." },
};

export function modesOf(s: Screen): VoiceMode[] {
  const cloud = s.services.list().length > 0 || s.voice.cloud !== undefined || s.voice.mode === "cloud";
  return cloud ? ["easy", "manual", "cloud"] : ["easy", "manual"];
}

export function setup(s: Screen): HTMLElement {
  const mode = voiceMode(s.voice);
  const { title, note } = SETUPS[mode];
  return setting("voice-setup", h("div", { className: "v-setup" }, [
    h("div", { className: "v-row-text" }, [h("h2", { className: "v-setup-title", text: title }), h("p", { className: "hint", text: note })]),
    choice("voice-mode", nameOf("voice-setup"), modesOf(s).map((m) => ({ value: m, label: SETUPS[m].label })), mode, (m) => s.edit((voice) => { voice.mode = m; })),
  ]));
}
