import { expect, test } from "bun:test";
import {
  APPROVAL_TTL_MS,
  ARGS_SUMMARY_MAX_CHARS,
  MAX_PENDING_TOTAL,
  PendingApprovals,
  classifyAnswer,
  normalizeAnswer,
  summarizeArguments,
  type NewApproval,
} from "./approvals.js";

function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

const call = (threadId: string | undefined, toolName = "delete_file"): NewApproval => ({
  threadId,
  connectorId: "fixture",
  connectorName: "Fixture",
  toolName,
  arguments: { path: "/tmp/x" },
});

test("pending store: create → take once (single use); a second take and an unknown id are undefined", () => {
  const store = new PendingApprovals();
  const a = store.create(call("t1"));
  expect(a.id).toMatch(/^[0-9a-f-]{36}$/);
  expect(store.take(a.id)).toMatchObject({ id: a.id, threadId: "t1", connectorId: "fixture", toolName: "delete_file", arguments: { path: "/tmp/x" } });
  expect(store.take(a.id)).toBeUndefined();
  expect(store.take(crypto.randomUUID())).toBeUndefined();
});

test("pending store: the arguments are a copy (a later change by the caller does not alter the pending call)", () => {
  const store = new PendingApprovals();
  const args: Record<string, unknown> = { path: "/tmp/x" };
  const a = store.create({ ...call("t1"), arguments: args });
  args["path"] = "/etc/passwd";
  expect(store.take(a.id)!.arguments).toEqual({ path: "/tmp/x" });
});

test("pending store: TTL 10 min — fresh just before, gone at the deadline (take and forThread)", () => {
  const c = clock();
  const store = new PendingApprovals(c.now);
  const a = store.create(call("t1"));
  const b = store.create(call("t2"));
  c.advance(APPROVAL_TTL_MS - 1);
  expect(store.forThread("t1").map((x) => x.id)).toEqual([a.id]);
  expect(store.take(a.id)?.id).toBe(a.id);
  c.advance(1);
  expect(store.forThread("t2")).toEqual([]);
  expect(store.take(b.id)).toBeUndefined();
  expect(store.size).toBe(0);
});

test("pending store: scoped by thread; a newer approval in the same thread replaces the older one", () => {
  const store = new PendingApprovals();
  const a1 = store.create(call("t1"));
  const b1 = store.create(call("t2"));
  expect(store.forThread("t1").map((x) => x.id)).toEqual([a1.id]);
  expect(store.forThread("t2").map((x) => x.id)).toEqual([b1.id]);
  expect(store.forThread("t3")).toEqual([]);
  const a2 = store.create(call("t1", "send_mail"));
  expect(store.forThread("t1").map((x) => x.id)).toEqual([a2.id]);
  expect(store.take(a1.id)).toBeUndefined();
  expect(store.forThread("t2").map((x) => x.id)).toEqual([b1.id]);
});

test("pending store: approvals without a thread never match a thread; the total is bounded (oldest dropped)", () => {
  const store = new PendingApprovals();
  const lone = store.create(call(undefined));
  const lone2 = store.create(call(undefined));
  expect(store.size).toBe(2);
  expect(store.forThread("undefined")).toEqual([]);
  for (let i = 0; i < MAX_PENDING_TOTAL; i++) store.create(call(`t${i}`));
  expect(store.size).toBe(MAX_PENDING_TOTAL);
  expect(store.take(lone.id)).toBeUndefined();
  expect(store.take(lone2.id)).toBeUndefined();
  expect(store.forThread(`t${MAX_PENDING_TOTAL - 1}`)).toHaveLength(1);
});

test("matcher: short affirmatives in uk / ru / en / surzhyk, with punctuation, case and fillers", () => {
  for (const yes of [
    "так", "Так!", "  так.  ", "да", "Да, давай", "ага", "угу", "yes", "Yes.", "OK", "ok!", "окей", "ок", "давай",
    "дозволяю", "Підтверджую", "подтверждаю", "go ahead", "Go ahead!", "так, давай", "yes please", "ок, будь ласка",
    "так давай роби", "ok давай", "да, конечно", "sure", "do it", "звісно", "окі",
  ]) {
    expect([yes, classifyAnswer(yes)]).toEqual([yes, "yes"]);
  }
});

test("matcher: short negatives", () => {
  for (const no of ["ні", "Ні.", "нет", "no", "No!", "скасуй", "cancel", "не треба", "не надо", "nope", "ні, дякую", "стоп", "отмена", "don't"]) {
    expect([no, classifyAnswer(no)]).toEqual([no, "no"]);
  }
});

test("matcher: anything longer, mixed or conditional stays unclear (the approval stays pending)", () => {
  for (const other of [
    "", "   ", "!!!", "так, але спочатку покажи файл", "так але", "yes but first show me", "да нет", "так ні", "не роби",
    "що це?", "what is this", "please", "будь ласка", "так так так так так", "yes yes yes yes yes", "так, видали інший файл",
    "дозволяю видалити все", "ok google", "no wait yes",
  ]) {
    expect([other, classifyAnswer(other)]).toEqual([other, "unclear"]);
  }
});

test("normalizeAnswer: NFKC, lowercase, punctuation and symbols dropped, apostrophes unified", () => {
  expect(normalizeAnswer("  ТАК!!! 👍 ")).toBe("так");
  expect(normalizeAnswer("Don’t")).toBe("don't");
  expect(normalizeAnswer("ｙｅｓ")).toBe("yes");
});

test("summarizeArguments: key: value lines, plain text, long values whole", () => {
  expect(summarizeArguments({})).toBe("(no arguments)");
  expect(summarizeArguments({ path: "/tmp/x", n: 3, deep: { a: [1, 2] } })).toBe('path: /tmp/x\nn: 3\ndeep: {"a":[1,2]}');
  expect(summarizeArguments({ html: "<img src=x onerror=alert(1)>" })).toBe("html: <img src=x onerror=alert(1)>");
  const body = `${"word ".repeat(2000)}the end`;
  const letter = summarizeArguments({ to: "ana@example.com", body, bcc: "bo@example.com" });
  expect(letter.split("\n")[0]).toBe("3 arguments, 10,045 characters: to, body, bcc");
  expect(letter).toContain(`\nbody: ${body}\nbcc: bo@example.com`);
});

test("summarizeArguments: over the limit every name stays and the first line counts what is missing", () => {
  const args = { to: "ana@example.com", body: "x".repeat(ARGS_SUMMARY_MAX_CHARS), bcc: "bo@example.com" };
  const text = summarizeArguments(args);
  const kept = /x{2,}/.exec(text)![0].length;
  const missing = (ARGS_SUMMARY_MAX_CHARS - kept).toLocaleString("en-US");
  expect(text.split("\n").slice(0, 2)).toEqual([`Too long to show in full: ${missing} characters not shown.`, "3 arguments, 100,038 characters: to, body, bcc"]);
  expect(text).toContain(`x… (${missing} more characters not shown)`);
  expect(text.endsWith("\nbcc: bo@example.com")).toBe(true);
  expect(text.length).toBeLessThan(ARGS_SUMMARY_MAX_CHARS);
});

test("summarizeArguments: hidden and direction-changing characters show, and a value cannot look like another argument", () => {
  expect(summarizeArguments({ "na\u200Bme": "a\u202Eb\u0000c", deep: { x: "\u2066" } })).toBe('na\uFFFDme: a\uFFFDb\uFFFDc\ndeep: {"x":"\uFFFD"}');
  expect(summarizeArguments({ body: "Hello\nto: ana@example.com" })).toBe("body: Hello\n  to: ana@example.com");
  expect(summarizeArguments({ note: "Привіт 👩‍💻 ❤️" })).toBe("note: Привіт 👩‍💻 ❤️");
});
