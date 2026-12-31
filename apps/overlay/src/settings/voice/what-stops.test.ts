import { expect, test } from "bun:test";
import { DEFAULT_STT, VOICE_MODELS } from "@agentic/contracts";
import { sampleView } from "../fixtures.test-util.js";
import type { VoiceSettings } from "./choices.js";
import { whatStops } from "./what-stops.js";

const stops = (voice: Partial<VoiceSettings>, ...ids: string[]): string => whatStops({ ...sampleView().settings.voice, ...voice }, VOICE_MODELS, ids);
const chosen = { mode: "manual", stt: "parakeet-tdt-0.6b-v3", tts: { default: "macos-say", languages: { en: "kokoro-en", uk: "pokka" } } } as const;

test("deleting a voice or an ear names what stops, for the setup that is on", () => {
  expect(stops(chosen, "parakeet-tdt-0.6b-v3")).toBe("Engine will not hear you until you download it again.");
  expect(stops(chosen, "pokka")).toBe("The macOS voice will speak Ukrainian until you download it again.");
  expect(stops({ ...chosen, mode: "easy" }, DEFAULT_STT, "pokka")).toBe("Engine will not hear you until you download it again. The macOS voice will speak English and Ukrainian until you download it again.");
});

test("a model nothing uses, and one that only Manual keeps, are told as that", () => {
  expect(stops(chosen, DEFAULT_STT)).toBe("Nothing you chose uses it.");
  const cloud = { services: ["x"], hear: { service: "x" }, speak: { service: "x", voice: "v", name: "V" } };
  expect(stops({ ...chosen, mode: "cloud", cloud }, "pokka")).toBe("Nothing uses it now, but it is your choice in Manual.");
});
