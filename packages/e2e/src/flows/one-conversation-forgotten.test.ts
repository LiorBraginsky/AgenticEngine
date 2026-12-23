import { afterAll, beforeAll, expect, test } from "bun:test";
import { MemoryStore } from "../../../../apps/daemon/domains/memory/index.js";
import { Installation, localModelSettings, type Daemon } from "../safety-net/harness.js";
import { lastUserText, ScriptedModel } from "../safety-net/scripted-model.js";
import { requestOfTurn } from "../../../../test-setup/turn-request.js";

const KEPT = "my sister is called Dana";
const REDACTED = "[forgotten]";
const ERASED = "the surprise party is on Friday";

let model: ScriptedModel | undefined;
let inst: Installation | undefined;

afterAll(async () => {
  await inst?.dispose();
  await model?.stop();
});

function writeForgottenThread(store: MemoryStore, threadId: string): void {
  const db = store.rawDb();
  const ids = (db.query("SELECT id FROM messages WHERE thread_id = ?").all(threadId) as { id: string }[]).map((r) => r.id);
  db.transaction(() => {
    for (const id of ids) {
      db.query(
        "INSERT INTO mutations (id, target_message_id, kind, actor, reason, replacement_content, authored_by, created_at) VALUES (?, ?, 'tombstone', 'user', 'thread_forget', NULL, 'human', ?)",
      ).run(crypto.randomUUID(), id, Date.now());
      db.query("UPDATE messages SET content = ? WHERE id = ?").run(REDACTED, id);
      store.deleteMessageDerived(id);
    }
    db.query("UPDATE threads SET status = 'forgotten', title = NULL WHERE thread_id = ?").run(threadId);
  })();
  if (ids.length > 0) store.redactMirrorMessage(threadId, new Set(ids));
}

async function say(d: Daemon, text: string, threadId?: string): Promise<string> {
  const main = await d.openMain();
  try {
    return (await main.turn(text, threadId === undefined ? {} : { threadId })).text;
  } finally {
    await main.close();
  }
}

let run: {
  history: string[];
  answer: string;
  threadsAfter: { title?: string | null; status?: string }[];
  conversation: string[];
  husk: { status: string; contents: string[] };
};

beforeAll(async () => {
  model = new ScriptedModel((req) => ({ text: `heard: ${lastUserText(req)}` }));
  inst = new Installation({ settings: localModelSettings(model.baseUrl) });
  const d1 = await inst.start();
  const kept = crypto.randomUUID();
  const erased = crypto.randomUUID();
  await say(d1, KEPT, kept);
  await say(d1, ERASED, erased);
  await inst.stop();

  const store = new MemoryStore({ dataDir: inst.dataDir });
  try {
    writeForgottenThread(store, erased);
  } finally {
    store.close();
  }

  const d2 = await inst.start();
  const answer = await say(d2, "what do you know so far?");
  const asked = requestOfTurn(model.chats(), "what do you know so far?");
  const threads = await d2.api<{ threads: { title?: string | null; status?: string }[] }>("GET", "/memory/threads");
  const conversation = await d2.api<{ messages: { content: string }[] }>("GET", "/memory/conversation");
  await inst.stop();
  const db = new MemoryStore({ dataDir: inst.dataDir });
  try {
    const raw = db.rawDb();
    const status = (raw.query("SELECT status FROM threads WHERE thread_id = ?").get(erased) as { status: string } | null)?.status ?? "missing";
    const contents = (raw.query("SELECT content FROM messages WHERE thread_id = ?").all(erased) as { content: string }[]).map((m) => m.content);
    run = {
      history: asked.messages.filter((m) => m.role === "user" || m.role === "assistant").map((m) => m.content),
      answer,
      threadsAfter: threads.body.threads,
      conversation: conversation.body.messages.map((m) => m.content),
      husk: { status, contents },
    };
  } finally {
    db.close();
  }
}, 40_000);

test("F14 after a restart the latest conversation that is not forgotten goes on; the forgotten one never comes back", () => {
  expect(run.history).toEqual([KEPT, `heard: ${KEPT}`, "what do you know so far?"]);
  expect(run.answer).toBe("heard: what do you know so far?");
  expect(run.conversation).toContain(KEPT);
  expect(run.conversation).toContain("what do you know so far?");
  expect(JSON.stringify(run.conversation)).not.toContain(ERASED);
  expect(JSON.stringify(run.threadsAfter)).not.toContain(ERASED);
  expect(run.husk.status).toBe("forgotten");
  expect(run.husk.contents.join(" ")).not.toContain(ERASED);
  expect(run.husk.contents).not.toContain("what do you know so far?");
});
