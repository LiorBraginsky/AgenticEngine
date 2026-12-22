import { test, expect } from "bun:test";
import { mergeEdits } from "./merge.js";
import { sampleView } from "./fixtures.test-util.js";

const base = () => structuredClone(sampleView().settings);

test("a field changed elsewhere survives when the user edited another field", () => {
  const b = base();
  const draft = { ...structuredClone(b), voice: { ...b.voice, replyLanguage: "uk" as const } };
  const latest = { ...structuredClone(b), presence: { mode: "voice-only" as const, character: b.presence.character } };
  const out = mergeEdits(b, draft, latest);
  expect(out.voice.replyLanguage).toBe("uk");
  expect(out.presence.mode).toBe("voice-only");
});

test("the user's own edit wins over the server for the same leaf", () => {
  const b = base();
  const draft = { ...structuredClone(b), presence: { ...b.presence, mode: "character" as const } };
  const latest = { ...structuredClone(b), presence: { ...b.presence, mode: "voice-only" as const } };
  expect(mergeEdits(b, draft, latest).presence.mode).toBe("character");
});

test("endpoints are one unit: a removed endpoint stays removed, an untouched list follows the server", () => {
  const b = base();
  const draft = { ...structuredClone(b), endpoints: {} };
  const latest = structuredClone(b);
  expect(mergeEdits(b, draft, latest).endpoints).toEqual({});
  const latest2 = { ...structuredClone(b), endpoints: { x: { baseUrl: "https://x.example/v1", profile: "generic" as const } } };
  expect(mergeEdits(b, structuredClone(b), latest2).endpoints).toEqual(latest2.endpoints);
});

test("a null model ref set by the user is kept", () => {
  const b = { ...base(), models: { brain: "anthropic:claude-haiku-5-5", fast: null, memory: null } };
  const draft = { ...structuredClone(b), models: { ...b.models, brain: null } };
  expect(mergeEdits(b, draft, structuredClone(b)).models.brain).toBeNull();
});

test("per-language voices merge per language: a removed override stays removed, a server change to another is kept", () => {
  const base = sampleView().settings;
  base.voice.tts = { default: "zonos3-mini", languages: { uk: "holos-uk", en: "kokoro-en" } };
  const draft = structuredClone(base);
  delete draft.voice.tts.languages.uk;
  const latest = structuredClone(base);
  latest.voice.tts.languages.en = "macos-say";
  latest.voice.replyLanguage = "uk";
  const merged = mergeEdits(base, draft, latest);
  // JSON drops the undefined left by the removal, so it is gone on the wire too.
  expect(JSON.parse(JSON.stringify(merged.voice.tts.languages))).toEqual({ en: "macos-say" });
  expect(merged.voice.replyLanguage).toBe("uk");
});

test("a language the user removed stays removed in what is sent, while the server's other change survives", () => {
  const b = base();
  b.voice.tts = { default: "macos-say", languages: { en: "kokoro-en", uk: "holos-uk" } };
  const draft = structuredClone(b);
  delete draft.voice.tts.languages.uk;
  const latest = { ...structuredClone(b), presence: { ...b.presence, mode: "voice-only" as const } };
  const sent = JSON.parse(JSON.stringify(mergeEdits(b, draft, latest))) as typeof b;
  expect(sent.voice.tts.languages).toEqual({ en: "kokoro-en" });
  expect(sent.presence.mode).toBe("voice-only");
});

test("one server's fields are never mixed from two copies: an edited endpoint list is taken whole", () => {
  const b = base();
  b.endpoints = { mine: { baseUrl: "http://127.0.0.1:1234/v1", profile: "generic" } };
  const draft = structuredClone(b);
  draft.endpoints["mine"]!.baseUrl = "https://edited.example/v1";
  const latest = structuredClone(b);
  latest.endpoints["mine"] = { baseUrl: "http://127.0.0.1:1234/v1", profile: "ollama", tools: true };
  expect(mergeEdits(b, draft, latest).endpoints).toStrictEqual(draft.endpoints);
});
