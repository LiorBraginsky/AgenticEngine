import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { ModelLedger } from "../../ledger.js";
import { SpeechServices, type ConnectFn } from "../../speech.js";
import { CHAT_CONNECTIONS } from "../chat/index.js";
import { SPEECH_ADAPTERS } from "./index.js";

const PCM = new Int16Array([1, -2, 300]);
const BYTES = [...new Uint8Array(PCM.buffer)];

interface Sent {
  method: string;
  url: URL;
  headers: Headers;
  body: RequestInit["body"];
  redirect: RequestInit["redirect"];
}

function answering(answer: (sent: Sent) => Response, connect?: ConnectFn) {
  const sent: Sent[] = [];
  const names: string[] = [];
  const speech = new SpeechServices({
    adapters: SPEECH_ADAPTERS,
    ledger: new ModelLedger(new Database(":memory:")),
    resolveKey: (name) => (names.push(name), "k-1"),
    fetch: (url, init) => {
      const one = { method: init?.method ?? "GET", url: new URL(url), headers: new Headers(init?.headers), body: init?.body, redirect: init?.redirect };
      sent.push(one);
      return Promise.resolve(answer(one));
    },
    connect: connect ?? (() => { throw new Error("no socket expected"); }),
  });
  return { speech, sent, names };
}

const sound = (type: string) => () => new Response(new Uint8Array(PCM.buffer), { headers: { "content-type": type } });

async function said(service: string, voice: string, lang: string, type: string, speed?: number) {
  const t = answering(sound(type));
  const got: number[] = [];
  await t.speech.speaking(service, { voice }, {})?.speak("hello", lang, (pcm) => got.push(...pcm), undefined, speed);
  expect(got).toEqual([...PCM]);
  const [one] = t.sent;
  if (!one) throw new Error("nothing was sent");
  expect(one.redirect).toBe("manual");
  return { ...one, json: JSON.parse(one.body as string) as unknown };
}

const speaks = (service: string, voice: string, lang: string, model?: string) =>
  answering(() => new Response()).speech.speaking(service, { voice, model }, {})?.speaks(lang);

test("the speaking speed goes where each service wants it, and only where its voice can change speed", async () => {
  expect((await said("elevenlabs", "JBFq", "uk", "audio/pcm", 1.2)).json).toMatchObject({ voice_settings: { speed: 1.2 } });
  expect((await said("soniox", "Maya", "uk", "audio/pcm", 0.85)).json).toMatchObject({ speed: 0.85 });
  const deepgram = async (voice: string, lang: string) => (await said("deepgram", voice, lang, "audio/l16", 0.85)).url.searchParams.get("speed");
  expect([await deepgram("aura-2-zeus-en", "en"), await deepgram("aura-2-nestor-es", "es"), await deepgram("aura-2-rhea-nl", "nl"), await deepgram("aura-asteria-en", "en")]).toEqual(["0.85", "0.9", null, null]);
});

describe("ElevenLabs", () => {
  test("hears: raw sound with its own key, and a three-letter language becomes ours", async () => {
    const t = answering(() => Response.json({ text: "привіт", language_code: "ukr", words: [] }));
    expect(await t.speech.hearing("elevenlabs", {}, {})?.hear(PCM)).toEqual({ text: "привіт", lang: "uk" });
    const form = t.sent[0]?.body as FormData;
    expect([t.sent[0]?.url.href, t.sent[0]?.headers.get("xi-api-key"), t.names]).toEqual(["https://api.elevenlabs.io/v1/speech-to-text", "k-1", ["SPEECH_ELEVENLABS_API_KEY"]]);
    expect([form.get("model_id"), form.get("file_format")]).toEqual(["scribe_v3", "pcm_s16le_16"]);
    expect([...new Uint8Array(await (form.get("file") as unknown as Blob).arrayBuffer())]).toEqual(BYTES);
  });

  test("Mandarin comes back as the Chinese Engine knows", async () => {
    expect(await answering(() => Response.json({ text: "你好", language_code: "cmn" })).speech.hearing("elevenlabs", {}, {})?.hear(PCM)).toEqual({ text: "你好", lang: "zh" });
  });

  test.each(["..", "../../user", "a?b", ""])("a voice id %p that could change the address is not sent", async (voice) => {
    const t = answering(sound("audio/pcm"));
    await expect(t.speech.speaking("elevenlabs", { voice }, {})?.speak("x", "en", () => undefined)).rejects.toMatchObject({ code: "unavailable" });
    expect(t.sent).toHaveLength(0);
  });

  test("speaks in the sentence's language", async () => {
    const one = await said("elevenlabs", "JBFq", "uk", "audio/pcm");
    expect(one.url.href).toBe("https://api.elevenlabs.io/v1/text-to-speech/JBFq/stream?output_format=pcm_24000");
    expect(one.json).toEqual({ text: "hello", model_id: "eleven_flash_v2_5", language_code: "uk" });
  });

  test("a language its fast model does not know is left to Engine's own voice", () => {
    expect([speaks("elevenlabs", "v", "uk"), speaks("elevenlabs", "v", "ca"), speaks("elevenlabs", "v", "ca", "another-model")]).toEqual([true, false, true]);
  });

  test("lists voices by name, page by page", async () => {
    const t = answering(() => Response.json({ voices: [{ voice_id: "v1", name: "Anna", labels: { gender: "female", accent: "polish" }, preview_url: "https://storage.googleapis.com/a.mp3" }, { voice_id: "v2" }], has_more: true, next_page_token: "p2" }));
    expect(await t.speech.voices("elevenlabs", "an", "p1", {})).toEqual({
      reachable: true,
      voices: [{ id: "v1", name: "Anna", note: "female, polish", sample: true }, { id: "v2", name: "v2", sample: false }],
      next: "p2",
    });
    expect(Object.fromEntries(t.sent[0]?.url.searchParams ?? [])).toMatchObject({ search: "an", next_page_token: "p1", page_size: "100" });
  });

  test("a sample comes only from the service's own storage, and the key does not go there", async () => {
    const at = (preview_url: string) => answering((one) => (one.url.pathname === "/v2/voices"
      ? Response.json({ voices: [{ voice_id: "v1", preview_url }] })
      : new Response("ID3", { headers: { "content-type": "audio/mpeg" } })));
    const good = at("https://storage.googleapis.com/a.mp3");
    expect(await good.speech.sample("elevenlabs", "v1", {})).toEqual({ ok: true, type: "audio/mpeg", audio: btoa("ID3") });
    expect(good.sent[1]?.headers.get("xi-api-key")).toBeNull();
    expect(good.sent[0]?.url.searchParams.get("voice_ids")).toBe("v1");
    const bad = at("https://127.0.0.1/a.mp3");
    expect(await bad.speech.sample("elevenlabs", "v1", {})).toEqual({ ok: false, reason: "unavailable" });
    expect(bad.sent).toHaveLength(1);
  });
});

describe("Deepgram", () => {
  test("hears, and passes on the language the service found", async () => {
    const t = answering(() => Response.json({ results: { channels: [{ detected_language: "uk", alternatives: [{ transcript: "привіт" }] }] } }));
    expect(await t.speech.hearing("deepgram", {}, {})?.hear(PCM)).toEqual({ text: "привіт", lang: "uk" });
    const [one] = t.sent;
    expect([one?.url.pathname, one?.headers.get("authorization"), [...(one?.body as Uint8Array)]]).toEqual(["/v1/listen", "Token k-1", BYTES]);
    expect(Object.fromEntries(one?.url.searchParams ?? [])).toMatchObject({ model: "nova-3", detect_language: "true", encoding: "linear16", sample_rate: "16000" });
  });

  test("speaks with the chosen voice, only in that voice's language", async () => {
    const one = await said("deepgram", "aura-2-zeus-en", "en", "audio/l16;rate=24000");
    expect(Object.fromEntries(one.url.searchParams)).toEqual({ model: "aura-2-zeus-en", encoding: "linear16", container: "none", sample_rate: "24000" });
    expect(one.json).toEqual({ text: "hello" });
    expect([speaks("deepgram", "aura-2-zeus-en", "en"), speaks("deepgram", "aura-2-zeus-en", "uk")]).toEqual([true, false]);
    const long = answering(sound("audio/l16"));
    await expect(long.speech.speaking("deepgram", { voice: "aura-2-zeus-en" }, {})?.speak("a".repeat(2_001), "en", () => undefined)).rejects.toMatchObject({ code: "limit" });
    expect(long.sent).toHaveLength(0);
  });

  test("lists its voices, finds one by a word and plays its sample", async () => {
    const tts = [
      { name: "zeus", canonical_name: "aura-2-zeus-en", languages: ["en", "en-US"], metadata: { accent: "American", sample: "https://static.deepgram.com/z.wav" } },
      { name: "nestor", canonical_name: "aura-2-nestor-es", languages: ["es"] },
    ];
    const t = answering((one) => (one.url.pathname === "/v1/models" ? Response.json({ stt: [], tts }) : new Response("RIFF", { headers: { "content-type": "audio/wav" } })));
    expect(await t.speech.voices("deepgram", "AMERI", undefined, {})).toEqual({ reachable: true, voices: [{ id: "aura-2-zeus-en", name: "zeus", note: "American, en", sample: true }] });
    expect(await t.speech.voices("deepgram", "", undefined, {})).toMatchObject({ voices: [{ sample: true }, { id: "aura-2-nestor-es", note: "es", sample: false }] });
    expect(await t.speech.sample("deepgram", "aura-2-zeus-en", {})).toEqual({ ok: true, type: "audio/wav", audio: btoa("RIFF") });
    expect(t.sent.at(-1)?.headers.get("authorization")).toBeNull();
    const elsewhere = answering(() => Response.json({ tts: [{ canonical_name: "v", metadata: { sample: "https://elsewhere.example/z.wav" } }] }));
    expect(await elsewhere.speech.sample("deepgram", "v", {})).toEqual({ ok: false, reason: "unavailable" });
    expect(elsewhere.sent).toHaveLength(1);
  });
});

describe("Soniox", () => {
  const servers: ReturnType<typeof Bun.serve>[] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => s.stop(true)));
  });

  function listening(reply: (send: (body: unknown) => void, close: () => void) => void) {
    const got: { url?: string; auth?: string | null; config?: unknown; bytes: number[]; biggest: number; closed: PromiseWithResolvers<void> } = { bytes: [], biggest: 0, closed: Promise.withResolvers() };
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req, s) {
        got.auth = req.headers.get("authorization");
        return s.upgrade(req, { data: undefined }) ? undefined : new Response("no", { status: 400 });
      },
      websocket: {
        message(ws, message) {
          if (typeof message !== "string") {
            got.biggest = Math.max(got.biggest, message.length);
            if (message.length < 100) got.bytes.push(...message);
          }
          else if (message !== "") got.config = JSON.parse(message);
          else reply((body) => ws.send(JSON.stringify(body)), () => ws.close());
        },
        close: () => got.closed.resolve(),
      },
    });
    servers.push(server);
    const t = answering(() => new Response(), (url, headers) => {
      got.url = url;
      return new WebSocket(`ws://127.0.0.1:${server.port}`, { headers });
    });
    return { got, hear: (signal?: AbortSignal, pcm = PCM) => t.speech.hearing("soniox", {}, {})?.hear(pcm, signal) };
  }

  test("hears: only finished words count, and the language with the most letters wins", async () => {
    const t = listening((send) => {
      send({ tokens: [{ text: "Від", is_final: true, language: "uk" }, { text: "кри", is_final: false, language: "uk" }] });
      send({ tokens: [{ text: "крий", is_final: true, language: "uk" }, { text: " mail", is_final: true, language: "en" }] });
      send({ tokens: [], finished: true });
    });
    expect(await t.hear()).toEqual({ text: "Відкрий mail", lang: "uk" });
    expect([t.got.url, t.got.auth, t.got.bytes]).toEqual(["wss://stt-rt.soniox.com/transcribe-websocket", "Bearer k-1", BYTES]);
    expect(t.got.config).toEqual({ model: "stt-rt-v6", audio_format: "pcm_s16le", sample_rate: 16_000, num_channels: 1, enable_language_identification: true });
    await t.got.closed.promise;
  });

  test("a refusal, a lost line and a strange answer are told apart; the line is always closed", async () => {
    const refused = listening((send) => send({ tokens: [], error_code: 401, error_message: "secret words" }));
    await expect(refused.hear()).rejects.toMatchObject({ code: "refused", message: "refused" });
    await refused.got.closed.promise;
    await expect(listening((_send, close) => close()).hear()).rejects.toMatchObject({ code: "offline" });
    await expect(listening((send) => send([1])).hear()).rejects.toMatchObject({ code: "failed" });
  });

  test("the line is cut at once even when the service never answers the goodbye", async () => {
    const gone = Promise.withResolvers<void>();
    const text = '{"error_code":401}';
    const server = Bun.listen<{ head: string }>({
      port: 0,
      hostname: "127.0.0.1",
      socket: {
        open: (s) => void (s.data = { head: "" }),
        data(s, chunk) {
          if (s.data.head.includes("\r\n\r\n")) return;
          s.data.head += chunk.toString("latin1");
          const key = /sec-websocket-key: (\S+)/i.exec(s.data.head)?.[1];
          if (!s.data.head.includes("\r\n\r\n") || key === undefined) return;
          const accept = new Bun.CryptoHasher("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
          s.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
          s.write(new Uint8Array([0x81, text.length, ...Buffer.from(text)]));
        },
        close: () => gone.resolve(),
      },
    });
    try {
      const t = answering(() => new Response(), (_url, headers) => new WebSocket(`ws://127.0.0.1:${server.port}`, { headers }));
      await expect(t.speech.hearing("soniox", {}, {})?.hear(PCM)).rejects.toMatchObject({ code: "refused" });
      await gone.promise;
    } finally {
      server.stop(true);
    }
  });

  test("a long phrase goes in messages the service accepts", async () => {
    const t = listening((send) => send({ finished: true }));
    await t.hear(undefined, new Int16Array(1_600_000));
    expect(t.got.biggest).toBe(1024 * 1024);
  });

  test("a stopped talk hangs up", async () => {
    const stop = new AbortController();
    const t = listening(() => stop.abort());
    await expect(t.hear(stop.signal)).rejects.toMatchObject({ code: "offline" });
    await t.got.closed.promise;
  });

  test("speaks, and lists voices by what they are", async () => {
    const one = await said("soniox", "Maya", "uk", "audio/pcm");
    expect([one.url.href, one.headers.get("authorization")]).toEqual(["https://tts-rt.soniox.com/tts", "Bearer k-1"]);
    expect(one.json).toEqual({ model: "tts-rt-v2", language: "uk", voice: "Maya", audio_format: "pcm_s16le", sample_rate: 24_000, text: "hello" });
    const t = answering(() => Response.json({ voices: [{ id: "Maya", gender: "female", accent: "british", description: "calm" }, { id: "Bob", gender: "male" }], next_page_cursor: null }));
    expect(await t.speech.voices("soniox", "calm", undefined, {})).toEqual({ reachable: true, voices: [{ id: "Maya", name: "Maya", note: "female, british", sample: false }] });
    expect(t.sent[0]?.url.href).toBe("https://api.soniox.com/v1/shared-voices?model=tts-rt-v2&limit=200");
    await t.speech.voices("soniox", "", "p2", {});
    expect(t.sent[1]?.url.searchParams.get("cursor")).toBe("p2");
  });
});

describe("OpenAI", () => {
  const refusal = (status: number) => new Response("{}", { status });
  const hints = (one: Sent | undefined) => (one?.body as FormData).getAll("languages[]");
  const hintless = (one: Sent) => hints(one).length === 0;

  function hearing(answer: (sent: Sent) => Response) {
    const t = answering(answer);
    return { sent: t.sent, hear: (...languages: string[]) => t.speech.hearing("openai", { languages }, {})?.hear(PCM) };
  }

  test("hears with the expected languages as a hint, and sends no field without them", async () => {
    const t = hearing(() => Response.json({ text: "привіт", languages: [{ code: "uk" }] }));
    expect(await t.hear("uk", "en")).toEqual({ text: "привіт", lang: "uk" });
    await t.hear();
    expect(t.sent.map(hints)).toEqual([["uk", "en"], []]);
    expect((t.sent[0]?.body as FormData).has("language")).toBe(false);
  });

  test("a refused hint costs one more try; later phrases go once, and another set is tried again", async () => {
    const t = hearing((one) => (hintless(one) ? Response.json({ text: "hi" }) : refusal(400)));
    expect(await t.hear("en", "kn")).toEqual({ text: "hi", lang: "" });
    await t.hear("en", "kn");
    await t.hear("en", "ta");
    expect(t.sent.map(hints)).toEqual([["en", "kn"], [], [], ["en", "ta"], []]);
  });

  test("a phrase refused with and without the hint fails, and the hint is not blamed", async () => {
    const t = hearing(() => refusal(400));
    await expect(t.hear("en", "te")).rejects.toMatchObject({ code: "failed" });
    await expect(t.hear("en", "te")).rejects.toMatchObject({ code: "failed" });
    await expect(t.hear()).rejects.toMatchObject({ code: "failed" });
    expect(t.sent.map(hints)).toEqual([["en", "te"], [], ["en", "te"], [], []]);
  });

  test.each([[401, "refused"], [429, "limit"], [500, "failed"]] as const)("an answer %p to a hint is not asked again", async (status, code) => {
    const t = hearing(() => refusal(status));
    await expect(t.hear("en", "pl")).rejects.toMatchObject({ code });
    expect(t.sent.map(hints)).toEqual([["en", "pl"]]);
  });
});

test("a custom server gets no hint: it may not know the field", async () => {
  const t = answering(() => Response.json({ text: "hi" }));
  await t.speech.hearing("custom", { languages: ["uk", "en"] }, { custom: { baseUrl: "http://127.0.0.1:9/v1" } })?.hear(PCM);
  expect([...(t.sent[0]?.body as FormData).keys()]).toEqual(["file", "model", "response_format"]);
});

test("a voice service has the name people know the same service by where its model talks", () => {
  const names = Object.fromEntries(SPEECH_ADAPTERS.map((a) => [a.id, a.label]));
  expect(names).toMatchObject({ google: "Gemini", openai: "ChatGPT", xai: "Grok" });
  const pairs = CHAT_CONNECTIONS.flatMap(({ access, rows }) => {
    const speech = SPEECH_ADAPTERS.find((a) => access.kind === "key" && a.secret(undefined) === access.secret);
    const name = rows.find((r) => r.name !== undefined)?.name;
    return speech === undefined || name === undefined ? [] : [{ talks: name, speaks: speech.label }];
  });
  expect(pairs.length).toBeGreaterThan(1);
  expect(pairs.filter((p) => p.talks !== p.speaks)).toEqual([]);
});
