import { voiceMode, type VoiceMode, type VoiceServiceView } from "@agentic/contracts";
import { choice, field, setting } from "../dom.js";
import { nameOf } from "../index-of-settings.js";
import { isSpokenByService, tableLanguages, type VoiceSettings } from "./choices.js";
import { cloudOf, connectedServices, serviceLabel } from "./cloud-choice.js";
import type { Screen } from "./live.js";
import { hearingService, speakingService } from "./pick.js";
import { troubleOf } from "./service-trouble.js";

interface Said {
  title: string;
  note: string;
}

export const SETUPS: Readonly<Record<VoiceMode, { label: string; about: string }>> = {
  easy: { label: "Easy", about: "Engine picks the models for your languages. They are free and work on this Mac." },
  manual: { label: "Manual", about: "You pick the models on this Mac. They are free, and each language can have its own." },
  cloud: { label: "Cloud", about: "A service you choose hears you, speaks, or does both. It needs internet and your key, and it may cost money. Where you chose no service, this Mac does the job." },
};
const KEPT = { title: "Switching", text: "What you chose in one setup is kept for when you come back to it." };

export function keepMode(voice: VoiceSettings): void {
  voice.mode ??= voiceMode(voice);
}

export function modesOf(s: Screen): VoiceMode[] {
  const cloud = s.services.list().length > 0 || s.voice.cloud !== undefined || s.voice.mode === "cloud";
  return cloud ? ["easy", "manual", "cloud"] : ["easy", "manual"];
}

function troubleWith(s: Screen, ids: readonly string[]): Said | undefined {
  if (!s.services.loaded()) return undefined;
  const known = (id: string): VoiceServiceView | undefined => s.services.list().find((x) => x.id === id);
  for (const id of ids) {
    const service = known(id);
    const problem = service === undefined ? "Not in this Engine version" : troubleOf(s.voice, service);
    if (problem !== "") return { title: `${serviceLabel(s, id)} is chosen but can't work`, note: problem };
  }
  return undefined;
}

function cloudNow(s: Screen): Said {
  const hears = hearingService(s.voice);
  const speaks = tableLanguages(s.voice).some((l) => isSpokenByService(s.voice, l)) ? speakingService(s.voice)?.service : undefined;
  const chosen = [hears, speaks].filter((id) => id !== undefined);
  const trouble = troubleWith(s, chosen);
  if (trouble !== undefined) return trouble;
  const [ear, mouth] = [hears, speaks].map((id) => (id === undefined ? undefined : serviceLabel(s, id)));
  if (!s.voice.enabled && (ear ?? mouth) !== undefined) {
    const jobs = ear === undefined ? `${mouth ?? ""} will speak` : mouth === undefined ? `${ear} will hear you` : ear === mouth ? `${ear} will hear you and speak` : `${ear} will hear you, ${mouth} will speak`;
    return { title: jobs, note: "Voice is off, nothing goes there" };
  }
  if (ear !== undefined && mouth !== undefined) return { title: ear === mouth ? `${ear} hears you and speaks` : `${ear} hears you, ${mouth} speaks`, note: "Your voice and answers go there" };
  if (ear !== undefined) return { title: `${ear} hears you`, note: `Your voice goes to ${ear}` };
  if (mouth !== undefined) return { title: `${mouth} speaks`, note: `Engine's answers go to ${mouth}` };
  const idle = cloudOf(s.voice).speak === undefined ? "No service is chosen yet" : "This Mac speaks all your languages";
  return { title: idle, note: connectedServices(s).length === 0 ? "Connect a service below" : "Choose one in Listens or Speaks" };
}

function setupNow(s: Screen): Said {
  const mode = voiceMode(s.voice);
  if (mode === "cloud") return cloudNow(s);
  return { title: mode === "easy" ? "Engine picks the models" : "You pick the models", note: "Free, on this Mac" };
}

export function setup(s: Screen): HTMLElement {
  const { title, note } = setupNow(s);
  const modes = modesOf(s);
  const pick = choice("voice-mode", nameOf("voice-setup"), modes.map((m) => ({ value: m, label: SETUPS[m].label })), voiceMode(s.voice), (m) => s.edit((voice) => { voice.mode = m; }));
  const row = setting("voice-setup", field(title, pick, note, false, [...modes.map((m) => ({ title: SETUPS[m].label, text: SETUPS[m].about })), KEPT]));
  row.classList.add("v-setup");
  return row;
}
