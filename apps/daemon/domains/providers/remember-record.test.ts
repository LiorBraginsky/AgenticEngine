import { test, expect } from "bun:test";
import { RememberRecord } from "./remember-record.js";

const ok = (factId?: string) => ({ ok: true as const, action: "remember" as const, message: "Remembered.", ...(factId === undefined ? {} : { factId }) });

test("only a remember that created a fact is kept; a replace is recorded as replaced, never as made", () => {
  const r = new RememberRecord(new Map([[1, "old"], [2, "other"]]));
  r.note("memory_remember", { fact: "lives in Munich", replaces_ordinal: 1, expected_text: "lives in Berlin" }, ok("old"));
  r.note("memory_remember", { fact: "plays go" }, ok("new"));
  r.note("memory_remember", { fact: "plays go again" }, ok("new")); // existed before the call
  r.note("memory_remember", { fact: "shown fact" }, ok("other")); // a fact shown this turn
  r.note("memory_remember", { fact: "pinned stands", replaces_ordinal: 2, expected_text: "x" }, ok("competing"));
  r.note("memory_remember", { fact: "deduped" }, ok());
  r.note("memory_forget", { ordinal: 2, expected_text: "x" }, { ok: true, action: "forget", factId: "other", message: "" });
  r.note("memory_remember", { fact: "refused" }, { ok: false, code: "duplicate", message: "" });
  expect(r.made).toEqual([{ factId: "new", text: "plays go" }, { factId: "competing", text: "pinned stands" }]);
  expect(r.replaced).toEqual(["old"]);
});
