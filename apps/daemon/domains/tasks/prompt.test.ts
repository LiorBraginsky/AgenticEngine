import { describe, expect, test } from "bun:test";
import type { ModelMessage } from "../models/index.js";
import { buildPrompt, type PromptInput } from "./prompt.js";
import type { TaskStep } from "./store.js";

const ME = "v:m";
const base = { taskId: "t", status: "done", name: null, callId: null, input: null, output: null, ask: null, askHash: null, answer: null, attempts: 0, modelRef: null, createdAt: 0, endedAt: 0 } as const;
const user = (n: number, text: string): TaskStep => ({ ...base, n, kind: "user", input: JSON.stringify({ text }) });
const model = (n: number, output: string, input: string | null = null, modelRef = ME): TaskStep => ({ ...base, n, kind: "model", output, input, modelRef });
const tool = (n: number, output: string, args: unknown = { path: "a" }): TaskStep => ({ ...base, n, kind: "tool", name: "read", callId: `c${n}`, input: JSON.stringify(args), output: JSON.stringify({ text: output }) });
const build = (steps: TaskStep[], over: Partial<PromptInput> = {}) => buildPrompt({ steps, modelRef: ME, budgetChars: 10_000, fixedChars: 0, ...over });
const all = (messages: ModelMessage[] | undefined): string => JSON.stringify(messages);

function work(units: number, chars: number): TaskStep[] {
  return [user(1, "the brief"), ...Array.from({ length: units }, (_, i) => [model(2 * i + 2, `m${i}`), tool(2 * i + 3, `r${i}-${"x".repeat(chars)}`)]).flat()];
}

describe("what the model is sent", () => {
  test("over the budget the oldest results and arguments become pointers; the brief and the last step stay", () => {
    const sent = build(work(12, 1_000));
    expect(sent!.chars).toBeLessThanOrEqual(10_000);
    const text = all(sent!.messages);
    expect(sent!.messages[0]).toEqual({ role: "user", content: "the brief" });
    expect(text).toContain("[step 3 is hidden; read_result(3) shows it]");
    expect(text).not.toContain("r0-");
    expect(text).toContain("r11-");
  });

  test("steps are hidden in batches, so most calls keep the beginning of the call before them", () => {
    let kept = 0;
    let before: ModelMessage[] = [];
    for (let units = 1; units <= 30; units++) {
      const { messages } = build(work(units, 1_000))!;
      if (JSON.stringify(messages.slice(0, before.length)) === JSON.stringify(before)) kept++;
      before = messages;
    }
    expect(kept).toBeGreaterThanOrEqual(22);
  });

  test("one result takes at most an eighth of the budget and says how to read the rest", () => {
    const sent = build([user(1, "b"), model(2, ""), tool(3, "x".repeat(5_000))]);
    expect(all(sent!.messages)).toContain(`${"x".repeat(1_250)}\\n[cut after 1250 of 5000 characters; read_result(3) shows the rest]`);
    expect(all(sent!.messages)).not.toContain("x".repeat(1_251));
  });

  test("a very long task drops whole old steps but never what the person said", () => {
    const steps = work(400, 10);
    steps.splice(101, 0, { ...user(900, "use euros"), n: 101.5 });
    const sent = build(steps);
    expect(sent!.chars).toBeLessThanOrEqual(10_000);
    const said = sent!.messages.filter((m) => m.role === "user").map((m) => (m.role === "user" ? m.content : ""));
    expect(said).toEqual(["the brief", "[older steps are hidden; read_result(step number) shows one]", "use euros"]);
    expect(all(sent!.messages)).toContain("r399-");
  });

  test("every call keeps its result next to it, whatever is hidden", () => {
    for (const units of [1, 5, 12, 60, 400]) {
      const { messages } = build(work(units, 300))!;
      for (const [i, m] of messages.entries()) {
        if (m.role !== "assistant" || !m.toolCalls) continue;
        const next = messages[i + 1];
        expect(next?.role === "tool" ? next.results.map((r) => r.callId) : []).toEqual(m.toolCalls.map((c) => c.id));
      }
    }
  });

  test("very large arguments become a pointer, so a long file that was written does not end the task", () => {
    const sent = build([user(1, "b"), model(2, ""), tool(3, "written", { content: "x".repeat(20_000) })]);
    expect(sent!.messages[1]).toMatchObject({ toolCalls: [{ input: { hidden: "[step 3 is hidden; read_result(3) shows it]" } }] });
    expect(all(sent!.messages)).toContain("written");
  });

  describe("the model's own thoughts", () => {
    const thought = (text: string) => [{ text, afterChars: 0, afterCalls: 0, replay: { vendor: { sig: "s" } } }];
    const first = (sent: ReturnType<typeof build>) => sent!.messages.find((m) => m.role === "assistant");
    const bare = (sent: ReturnType<typeof build>) => sent!.messages.map((m) => (m.role === "assistant" ? { ...m, thoughts: undefined } : m));

    test("go back with the step they belong to, but not to another model", () => {
      const thoughts = new Map([[2, thought("why")]]);
      expect(first(build(work(1, 10), { thoughts }))).toMatchObject({ thoughts: thought("why") });
      expect(all(build(work(1, 10), { modelRef: "v:other", thoughts })!.messages)).not.toContain("why");
    });

    test("are let go in batches, so most calls keep the beginning of the call before them", () => {
      const thoughts = new Map(Array.from({ length: 40 }, (_, i) => [2 * i + 2, thought(`t${i}-${"y".repeat(600)}`)] as const));
      let same = 0;
      let before: ModelMessage[] = [];
      for (let units = 1; units <= 40; units++) {
        const { messages } = build(work(units, 50), { thoughts })!;
        if (JSON.stringify(messages.slice(0, before.length)) === JSON.stringify(before)) same++;
        before = messages;
      }
      expect(all(before)).not.toContain("t0-");
      expect(same).toBeGreaterThanOrEqual(30);
    });

    test.each([
      ["the oldest go first, down to half the room", [2_800, 2_800, 2_800, 2_800], ["t8-"]],
      ["one that is too large stays out with everything older", [10, 10, 10, 11_000], []],
      ["a large newest one pushes out only older ones", [3_000, 3_000, 3_000, 8_000], ["t8-"]],
    ] as [string, number[], string[]][])("take only the room that is left and never hide a step: %s", (_name, sizes, sentBack) => {
      const thoughts = new Map(sizes.map((size, i) => [2 * i + 2, thought(`t${2 * i + 2}-${"y".repeat(size)}`)] as const));
      const sent = build(work(4, 10), { thoughts });
      expect([...all(sent!.messages).matchAll(/t\d-/g)].map(String)).toEqual(sentBack);
      expect(bare(sent)).toEqual(bare(build(work(4, 10))));
    });
  });

  test("a message the person did not let through is not sent", () => {
    expect(build([user(1, "b"), { ...user(2, "from a page"), answer: "deny" }])!.messages).toEqual([{ role: "user", content: "b" }]);
  });

  test("when the brief and one step do not fit there is no prompt", () => {
    expect(build([user(1, "b".repeat(9_999))])).toBeUndefined();
    expect(build([user(1, "b")], { fixedChars: 10_000 })).toBeUndefined();
  });

  test("steps of another model go as plain text; the vendor's own data goes back only to the model that made it", () => {
    const steps = [user(1, "b"), model(2, "look", JSON.stringify({ replay: { "0": { vendor: { sig: "s" } } } })), tool(3, "content")];
    expect(build(steps)!.messages[1]).toEqual({ role: "assistant", content: "look", toolCalls: [{ id: "c3", name: "read", input: { path: "a" }, replay: { vendor: { sig: "s" } } }] });
    expect(build(steps, { modelRef: "v:other" })!.messages.slice(1)).toEqual([
      { role: "assistant", content: "look" },
      { role: "user", content: '[Tools used so far and what they returned]\nread {"path":"a"}\ncontent' },
    ]);
  });
});
