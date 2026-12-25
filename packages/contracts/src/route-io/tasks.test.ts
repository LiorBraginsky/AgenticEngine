import { describe, expect, test } from "bun:test";
import { checkReply } from "./index.js";
import { TASK_MESSAGE_MAX_CHARS, TaskAnswerRequest, TaskAsk, TaskContinueRequest, TaskMessageRequest, type TaskRow } from "./tasks.js";

const text = { text: "x", truncated: false };
const ASKS: Record<TaskAsk["kind"], TaskAsk> = {
  start: { kind: "start", starts: "task", text: "Compare three apps", folder: null },
  file: { kind: "file", path: "/u/Documents/a.md", exists: false, cloud: true, content: text },
  folder: { kind: "folder", path: "/u/demo", cloud: false },
  internet: { kind: "internet", folder: "/u/demo", lasting: true },
  connector: { kind: "connector", connector: "Mail", tool: "send", input: text, why: "destructive" },
  change: { kind: "change", path: "/u/demo/a.md", folder: "/u/demo", action: "change", diff: { text: "-a\n+b", truncated: true } },
  command: { kind: "command", argv: ["bun", "test"], folder: "/u/demo", cwd: "/u/demo/web", internet: false },
  plan: { kind: "plan", plan: "Some AI" },
  move: { kind: "move", to: "Some AI" },
};
const row = (over: Partial<TaskRow> = {}): TaskRow => ({
  id: "0b5c2f3e-8a3b-4c1d-9e2f-1a2b3c4d5e6f",
  title: "Compare",
  status: "working",
  reason: null,
  retryAt: null,
  doing: { tool: "read_page", target: "https://a.example" },
  resultLine: null,
  cost: { usd: null, unknownCalls: 0 },
  card: null,
  createdAt: 1,
  updatedAt: 1,
  endedAt: null,
  ...over,
});

describe("the tasks replies", () => {
  test("a waiting row carries each of the seven cards unchanged", () => {
    for (const ask of Object.values(ASKS)) {
      const body = { mode: "auto", tasks: [row({ status: "waiting", doing: null, card: { n: 3, hash: "h", answers: ["deny", "once"], ask } })] };
      expect(checkReply("tasks.list", 200, body)).toEqual({ ok: true, data: body });
    }
    expect(TaskAsk.options).toHaveLength(Object.keys(ASKS).length);
  });

  test("an opened task gives what the person wrote, its steps as data, the result and the open card", () => {
    const line = { status: "done", tool: null, target: null, text: null } as const;
    const body = {
      task: row({ status: "waiting", card: { n: 4, hash: "h", answers: ["deny", "always", "once"], ask: ASKS.file } }),
      result: null,
      steps: [
        { ...line, n: 1, kind: "user", text: "Compare three apps" },
        { ...line, n: 2, kind: "model" },
        { ...line, n: 3, kind: "tool", tool: "read_page", target: "a.example" },
        { ...line, n: 4, kind: "tool", status: "waiting", tool: "write_file", target: "a.md" },
      ],
    };
    expect(checkReply("tasks.view", 200, body)).toEqual({ ok: true, data: body });
  });

  test("an unknown state, mode or card kind is not a reply", () => {
    const bad = [
      { mode: "auto", tasks: [{ ...row(), status: "paused" }] },
      { mode: "yolo", tasks: [] },
      { mode: "auto", tasks: [{ ...row(), card: { n: 1, hash: "h", answers: ["once"], ask: { kind: "delete", path: "/a" } } }] },
    ];
    for (const body of bad) expect(checkReply("tasks.list", 200, body).ok).toBe(false);
  });

  test("a paused row may say why, and need not", () => {
    const ok = (pausedBy: unknown): boolean => checkReply("tasks.stop", 200, { task: { ...row({ retryAt: 5 }), pausedBy } }).ok;
    expect([undefined, null, "offline", "busy", "away", "limit", "asleep"].map(ok)).toEqual([true, true, true, true, true, true, false]);
  });

  test("an unknown cost is null, not a missing or negative number", () => {
    const reply = (cost: unknown): boolean => checkReply("tasks.stop", 200, { task: { ...row(), cost } }).ok;
    expect([reply({ usd: null, unknownCalls: 1 }), reply({ unknownCalls: 1 }), reply({ usd: -1, unknownCalls: 0 })]).toEqual([true, false, false]);
  });
});

describe("the tasks requests", () => {
  test("an answer names the step, the hash the card showed and one of the four answers, and nothing else", () => {
    const good = { n: 2, hash: "h", answer: "once" };
    expect(TaskAnswerRequest.safeParse(good).success).toBe(true);
    for (const bad of [{ ...good, hash: "" }, { n: 2, answer: "once" }, { ...good, answer: "yes" }, { ...good, n: 0 }, { ...good, mode: "bypass" }]) {
      expect({ bad, ok: TaskAnswerRequest.safeParse(bad).success }).toEqual({ bad, ok: false });
    }
  });

  test("continue takes no model, the main model (null) or a named one", () => {
    expect([{}, { model: null }, { model: "v:m" }, { model: "" }, { model: 1 }].map((b) => TaskContinueRequest.safeParse(b).success)).toEqual([true, true, true, false, false]);
  });

  test("a message has text up to the limit", () => {
    expect(["hi", "  ", "x".repeat(TASK_MESSAGE_MAX_CHARS + 1)].map((t) => TaskMessageRequest.safeParse({ text: t }).success)).toEqual([true, false, false]);
  });
});
