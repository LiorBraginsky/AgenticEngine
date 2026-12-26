import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EngineSays } from "./engine-says.js";
import { DumbTailProvider } from "./providers/dumb-tail-provider.js";
import { RuleBasedScanner } from "./scanner/memory-scanner.js";
import { lastRepliesToSpeech } from "./spoken-replies.js";
import { MemoryStore } from "./store.js";
import { ThreadLifecycle } from "./thread-lifecycle.js";
import { WriteGate } from "./write-gate.js";

test("only answers to what the person said aloud, newest first: no answers to typed words and no task news", async () => {
  const store = new MemoryStore({ dataDir: mkdtempSync(join(tmpdir(), "spoken-")) });
  const gate = new WriteGate(store, new RuleBasedScanner());
  const life = new ThreadLifecycle(store, gate, new DumbTailProvider());
  const talk = async (text: string, input: "voice" | "text", reply: string): Promise<void> => {
    const { threadId, priorMessages } = await life.beginTurn({ type: "session_start", trigger: "user", text });
    const session = crypto.randomUUID();
    life.bindSession(session, threadId, priorMessages.length, input);
    life.endTurn(threadId, session, [...priorMessages, { role: "user", content: text }, { role: "assistant", content: reply }]);
  };
  await talk("a", "voice", "first");
  await talk("b", "voice", "second");
  new EngineSays(store, gate).say("a task is ready");
  await talk("c", "text", "typed");
  expect(lastRepliesToSpeech(store, 5)).toStrictEqual(["second", "first"]);
  expect(lastRepliesToSpeech(store, 1)).toStrictEqual(["second"]);
  store.close();
});
