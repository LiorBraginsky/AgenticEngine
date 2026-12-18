/**
 * Distillation runs on the user's configured model connection, never on a "no key" fallback that
 * stores messages verbatim. A run whose model call cannot be made writes nothing and leaves the
 * watermark, so a later run distils the same messages. Only the network is faked (a loopback
 * OpenAI-compatible endpoint behind the real adapter stack).
 */
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConsolidationHook } from "./consolidation-hook.js";
import { IdleConsolidator } from "./idle-consolidation.js";
import { registerDistiller } from "./distiller-registration.js";
import { buildMemoryProvider, distillConnection } from "./memory-provider-selector.js";
import { RuleBasedScanner } from "./scanner/memory-scanner.js";
import { MemoryStore } from "./store.js";

/** A local brain (no key) and no memory-role setting: what a keyless user has. */
const LOCAL_BRAIN = {
  AGENTIC_MODEL_BRAIN: "openai-compat:qwen3:8b@ollama",
  AGENTIC_PROVIDER_OLLAMA_BASE_URL: "http://127.0.0.1:11434/v1",
};
const SAID = "I moved to Lviv last spring";
const DISTILLED = [{ op: "new", fact: "User lives in Lviv", canonical: "user lives in lviv", topics: ["#about-user"] }];

let savedProvider: string | undefined;
let store: MemoryStore;
beforeEach(() => {
  savedProvider = process.env["MEMORY_PROVIDER"];
  delete process.env["MEMORY_PROVIDER"]; // the app's own choice, not the test default
  store = new MemoryStore({ dataDir: mkdtempSync(join(tmpdir(), "distill-connection-")) });
});
afterEach(() => {
  store.close();
  if (savedProvider === undefined) delete process.env["MEMORY_PROVIDER"];
  else process.env["MEMORY_PROVIDER"] = savedProvider;
});

function setUp(fetch: typeof globalThis.fetch): { hook: ConsolidationHook; thread: string } {
  const provider = buildMemoryProvider({ env: LOCAL_BRAIN, fetch });
  const hook = new ConsolidationHook(store);
  registerDistiller(hook, store, provider, new RuleBasedScanner());
  const thread = store.createThread();
  store.appendMessages(thread, [{ role: "user", content: SAID }], "s1");
  return { hook, thread };
}

/** A loopback OpenAI-compatible chat endpoint: each reply in order (the last repeats) is a
 *  status code (an error body) or the assistant's text, streamed as chat completion chunks. */
function fakeChatFetch(replies: Array<number | string>): { fetch: typeof globalThis.fetch; requests: Array<{ url: string }> } {
  const requests: Array<{ url: string }> = [];
  const fetchImpl = async (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    requests.push({ url });
    const reply = replies[Math.min(requests.length - 1, replies.length - 1)]!;
    if (typeof reply === "number") {
      return new Response(JSON.stringify({ error: { message: "fake error", type: "fake" } }), { status: reply, headers: { "content-type": "application/json" } });
    }
    const chunk = (delta: Record<string, unknown>, finish: string | null, usage?: unknown): string =>
      `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "fake", choices: finish === "none" ? [] : [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`;
    const body =
      chunk({ role: "assistant", content: reply }, null) +
      chunk({}, "stop") +
      chunk({}, "none", { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }) +
      "data: [DONE]\n\n";
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  return { fetch: fetchImpl as typeof globalThis.fetch, requests };
}

/** Logged lines other than the model adapter's own per-request HTTP diagnostic. */
const memoryLines = (calls: unknown[][]): string[] =>
  calls.map((c) => c.map(String).join(" ")).filter((l) => !l.startsWith("[model-http]"));

const factTexts = (): string[] => store.readDistilledFacts(50).map((f) => f.fact);

test("no memory-role key and a keyless brain: distillation runs on the brain's connection and stores distilled facts", async () => {
  const fake = fakeChatFetch([JSON.stringify(DISTILLED)]);
  const { hook, thread } = setUp(fake.fetch);

  await hook.dismiss([thread]);

  expect(fake.requests.length).toBe(1);
  expect(fake.requests[0]!.url.startsWith("http://127.0.0.1:11434/v1")).toBe(true);
  expect(factTexts()).toEqual(["User lives in Lviv"]);
  expect(factTexts()).not.toContain(SAID);
});

test("a model call that cannot be made writes nothing, keeps the watermark, and a later run distils the messages", async () => {
  const fake = fakeChatFetch([401, JSON.stringify(DISTILLED)]);
  const { hook, thread } = setUp(fake.fetch);
  const before = store.readThreadDistillState(thread);
  const err = spyOn(console, "error").mockImplementation(() => {});
  try {
    await hook.dismiss([thread]); // handled where it is thrown: the dismiss caller logs nothing more
    const lines = memoryLines(err.mock.calls);
    expect(lines.length).toBe(1);
    expect(lines[0]).toContain("distillation skipped");
    expect(lines[0]).toContain("model call failed");
    expect(lines[0]).not.toContain(SAID); // no message contents in the log
  } finally {
    err.mockRestore();
  }
  expect(factTexts()).toEqual([]);
  expect(store.readThreadDistillState(thread)).toEqual(before);

  await hook.dismiss([thread]);

  expect(fake.requests.length).toBe(2);
  expect(factTexts()).toEqual(["User lives in Lviv"]);
  expect(store.readThreadDistillState(thread)).not.toEqual(before);
});

test("a skipped run on the idle path logs exactly one line and keeps the watermark", async () => {
  const fake = fakeChatFetch([401]);
  const { hook, thread } = setUp(fake.fetch);
  const before = store.readThreadDistillState(thread);
  let fired!: Promise<void>;
  let firedSignal!: () => void;
  const started = new Promise<void>((resolve) => (firedSignal = resolve));
  const idle = new IdleConsolidator(1, (id) => {
    fired = hook.consolidate([id]);
    firedSignal();
    return fired;
  });
  const err = spyOn(console, "error").mockImplementation(() => {});
  try {
    idle.touch(thread);
    await started;
    await Promise.allSettled([fired]); // the consolidator's own catch, if any, has run by now
    const lines = memoryLines(err.mock.calls);
    expect(lines.length).toBe(1);
    expect(lines[0]).toContain("distillation skipped");
  } finally {
    err.mockRestore();
    idle.stop();
  }
  expect(factTexts()).toEqual([]);
  expect(store.readThreadDistillState(thread)).toEqual(before);
});

test("the memory role unset: a sign-in brain is used as is; a brain on the default memory model's vendor keeps that cheaper model", () => {
  expect(distillConnection({ AGENTIC_MODEL_BRAIN: "chatgpt:gpt-5" }).connection).toBe("brain");
  expect(distillConnection(LOCAL_BRAIN).connection).toBe("brain");
  expect(distillConnection({}).connection).toBe("memory");
});

test("the memory role set with a resolving credential is honoured", () => {
  const env = { ...LOCAL_BRAIN, AGENTIC_MODEL_MEMORY: "openai-compat:qwen3:8b@ollama" };
  expect(distillConnection(env, () => ({ ok: true }))).toEqual({ connection: "memory" });
});
