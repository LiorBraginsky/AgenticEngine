import type { TaskAnswer, TaskAsk, TaskCard, TaskRow } from "@agentic/contracts";

export const NOW = 1_800_000_000_000;
const MINUTE = 60_000;
export const idOf = (n: number): string => `11111111-1111-4111-8111-${String(n).padStart(12, "0")}`;

export function task(n: number, over: Partial<TaskRow> = {}): TaskRow {
  return {
    id: idOf(n),
    title: "Compare three note apps",
    status: "working",
    reason: null,
    retryAt: null,
    pausedBy: null,
    doing: null,
    resultLine: null,
    cost: { usd: 0.14, unknownCalls: 0 },
    card: null,
    createdAt: NOW - 10 * MINUTE,
    updatedAt: NOW - 2 * MINUTE,
    endedAt: null,
    ...over,
  };
}

export const FILE_ASK: Extract<TaskAsk, { kind: "file" }> = {
  kind: "file",
  path: "/Users/dana/Documents/Note apps comparison.md",
  exists: false,
  cloud: false,
  content: { text: "# Note apps\n\nBear, Obsidian and Apple Notes.", truncated: false },
};

export const card = (ask: TaskAsk = FILE_ASK, answers: TaskAnswer[] = ["deny", "always", "once"], over: Partial<TaskCard> = {}): TaskCard => ({ n: 4, hash: "hash-a", answers, ask, ...over });

export const asking = (n: number, over: Partial<TaskCard> = {}): TaskRow => task(n, { status: "waiting", card: card(FILE_ASK, ["deny", "always", "once"], over) });
