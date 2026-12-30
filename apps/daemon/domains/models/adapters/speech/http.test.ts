import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { z } from "zod";
import { ModelLedger } from "../../ledger.js";
import { SpeechServices, type SpeechAdapter, type SpeechRefusal } from "../../speech.js";
import { askJson } from "./http.js";

const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

const WRONG_KEY = "The key is wrong.";
const NO_CREDIT = "The account is empty.";
const rule: SpeechRefusal = (status, body) => {
  if (status !== 400) return undefined;
  return body.includes(WRONG_KEY) ? "key_refused" : body.includes(NO_CREDIT) ? "no_credit" : undefined;
};

function faultOf(reply: Response, refusal?: SpeechRefusal): Promise<unknown> {
  const adapter: SpeechAdapter = {
    id: "fake",
    label: "Fake",
    secret: () => null,
    hearModel: () => "ears-1",
    hear: (_pcm, _opts, call) => askJson(call, "https://fake.invalid/hear", {}, z.object({ text: z.string(), lang: z.string() }), 1_000),
    ...(refusal ? { refusal } : {}),
  };
  const db = new Database(":memory:");
  closers.push(() => db.close());
  const speech = new SpeechServices({ adapters: [adapter], ledger: new ModelLedger(db), fetch: () => Promise.resolve(reply) });
  return speech.hearing("fake", {}, {})?.hear(new Int16Array([1])).then(() => "ok", (e: Error & { code: string }) => `${e.code} ${e.message}`) ?? Promise.resolve("deaf");
}

test("a service's own words tell a wrong key and an empty account from a bad request", async () => {
  expect(await faultOf(new Response(WRONG_KEY, { status: 400 }), rule)).toBe("refused refused");
  expect(await faultOf(new Response(NO_CREDIT, { status: 400 }), rule)).toBe("limit limit");
  expect(await faultOf(new Response("No such voice.", { status: 400 }), rule)).toBe("failed failed");
});

test.each([[400, "failed"], [401, "refused"], [402, "limit"], [429, "limit"], [500, "failed"]] as const)("without a rule of its own, or with one that knows nothing, status %p means %p", async (status, code) => {
  expect(await faultOf(new Response(WRONG_KEY, { status }))).toBe(`${code} ${code}`);
  expect(await faultOf(new Response("Something else.", { status }), rule)).toBe(`${code} ${code}`);
});

test.each([[400, "failed"], [401, "refused"], [429, "limit"]] as const)("a refusal %p that is too long or breaks off is judged by its status, and its line is closed", async (status, code) => {
  let closed = false;
  let left = 60;
  const long = new ReadableStream<Uint8Array>({
    pull: (c) => (left-- > 0 ? c.enqueue(new TextEncoder().encode(WRONG_KEY.repeat(1_000))) : c.close()),
    cancel: () => void (closed = true),
  });
  expect(await faultOf(new Response(long, { status }), rule)).toBe(`${code} ${code}`);
  expect(closed).toBe(true);
  const broken = new ReadableStream<Uint8Array>({ pull: (c) => c.error(new Error(WRONG_KEY)) });
  expect(await faultOf(new Response(broken, { status }), rule)).toBe(`${code} ${code}`);
});
