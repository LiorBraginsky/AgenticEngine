import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { VOICE_MODELS } from "@agentic/contracts";
import { SAMPLES_DIR, voiceSample } from "./voice-sample.js";

const withVoices = VOICE_MODELS.filter((m) => m.voices);

test("every voice of the catalogue has its own recording, and no recording is left over", async () => {
  for (const m of withVoices) {
    const recordings = await Promise.all(m.voices!.map((v) => voiceSample(m.id, v.id)));
    expect(recordings.every((r) => r.ok && r.audio.length > 10_000)).toBe(true);
    expect(new Set(recordings.map((r) => r.ok && r.audio)).size).toBe(m.voices!.length);
    expect(readdirSync(join(SAMPLES_DIR, m.id)).sort()).toEqual(m.voices!.map((v) => `${v.id}.mp3`).sort());
  }
  expect(readdirSync(SAMPLES_DIR).sort()).toEqual(["CREDITS.txt", ...withVoices.map((m) => m.id)].sort());
});

test("the credits beside the recordings name every voice with its licence and source", () => {
  const lines = readFileSync(join(SAMPLES_DIR, "CREDITS.txt"), "utf8").split("\n");
  for (const m of withVoices) {
    for (const v of m.voices!) expect(lines).toContain([`${m.id}/${v.id}.mp3`, v.license, ...(v.credit ? [v.credit] : [])].join(" | "));
  }
});

test("without a voice the model's default one plays", async () => {
  for (const m of withVoices) expect(await voiceSample(m.id, undefined)).toEqual(await voiceSample(m.id, m.defaultVoice));
});

test("only a voice of the catalogue is looked up, and a build without recordings says so", async () => {
  const nothing = { ok: false, reason: "unavailable" } as const;
  for (const [model, voice] of [["pokka", "../../README"], ["pokka", "nobody"], ["..", "uk"], ["macos-say", undefined]] as const) {
    expect(await voiceSample(model, voice)).toEqual(nothing);
  }
  expect(await voiceSample("pokka", "uk", join(SAMPLES_DIR, "missing"))).toEqual(nothing);
});
