import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { VOICE_LANGUAGES } from "@agentic/contracts";
import { ModelLedger } from "../../../ledger.js";
import { SpeechServices } from "../../../speech.js";
import { SPEECH_ADAPTERS } from "../index.js";
import { xaiSpeech } from "./index.js";

const PCM = new Int16Array([1, -2, 300]);
const KEY = "fake".repeat(4);

const closers: (() => void)[] = [];
beforeEach(() => {
  const quiet = spyOn(console, "error").mockImplementation(() => undefined);
  closers.push(() => quiet.mockRestore());
});
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

interface Sent {
  url: string;
  auth: string | null;
  body: RequestInit["body"];
}

function answering(answer: () => Response) {
  const db = new Database(":memory:");
  closers.push(() => db.close());
  const sent: Sent[] = [];
  const names: string[] = [];
  const speech = new SpeechServices({
    adapters: SPEECH_ADAPTERS,
    ledger: new ModelLedger(db),
    resolveKey: (name) => (names.push(name), KEY),
    fetch: (url, init) => {
      sent.push({ url, auth: new Headers(init?.headers).get("authorization"), body: init?.body });
      return Promise.resolve(answer());
    },
  });
  return { speech, sent, names };
}

const hear = (t: ReturnType<typeof answering>, languages: string[] = []) => t.speech.hearing("xai", { languages }, {})?.hear(PCM);
const sound = () => new Response(new Uint8Array(PCM.buffer), { headers: { "content-type": "audio/pcm" } });

async function said(text: string, lang: string, speed?: number): Promise<Record<string, unknown>> {
  const t = answering(sound);
  const got: number[] = [];
  await t.speech.speaking("xai", { voice: "eve" }, {})?.speak(text, lang, (pcm) => got.push(...pcm), undefined, speed);
  expect(got).toEqual([...PCM]);
  expect(t.sent.map(({ url, auth }) => [url, auth])).toEqual([["https://api.grok.com/v1/tts", `Bearer ${KEY}`]]);
  return JSON.parse(t.sent[0]?.body as string) as Record<string, unknown>;
}

test("hears with the chat key: the recording goes last, and no language or format is asked for", async () => {
  const t = answering(() => Response.json({ text: "привіт", language: "uk", duration: 1, words: [] }));
  expect(await hear(t, ["uk", "en"])).toEqual({ text: "привіт", lang: "uk" });
  expect([t.sent[0]?.url, t.sent[0]?.auth, t.names]).toEqual(["https://api.grok.com/v1/stt", `Bearer ${KEY}`, ["MODEL_XAI_API_KEY"]]);
  const form = t.sent[0]?.body as FormData;
  expect([...form.keys()]).toEqual(["model", "file"]);
  expect(form.get("model")).toBe("grok-voice-transcribe-2.0");
  const wav = Buffer.from(await (form.get("file") as unknown as Blob).arrayBuffer());
  expect([wav.toString("latin1", 0, 4), wav.readUInt32LE(24), wav.readInt16LE(46)]).toEqual(["RIFF", 16_000, -2]);
});

test.each([["nb", "no"], ["es-mx", "es"], ["pt-BR", "pt"], ["", ""], [undefined, ""]])("the language %p it found becomes %p", async (language, lang) => {
  expect(await hear(answering(() => Response.json({ text: "hei", language })))).toEqual({ text: "hei", lang });
});

test("speaks raw sound and sends the text as it is, marks included", async () => {
  const text = "Wait [laugh] a < b, <whisper>\"so\"</whisper>\n{x}";
  expect(await said(text, "en")).toEqual({ text, voice_id: "eve", language: "en", output_format: { codec: "pcm", sample_rate: 24_000 } });
});

test("the speed stays inside the range the service takes", async () => {
  const speeds = [];
  for (const speed of [0.1, 0.85, 1, 1.2, 9]) speeds.push((await said("hi", "en", speed))["speed"]);
  expect(speeds).toStrictEqual([0.7, 0.85, undefined, 1.2, 1.5]);
});

test("speaks every language: a listed one by its code, with a region where it needs one, and any other as the service hears it in the text", async () => {
  const speaking = answering(sound).speech.speaking("xai", { voice: "eve" }, {});
  expect(VOICE_LANGUAGES.filter((lang) => !speaking?.speaks(lang))).toEqual([]);
  const listed = VOICE_LANGUAGES.filter((lang) => xaiSpeech.lists?.(lang));
  expect([...listed].sort()).toEqual(["ar", "bn", "de", "en", "es", "fr", "hi", "id", "it", "ja", "ko", "pt", "ru", "tr", "vi", "zh"]);
  const codes: unknown[] = [];
  for (const lang of ["ar", "es", "pt", "ru", "uk", "pl"]) codes.push((await said("hi", lang))["language"]);
  expect(codes).toEqual(["ar-EG", "es-ES", "pt-BR", "ru", "auto", "auto"]);
});

test("lists its voices and finds one by name; a voice without a name shows its id", async () => {
  const t = answering(() => Response.json({ voices: [{ voice_id: "eve", name: "Eve", language: "multilingual" }, { voice_id: "ara", name: "Ara" }, { voice_id: "v-3" }] }));
  expect(await t.speech.voices("xai", "", undefined, {})).toEqual({
    reachable: true,
    voices: [{ id: "eve", name: "Eve", sample: false }, { id: "ara", name: "Ara", sample: false }, { id: "v-3", name: "v-3", sample: false }],
  });
  expect(await t.speech.voices("xai", "EV", undefined, {})).toEqual({ reachable: true, voices: [{ id: "eve", name: "Eve", sample: false }] });
  expect(t.sent[0]).toMatchObject({ url: "https://api.grok.com/v1/tts/voices", auth: `Bearer ${KEY}` });
});

test("a wrong key and an account without credit are told apart, for the voice as for the chat", async () => {
  const refusing = (status: number, error: string) => answering(() => Response.json({ error }, { status }));
  await expect(hear(refusing(400, "Incorrect API key provided."))).rejects.toMatchObject({ code: "refused" });
  await expect(hear(refusing(403, "Your team has either used all available credits or reached its monthly spending limit."))).rejects.toMatchObject({ code: "limit" });
  await expect(hear(refusing(400, "Unsupported format."))).rejects.toMatchObject({ code: "failed" });
  expect(await refusing(400, "Incorrect API key provided.").speech.voices("xai", "", undefined, {})).toEqual({ reachable: false, reason: "refused" });
});
