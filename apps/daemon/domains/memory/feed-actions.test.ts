import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { feedActions } from "./feed-actions.js";
import { MemoryStore } from "./store.js";

test("a reply without records offers Undo only for the fact its own remember made, never for another fact of the same text", () => {
  const dir = mkdtempSync(join(tmpdir(), "feed-actions-ram-"));
  const store = new MemoryStore({ dataDir: dir });
  try {
    const text = "likes oolong tea";
    const insert = () => store.insertFact(
      { fact: text, canonical: text, provenance: "thread:t", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "machine", topics: [] },
      "test",
    );
    const thread = store.createThread();
    const own = insert();
    store.recordMemoryActionEvent({ thread_id: thread, action: "remember", outcome: "applied", fact_text: text, actor: "agent" });
    const [, reply] = store.appendMessages(thread, [{ role: "user", content: "remember it" }, { role: "assistant", content: "Done." }], "s1");
    const actions = () => feedActions(
      store,
      [{ id: reply!, threadId: thread, role: "assistant", turnIndex: 1, hidden: false }],
      { remembered: () => [{ factId: own, text }] },
    ).get(reply!);
    expect(actions()).toEqual([{ kind: "remembered", text, fact_id: own }]);
    store.deleteFactById(own);
    insert();
    expect(actions()).toEqual([{ kind: "remembered" }]);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
