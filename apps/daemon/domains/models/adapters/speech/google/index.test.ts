import { Database } from "bun:sqlite";
import { VOICE_LANGUAGES } from "@agentic/contracts";
import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from "bun:test";
import { ModelLedger } from "../../../ledger.js";
import { SpeechServices } from "../../../speech.js";
import { SILENCE_TIMEOUT_MS } from "../http.js";
import { googleSpeech } from "./index.js";

const PCM = new Int16Array([1, -2, 300]);
const BYTES = new Uint8Array(PCM.buffer);
const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");

let log: ReturnType<typeof spyOn<Console, "error">>;
beforeEach(() => {
  log = spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  log.mockRestore();
  jest.useRealTimers();
});

function google(answer: (init: RequestInit | undefined) => Response) {
  const sent: { url: string; headers: Headers; json: unknown }[] = [];
  const names: string[] = [];
  const speech = new SpeechServices({
    adapters: [googleSpeech],
    ledger: new ModelLedger(new Database(":memory:")),
    resolveKey: (name) => (names.push(name), "k-1"),
    fetch: (url, init) => {
      sent.push({ url, headers: new Headers(init?.headers), json: JSON.parse(init?.body as string) });
      return Promise.resolve(answer(init));
    },
  });
  const got: number[] = [];
  return {
    sent,
    names,
    got,
    hear: (...languages: string[]) => speech.hearing("google", { languages }, {})?.hear(PCM),
    speak: (speed?: number) => speech.speaking("google", { voice: "Kore" }, {})?.speak("hello", "en", (pcm) => got.push(...pcm), undefined, speed),
    speech,
  };
}

const refused = (status: number, error: unknown) => () => Response.json({ error }, { status });

describe("hearing", () => {
  const heard = (...content: unknown[]) => ({ status: "completed", steps: [{ type: "thought", content: [{ type: "text", text: "hm" }] }, { type: "model_output", content }] });

  test("sends the phrase as raw sound that is not kept, and joins the words of the answer", async () => {
    const t = google(() => Response.json(heard({ type: "text", text: "Привіт, " }, { type: "audio" }, { type: "text", text: "світе" })));
    expect(await t.hear()).toEqual({ text: "Привіт, світе", lang: "" });
    expect([t.sent[0]?.url, t.sent[0]?.headers.get("x-goog-api-key"), t.names]).toEqual(["https://generativelanguage.googleapis.com/v1beta/interactions", "k-1", ["GOOGLE_API_KEY"]]);
    expect(t.sent[0]?.json).toEqual({ store: false, model: "gemini-transcribe-1", input: [{ type: "audio", data: base64(BYTES), mime_type: "audio/l16;rate=16000" }] });
  });

  test("the added languages are a hint only when Google knows every one of them", async () => {
    const t = google(() => Response.json(heard()));
    await t.hear("uk", "no", "zh", "en");
    await t.hear("uk", "ta", "en");
    expect(t.sent.map(({ json }) => (json as { generation_config?: unknown }).generation_config)).toStrictEqual([
      { transcription_config: { language_codes: ["uk-UA", "nb-NO", "cmn-Hans-CN", "en-US"] } },
      undefined,
    ]);
    for (const lang of VOICE_LANGUAGES) await t.hear(lang);
    const unknown = VOICE_LANGUAGES.filter((_, i) => !JSON.stringify(t.sent[i + 2]?.json).includes("language_codes"));
    expect(unknown).toEqual(["ta"]);
  });

  test.each([[heard({ type: "text", text: "" })], [heard()], [{ status: "completed", steps: [] }], [{ status: "completed" }]])("an answer without words is silence: %j", async (reply) => {
    expect(await google(() => Response.json(reply)).hear()).toEqual({ text: "", lang: "" });
  });

  const word = (language_code?: string) => ({ type: "word_info", text: "x", language_code });
  test.each([
    ["uk", [word("uk"), word("uk-UA")]],
    ["zh", [word("cmn-Hans-CN")]],
    ["no", [word("nb-NO")]],
    ["en", [{ type: "url_citation" }, word("en-US")]],
    ["", [word("uk-UA"), word("en-US")]],
    ["", [word("uk-UA"), word()]],
    ["", [word("not a code")]],
    ["", null],
  ])("the language of a phrase is %p when Google marks its words %j", async (lang, annotations) => {
    expect(await google(() => Response.json(heard({ type: "text", text: "x", annotations }))).hear()).toEqual({ text: "x", lang });
  });

  test.each(["failed", "incomplete", "cancelled", "in_progress"])("an answer that is %s is a failure, not half a phrase", async (status) => {
    const reply = { ...heard({ type: "text", text: "half" }), status };
    await expect(google(() => Response.json(reply)).hear()).rejects.toMatchObject({ code: "failed" });
  });

  test.each([
    [400, { code: 400, message: "API key not valid.", status: "INVALID_ARGUMENT", details: [{ reason: "API_KEY_INVALID" }] }, "refused"],
    [401, { code: "authentication", message: "no" }, "refused"],
    [403, { code: "permission_denied", message: "no" }, "refused"],
    [402, { code: "payment_required", message: "no" }, "limit"],
    [429, { code: "rate_limit_exceeded", message: "no" }, "limit"],
    [400, { code: "invalid_request", message: "no" }, "failed"],
  ] as const)("a refusal %p %j is %p", async (status, error, code) => {
    await expect(google(refused(status, error)).hear()).rejects.toMatchObject({ code, message: code });
  });
});

describe("speaking", () => {
  const event = (body: { event_type: string; [more: string]: unknown }, end = "\n"): string => `event: ${body.event_type}${end}data: ${JSON.stringify(body)}${end}${end}`;
  const sound = (bytes: Uint8Array, more: object = {}, end?: string): string => event({ event_type: "step.delta", index: 0, delta: { type: "audio", data: base64(bytes), ...more } }, end);
  const completed = (status = "completed"): string => event({ event_type: "interaction.completed", interaction: { id: "i", status } });
  const DONE = "event: done\ndata: [DONE]\n\n";

  function events(pieces: (string | Uint8Array)[], onCancel?: () => void, close = true) {
    const encoder = new TextEncoder();
    return () => new Response(new ReadableStream<Uint8Array>({
      pull(c) {
        const next = pieces.shift();
        if (next !== undefined) c.enqueue(typeof next === "string" ? encoder.encode(next) : next);
        else if (close) c.close();
        else return new Promise(() => undefined);
      },
      cancel: onCancel,
    }), { headers: { "content-type": "text/event-stream; charset=utf-8" } });
  }

  test("asks for a stream that is not kept, in the chosen voice; only another speed adds a style", async () => {
    const t = google(events([sound(BYTES), completed()]));
    await t.speak();
    expect(t.sent[0]?.json).toEqual({
      store: false,
      model: "gemini-3.8-flash-lite-tts",
      stream: true,
      input: [{ type: "user_input", content: [{ type: "text", text: "hello" }] }],
      response_format: { type: "audio" },
      generation_config: { speech_config: [{ voice: "Kore" }] },
    });
    const styleAt = async (speed: number) => {
      const one = google(events([sound(BYTES), completed()]));
      await one.speak(speed);
      return (one.sent[0]?.json as { input: { content: { annotations?: unknown }[] }[] }).input[0]?.content[0]?.annotations;
    };
    expect([await styleAt(0.85), await styleAt(1.2)]).toEqual([[{ type: "speech_metadata", style: "speaking slowly" }], [{ type: "speech_metadata", style: "speaking rapidly" }]]);
  });

  test("sound comes through whole when events, samples and letters are split anywhere", async () => {
    const all = new TextEncoder().encode([
      event({ event_type: "interaction.created", interaction: { status: "in_progress" }, note: "привіт" }),
      ": still here\n\n",
      event({ event_type: "something.new", delta: null }),
      sound(BYTES.slice(0, 3), { mime_type: "audio/l16", sample_rate: 24_000 }, "\r\n"),
      sound(BYTES.slice(3)),
      completed(),
      DONE,
    ].join(""));
    const t = google(events([...all].map((byte) => Uint8Array.of(byte))));
    await t.speak();
    expect(t.got).toEqual([...PCM]);
  });

  const cutLetter = new TextEncoder().encode('data: {"event_type":"й').slice(0, -1);
  test.each([
    ["between events", sound(BYTES)],
    ["inside an event", `${sound(BYTES)}${sound(BYTES).slice(0, 60)}`],
    ["inside a letter", Buffer.concat([Buffer.from(sound(BYTES)), cutLetter])],
    ["before any sound", ""],
  ] as const)("a stream cut %s is a lost connection; what came before it was heard", async (where, body) => {
    const t = google(events([body]));
    await expect(t.speak()).rejects.toMatchObject({ code: "offline" });
    expect(t.got).toEqual(where === "before any sound" ? [] : [...PCM]);
  });

  test.each([
    ["ends without sound", completed()],
    ["ends as failed", `${sound(BYTES)}${completed("failed")}`],
    ["is not JSON", "data: hello\n\n"],
    ["is broken base64", event({ event_type: "step.delta", delta: { type: "audio", data: "*" } })],
    ["is another kind of sound", sound(BYTES, { mime_type: "audio/mp3" })],
    ["is sound at another rate", sound(BYTES, { sample_rate: 8_000 })],
  ])("a stream that %s is a failure", async (_what, body) => {
    await expect(google(events([body])).speak()).rejects.toMatchObject({ code: "failed" });
  });

  test("an answer that is no event stream is a failure, not noise", async () => {
    const t = google(() => new Response(BYTES, { headers: { "content-type": "audio/l16" } }));
    await expect(t.speak()).rejects.toMatchObject({ code: "failed" });
    expect(t.got).toEqual([]);
  });

  test.each([
    [{ code: "authentication", message: "secret words" }, "refused"],
    [{ code: "payment_required", message: "secret words" }, "limit"],
    [{ code: "quota_exceeded", message: "secret words" }, "limit"],
    [{ code: "api_error", message: "Your prepayment credits are depleted." }, "limit"],
    [{ code: "constructor", message: "secret words" }, "failed"],
    [undefined, "failed"],
  ] as const)("an error event %j is %p, hangs up and keeps the service's words out of the log", async (error, code) => {
    const hungUp = Promise.withResolvers<void>();
    const t = google(events([event({ event_type: "error", error })], hungUp.resolve, false));
    await expect(t.speak()).rejects.toMatchObject({ code, message: code });
    await hungUp.promise;
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret words");
  });

  test("speech longer than the limit is cut off", async () => {
    const minute = new Uint8Array(24_000 * 2 * 60);
    const t = google(events([...Array.from({ length: 6 }, () => sound(minute)), completed()]));
    let samples = 0;
    await expect(t.speech.speaking("google", { voice: "Kore" }, {})?.speak("x", "en", (pcm) => (samples += pcm.length))).rejects.toMatchObject({ code: "failed" });
    expect(samples).toBe(24_000 * 60 * 5);
  });

  test("a service that keeps talking without sound is given up on", async () => {
    jest.useFakeTimers();
    const asked = Promise.withResolvers<void>();
    const t = google((init) => {
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode(event({ event_type: "interaction.status_update", status: "in_progress" })));
          init?.signal?.addEventListener("abort", () => c.error(new Error("aborted")));
          asked.resolve();
        },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    });
    const done = t.speak()?.catch((err: unknown) => err);
    await asked.promise;
    jest.advanceTimersByTime(SILENCE_TIMEOUT_MS);
    expect(await done).toMatchObject({ code: "offline" });
  });

  test("the answer is over at its last event, even if Google keeps the line open", async () => {
    const t = google((init) => new Response(new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode(sound(BYTES) + completed()));
        init?.signal?.addEventListener("abort", () => c.error(new Error("aborted")));
      },
    }), { headers: { "content-type": "text/event-stream" } }));
    await t.speak();
    expect(t.got).toEqual([...PCM]);
  }, 2_000);

  test("speaks also the languages its documentation leaves out, and says which those are", () => {
    const voice = google(() => new Response()).speech.speaking("google", { voice: "Kore" }, {});
    expect(VOICE_LANGUAGES.filter((lang) => !voice?.speaks(lang))).toEqual([]);
    expect(VOICE_LANGUAGES.filter((lang) => !googleSpeech.lists?.(lang)).sort()).toEqual(["fi", "lt", "sl", "sv", "th", "uk"]);
  });
});

test("lists its 30 voices without asking Google, and finds one by name or by what it is like", async () => {
  const { speech, sent } = google(() => new Response());
  const found = async (q: string) => {
    const reply = await speech.voices("google", q, undefined, {});
    return reply.reachable ? reply.voices : [];
  };
  expect(await found("")).toHaveLength(30);
  expect(await found("KOR")).toEqual([{ id: "Kore", name: "Kore", note: "Firm", sample: false }]);
  expect((await found("smooth")).map((v) => v.id)).toEqual(["Algieba", "Despina"]);
  expect((await found("")).map((v) => v.id)).toContain("Kore");
  expect(sent).toEqual([]);
});
