import { expect, test } from "bun:test";
import { createSocketHandlers, type SocketDeps } from "./conversation-socket.js";

function socket(begin: () => Promise<unknown>) {
  let running = 0;
  const seen: string[] = [];
  const note = (what: string): void => void seen.push(`${what}: ${running}`);
  const handlers = createSocketHandlers({
    voiceHub: { enabled: false, spoken: () => false, inputOf: () => undefined },
    lifecycle: { beginTurn: () => (note("begin"), begin()), bindSession: () => undefined, threadForSession: () => "th", endTurn: () => note("end") },
    idleConsolidator: { cancel: () => undefined, touch: () => undefined },
    trace: { record: () => undefined },
    providerModel: new WeakMap(),
    activeProvider: () => ({ id: "fake", advance: () => (note("answer"), Promise.resolve({ ok: true, finalText: "", outbound: [], nextState: { phase: "done", session_id: "s", messages: [] } })) }),
    memoryActionsActive: () => false,
    conversationTurn: () => {
      running++;
      return () => void running--;
    },
  } as unknown as SocketDeps);
  const ws = { data: { sessionIds: new Set() }, send: () => 0 } as unknown as Parameters<typeof handlers.message>[0];
  return { seen, running: () => running, say: () => handlers.message(ws, JSON.stringify({ type: "session_start", trigger: "user", text: "hi", client_session_id: "c1" })) };
}

test("a turn counts as running from before its conversation is read", async () => {
  const s = socket(() => Promise.resolve({ threadId: "th", priorMessages: [], injectedFactIds: [] }));
  await s.say();
  expect(s.seen).toStrictEqual(["begin: 1", "answer: 1", "end: 0"]);
  expect(s.running()).toBe(0);
});

test("a turn that could not begin does not count as running any more", async () => {
  const s = socket(() => Promise.reject(new Error("no database")));
  await s.say();
  expect(s.seen).toStrictEqual(["begin: 1"]);
  expect(s.running()).toBe(0);
});
