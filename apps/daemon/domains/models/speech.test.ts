import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { SPEECH_ADAPTERS } from "./adapters/speech/index.js";
import { ModelLedger } from "./ledger.js";
import { SpeechServices } from "./speech.js";

type Seen = { path: string; auth: string | null; body: string | FormData };

const servers: ReturnType<typeof Bun.serve>[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.stop(true)));
});

function fakeServer(answer: (seen: Seen) => Response): { baseUrl: string; seen: Seen[] } {
  const seen: Seen[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const form = req.headers.get("content-type")?.startsWith("multipart/");
      const one: Seen = { path: new URL(req.url).pathname, auth: req.headers.get("authorization"), body: form ? await req.formData() as unknown as FormData : await req.text() };
      seen.push(one);
      return answer(one);
    },
  });
  servers.push(server);
  return { baseUrl: `http://127.0.0.1:${server.port}/v1`, seen };
}

function services(opts: { key?: string; fetch?: (url: string, init?: RequestInit) => Promise<Response> } = {}) {
  const db = new Database(":memory:");
  const asked: string[] = [];
  const speech = new SpeechServices({
    adapters: SPEECH_ADAPTERS,
    ledger: new ModelLedger(db),
    resolveKey: (name) => (asked.push(name), opts.key),
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
  });
  const rows = () => db.query("SELECT provider, model, state, est_usd, billing, activity FROM model_calls").all();
  return { speech, rows, asked };
}

const PCM = new Int16Array([1, -2, 300]);

describe("the custom server", () => {
  test("hears: sends a WAV recording and the chosen model, without a key to this Mac", async () => {
    const server = fakeServer(() => Response.json({ text: "привіт", language: "uk" }));
    const { speech, rows, asked } = services({ key: "never" });
    const hearing = speech.hearing("custom", {}, { custom: { baseUrl: server.baseUrl, hearModel: "my-ears" } });
    expect(await hearing?.hear(PCM)).toEqual({ text: "привіт", lang: "uk" });
    const [sent] = server.seen;
    const form = sent?.body as FormData;
    expect([sent?.path, sent?.auth, form.get("model")]).toEqual(["/v1/audio/transcriptions", null, "my-ears"]);
    const wav = Buffer.from(await (form.get("file") as unknown as Blob).arrayBuffer());
    expect([wav.toString("latin1", 0, 4), wav.readUInt32LE(24), wav.readUInt32LE(40), wav.readInt16LE(46)]).toEqual(["RIFF", 16_000, 6, -2]);
    expect(asked).toEqual([]);
    expect(rows()).toEqual([{ provider: "custom", model: "my-ears", state: "done", est_usd: 0, billing: "local", activity: "conversation" }]);
  });

  test("speaks: sound arrives as it comes, also when a sample is split between two pieces", async () => {
    const bytes = new Uint8Array(PCM.buffer);
    const server = fakeServer(() => new Response(new ReadableStream({
      start(c) {
        c.enqueue(bytes.slice(0, 3));
        c.enqueue(bytes.slice(3));
        c.close();
      },
    }), { headers: { "content-type": "audio/pcm" } }));
    const { speech } = services();
    const got: number[] = [];
    await speech.speaking("custom", { voice: "anna" }, { custom: { baseUrl: server.baseUrl } })?.speak("hello", "en", (pcm) => got.push(...pcm));
    expect(got).toEqual([...PCM]);
    expect(JSON.parse(server.seen[0]?.body as string)).toEqual({ model: "tts-1", voice: "anna", input: "hello", response_format: "pcm" });
    await speech.speaking("custom", { voice: "anna" }, { custom: { baseUrl: server.baseUrl } })?.speak("hello", "en", () => undefined, undefined, 1.2);
    expect(JSON.parse(server.seen[1]?.body as string)).toMatchObject({ speed: 1.2 });
  });

  test("an answer that is not raw sound is a failure, not noise", async () => {
    const server = fakeServer(() => new Response("ID3", { headers: { "content-type": "audio/mpeg" } }));
    const { speech } = services();
    let sounds = 0;
    await expect(speech.speaking("custom", { voice: "a" }, { custom: { baseUrl: server.baseUrl } })?.speak("x", "en", () => sounds++)).rejects.toMatchObject({ code: "failed" });
    expect(sounds).toBe(0);
  });

  test("each address has its own key", () => {
    const custom = SPEECH_ADAPTERS.find((a) => a.id === "custom");
    const name = (baseUrl: string) => custom?.secret({ baseUrl });
    expect(name("https://one.example/v1")).toMatch(/^SPEECH_CUSTOM_[0-9A-F]{16}_API_KEY$/);
    expect(name("https://one.example/v2")).toBe(name("https://one.example/v1"));
    expect(name("https://two.example/v1")).not.toBe(name("https://one.example/v1"));
    expect(name("http://127.0.0.1:9000/v1")).toBeNull();
  });
});

describe("OpenAI", () => {
  test("hears with the key Engine already has; it offers no voices", async () => {
    let auth: string | null = null;
    const { speech, asked, rows } = services({
      key: "k-1",
      fetch: (url, init) => {
        expect(url).toBe("https://api.openai.com/v1/audio/transcriptions");
        auth = new Headers(init?.headers).get("authorization");
        return Promise.resolve(Response.json({ text: "hi", languages: [{ code: "en-US" }] }));
      },
    });
    expect(await speech.hearing("openai", {}, {})?.hear(PCM)).toEqual({ text: "hi", lang: "en" });
    expect([auth, asked]).toEqual(["Bearer k-1", ["OPENAI_API_KEY"]] as never);
    expect(speech.speaking("openai", { voice: "x" }, {})).toBeUndefined();
    expect(rows()).toMatchObject([{ provider: "openai", state: "done", est_usd: null, billing: "metered" }]);
  });
});

test("failures come back as fixed codes, never in the service's words", async () => {
  const code = async (fetch: () => Promise<Response>, key: string | undefined = "k") =>
    services({ fetch, ...(key ? { key } : {}) }).speech.hearing("openai", {}, {})?.hear(PCM).then(() => "ok", (e: Error & { code: string }) => `${e.code} ${e.message}`);
  const status = (n: number) => () => Promise.resolve(new Response("secret words", { status: n, headers: n === 302 ? { location: "https://evil.example" } : {} }));
  expect(await code(status(401))).toBe("refused refused");
  expect(await code(status(429))).toBe("limit limit");
  expect(await code(status(500))).toBe("failed failed");
  expect(await code(status(302))).toBe("failed failed");
  expect(await code(() => Promise.resolve(new Response("not json")))).toBe("failed failed");
  expect(await code(() => Promise.reject(new Error("secret words")))).toBe("offline offline");
  expect(await code(status(200), "")).toBe("no_key no_key");
});

test("a failed call stays in the ledger as broken, and an unknown service does nothing", async () => {
  const { speech, rows } = services({ key: "k", fetch: () => Promise.reject(new Error("x")) });
  await speech.hearing("openai", {}, {})?.hear(PCM).catch(() => undefined);
  expect(rows()).toMatchObject([{ state: "broken", est_usd: null }]);
  expect(speech.hearing("nobody", {}, {})).toBeUndefined();
  expect(await speech.voices("openai", "", undefined, {})).toEqual({ reachable: false, reason: "unavailable" });
});
