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
import { fakeOpenAIFetch } from "../models/testing/fake-openai-fetch.js";
import { ConsolidationHook } from "./consolidation-hook.js";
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

const factTexts = (): string[] => store.readDistilledFacts(50).map((f) => f.fact);

test("no memory-role key and a keyless brain: distillation runs on the brain's connection and stores distilled facts", async () => {
  const fake = fakeOpenAIFetch([{ text: JSON.stringify(DISTILLED) }]);
  const { hook, thread } = setUp(fake.fetch);

  await hook.dismiss([thread]);

  expect(fake.requests.length).toBe(1);
  expect(fake.requests[0]!.url.startsWith("http://127.0.0.1:11434/v1")).toBe(true);
  expect(factTexts()).toEqual(["User lives in Lviv"]);
  expect(factTexts()).not.toContain(SAID);
});

test("a model call that cannot be made writes nothing, keeps the watermark, and a later run distils the messages", async () => {
  const fake = fakeOpenAIFetch([{ status: 401 }, { text: JSON.stringify(DISTILLED) }]);
  const { hook, thread } = setUp(fake.fetch);
  const before = store.readThreadDistillState(thread);
  const err = spyOn(console, "error").mockImplementation(() => {});
  try {
    await expect(hook.dismiss([thread])).rejects.toThrow("model call failed");
    const lines = err.mock.calls.map((c) => c.map(String).join(" "));
    const skipped = lines.filter((l) => l.includes("distillation skipped"));
    expect(skipped.length).toBe(1);
    expect(skipped[0]).not.toContain(SAID); // no message contents in the log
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

test("the memory role unset: a sign-in brain is used as is; a brain on the default memory model's vendor keeps that cheaper model", () => {
  expect(distillConnection({ AGENTIC_MODEL_BRAIN: "chatgpt:gpt-5" }).connection).toBe("brain");
  expect(distillConnection(LOCAL_BRAIN).connection).toBe("brain");
  expect(distillConnection({}).connection).toBe("memory");
});

test("the memory role set with a resolving credential is honoured", () => {
  const env = { ...LOCAL_BRAIN, AGENTIC_MODEL_MEMORY: "openai-compat:qwen3:8b@ollama" };
  expect(distillConnection(env, () => ({ ok: true }))).toEqual({ connection: "memory" });
});
