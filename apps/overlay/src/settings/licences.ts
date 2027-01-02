import { VOICE_HELPERS } from "@agentic/contracts";
import { block, h } from "./dom.js";
import type { EngineModelsView, VoiceModel } from "./types.js";

interface Credit {
  name: string;
  text: string;
}

const OTHERS: readonly Credit[] = [
  { name: "CAM++ speaker model", text: "WeSpeaker, trained on VoxCeleb by VGG, University of Oxford (CC-BY-4.0). Apache-2.0" },
  { name: "ONNX Runtime", text: "Microsoft. MIT" },
  { name: "kaldi-native-fbank", text: "Apache-2.0" },
  { name: "Characters", text: "Made for Engine and may be used only as part of Engine" },
  { name: "Engine", text: "Apache-2.0. The full texts of all licences are inside the app, in Contents/Resources/licenses" },
];

const withoutDot = (text: string): string => text.replace(/\.$/, "");

export function creditOf(m: VoiceModel): Credit {
  const voices = new Map<string, Set<string>>();
  for (const { credit, license } of m.voices ?? []) {
    if (credit !== undefined) voices.set(license, (voices.get(license) ?? new Set()).add(withoutDot(credit)));
  }
  const own = m.credit === undefined ? m.license : `${withoutDot(m.credit)}. ${m.license}`;
  const from = [...voices].map(([license, credits]) => `${[...credits].join("; ")} (${license})`);
  return { name: m.label, text: from.length === 0 ? own : `${own}. Voices: ${from.join("; ")}` };
}

const list = (title: string, credits: readonly Credit[]): HTMLElement =>
  block(title, [h("dl", { className: "lic-rows" }, credits.map(({ name, text }) => h("div", {}, [h("dt", { text: name }), h("dd", { text })])))]);

export function licencesOf(models: readonly VoiceModel[]): HTMLElement[] {
  const of = (stage: VoiceModel["stage"]): Credit[] => models.filter((m) => m.stage === stage && m.sizeMb > 0).map(creditOf);
  return [
    list("Speaking", of("tts")),
    list("Listening", [...of("stt"), ...VOICE_HELPERS.map((m) => ({ name: m.label, text: m.license }))]),
    list("Everything else", OTHERS),
  ];
}

export const thinkingLicences = (models: EngineModelsView["models"]): HTMLElement => list("Thinking", models.map((m) => ({ name: m.name, text: m.licence })));
