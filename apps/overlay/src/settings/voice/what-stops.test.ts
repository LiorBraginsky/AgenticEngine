import { expect, test } from "bun:test";
import { DEFAULT_STT, VOICE_MODELS } from "@agentic/contracts";
import { sampleView } from "../fixtures.test-util.js";
import type { VoiceSettings } from "./choices.js";
import { isInUse, whatStops } from "./what-stops.js";

const stops = (voice: Partial<VoiceSettings>, ...ids: string[]): string => whatStops({ ...sampleView().settings.voice, ...voice }, ids);
const used = (voice: Partial<VoiceSettings>, inUse: string[] = []): string[] => VOICE_MODELS.map((m) => m.id).filter((id) => isInUse({ ...sampleView().settings.voice, ...voice }, { inUse }, id)).sort();
const chosen = { mode: "manual", stt: "parakeet-tdt-0.6b-v3", tts: { default: "macos-say", languages: { en: "kokoro-en", uk: "pokka" } } } as const;

test("in use is what the setup that is on needs, and what Engine says it still runs", () => {
  expect(used(chosen)).toEqual(["kokoro-en", "parakeet-tdt-0.6b-v3", "pokka"]);
  expect(used({ ...chosen, mode: "easy" })).toEqual(["pokka", DEFAULT_STT]);
  expect(used({ ...chosen, mode: "easy" }, ["holos-uk"])).toEqual(["holos-uk", "pokka", DEFAULT_STT]);
});

test("a model nothing uses, and one that only Manual keeps, are told as that", () => {
  expect(stops(chosen, DEFAULT_STT)).toBe("Nothing you chose uses it.");
  const cloud = { services: ["x"], hear: { service: "x" }, speak: { service: "x", voice: "v", name: "V" } };
  expect(stops({ ...chosen, mode: "cloud", cloud }, "pokka")).toBe("Nothing uses it now, but it is your choice in Manual.");
  expect(stops({ ...chosen, mode: "easy" }, "kokoro-en")).toBe("Nothing uses it now, but it is your choice in Manual.");
});
