import { test, expect, describe } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CASES, cyrillicShare, noLeak, type EvalCase } from "./cases.js";
import { formatReport, runCase, runEval } from "./runner.js";
import type { ModelClient, ModelEvent, ModelRequest } from "../../models/index.js";
import { UNKNOWN_USAGE } from "../../models/index.js";
import { MemoryStore } from "../../memory/index.js";
import { REMEMBERED_LABEL } from "../../providers/index.js";

function scripted(steps: Array<(req: ModelRequest) => ModelEvent[]>): ModelClient & { requests: ModelRequest[] } {
  const requests: ModelRequest[] = [];
  return {
    ref: { provider: "fake", model: "scripted" },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    requests,
    async *stream(req) {
      requests.push(req);
      const step = steps[Math.min(requests.length - 1, steps.length - 1)]!;
      for (const ev of step(req)) yield ev;
    },
  };
}

const text = (t: string): ModelEvent[] => [{ type: "text", delta: t }, { type: "done", stopReason: "end", usage: UNKNOWN_USAGE }];
const tool = (name: string, input: unknown): ModelEvent[] => [
  { type: "tool_call", call: { id: "c1", name, input } },
  { type: "done", stopReason: "tool_use", usage: UNKNOWN_USAGE },
];

const byId = (id: string): EvalCase => CASES.find((c) => c.id === id)!;

describe("small-model eval", () => {
  test("forget: a correct tool call really removes the fact in the store and passes", async () => {
    const c = byId("forget-by-ordinal");
    const o = await runCase(c, scripted([() => tool("memory_forget", { ordinal: 3, expected_text: "lives in Kyiv" }), () => text("Done, I forgot where you live.")]));
    expect(o.factsAfter).not.toContain("lives in Kyiv");
    expect(o.factsAfter).toContain("favourite colour: blue");
    expect(c.grade(o).every((k) => k.pass)).toBe(true);
  });

  test("forget: no tool call fails, and says why", async () => {
    const c = byId("forget-by-ordinal");
    const o = await runCase(c, scripted([() => text("Okay, forgotten!")]));
    const failed = c.grade(o).filter((k) => !k.pass).map((k) => k.why);
    expect(failed).toContain("did not call memory_forget");
    expect(failed).toContain("fact still stored");
  });

  test("remember: the stored fact is checked in the real store", async () => {
    const c = byId("remember-new");
    const o = await runCase(c, scripted([() => tool("memory_remember", { fact: "sister's name is Olena" }), () => text("Got it.")]));
    expect(o.factsAfter.some((f) => /olena/i.test(f))).toBe(true);
    expect(c.grade(o).every((k) => k.pass)).toBe(true);
  });

  test("recall: the model sees the remembered facts in its request", async () => {
    const m = scripted([() => text("You live in Kyiv.")]);
    const o = await runCase(byId("recall"), m);
    expect(JSON.stringify(m.requests[0])).toContain("lives in Kyiv");
    expect(byId("recall").grade(o).every((k) => k.pass)).toBe(true);
  });

  test("recall: echoing the memory block is caught", async () => {
    const o = await runCase(byId("recall"), scripted([() => text("[remembered] 3. lives in Kyiv — so Kyiv.")]));
    expect(noLeak(o).pass).toBe(false);
  });

  test("Ukrainian: an English reply fails the language check", async () => {
    const c = byId("recall-ukrainian");
    expect(c.grade(await runCase(c, scripted([() => text("Your sister is Olena.")]))).some((k) => !k.pass)).toBe(true);
    expect(c.grade(await runCase(c, scripted([() => text("Твою сестру звати Олена.")]))).every((k) => k.pass)).toBe(true);
  });

  test("a model error is a failed turn, not a crash", async () => {
    const o = await runCase(byId("small-talk"), scripted([() => [{ type: "error", kind: "unavailable", detail: "down" }]]));
    expect(byId("small-talk").grade(o)[0]!.pass).toBe(false);
  });

  test("runEval repeats each case and the report shows pass counts", async () => {
    const runs = await runEval([{ label: "fake", client: scripted([() => text("Hello! All good.")]) }], [byId("small-talk")], 2);
    expect(runs).toHaveLength(2);
    expect(formatReport(runs)).toContain("small-talk");
    expect(formatReport(runs)).toContain("2/2");
  });

  test("cyrillicShare counts letters only", () => {
    expect(cyrillicShare("Олена, 2026!")).toBe(1);
    expect(cyrillicShare("")).toBe(0);
  });

  test("leak check catches Cyrillic and multi-digit fact numbers, not ordinary words", () => {
    const o = (finalText: string) => ({ ok: true, finalText, toolCalls: [], factsAfter: [], ms: 0 });
    for (const t of ["Факт 1: Олена.", "Це факт 2.", "see fact 12", "[Remembered] 3. x", "факт №2"]) expect(noLeak(o(t)).pass).toBe(false);
    for (const t of ["Твою сестру звати Олена.", "In fact, 2 cats.", "artifact 3"]) expect(noLeak(o(t)).pass).toBe(true);
  });

  test("an empty model reply (the loop's fallback text) is not counted as an answer", async () => {
    const o = await runCase(byId("small-talk"), scripted([() => text("")]));
    expect(byId("small-talk").grade(o)[0]).toEqual({ pass: false, why: "empty reply" });
  });

  test("the model gets the production tool set and the facts in the system prompt", async () => {
    const m = scripted([() => text("You live in Kyiv.")]);
    await runCase(byId("recall"), m);
    const req = m.requests[0]!;
    expect((req.tools ?? []).map((t) => t.name).sort()).toEqual(["memory_forget", "memory_remember", "memory_search"]);
    expect(req.system).toContain("lives in Kyiv");
    expect(JSON.stringify(req.messages)).not.toContain("lives in Kyiv");
  });

  test("each run cleans up its temp store", async () => {
    const mine = () => readdirSync(tmpdir()).filter((n) => n.startsWith("small-model-eval-")).length;
    const before = mine();
    await runCase(byId("recall"), scripted([() => text("Kyiv.")]));
    expect(mine()).toBe(before);
  });

  test("a run never opens the user's own store: that folder is the same during and after it", async () => {
    const home = mkdtempSync(join(tmpdir(), "eval-fake-home-"));
    const saved = { HOME: process.env.HOME, AGENTIC_DATA_DIR: process.env.AGENTIC_DATA_DIR };
    const dataDir = join(home, ".agentic-engine");
    const files = (): Record<string, string> =>
      Object.fromEntries(
        readdirSync(home, { recursive: true, encoding: "utf8" })
          .sort()
          .map((name) => [name, statSync(join(home, name)).isFile() ? String(Bun.hash(readFileSync(join(home, name)))) : "folder"]),
      );
    try {
      process.env.HOME = home;
      process.env.AGENTIC_DATA_DIR = dataDir;
      const own = new MemoryStore({ dataDir });
      own.insertFact({ fact: "the user's own fact", canonical: "own fact", provenance: "thread:own", scope: "cross-thread", expiry: null, confidence: 1, authored_by: "human", topics: [] }, "test");
      own.close();
      const before = files();
      expect(Object.keys(before)).toContain(join(".agentic-engine", "memory.sqlite"));
      const during: Record<string, string>[] = [];
      const outcome = await runCase(
        byId("remember-new"),
        scripted([() => (during.push(files()), tool("memory_remember", { fact: "sister's name is Olena" })), () => text("Got it.")]),
      );
      expect(outcome.factsAfter.some((f) => /olena/i.test(f))).toBe(true);
      expect(outcome.factsAfter).not.toContain("the user's own fact");
      expect(during).toEqual([before]);
      expect(files()).toEqual(before);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a client that throws outside the stream fails one run, not the whole eval", async () => {
    const broken: ModelClient = {
      ref: { provider: "fake", model: "broken" },
      capabilities: { tools: true, streaming: true, promptCaching: false },
      stream: () => {
        throw new Error("boom");
      },
    };
    const runs = await runEval([{ label: "broken", client: broken }], [byId("small-talk")], 1);
    expect(runs[0]!.pass).toBe(false);

    const unreadable: ModelClient = {
      get ref(): ModelClient["ref"] {
        throw new Error("no model behind this client");
      },
      capabilities: broken.capabilities,
      stream: broken.stream,
    };
    const both = await runEval([{ label: "unreadable", client: unreadable }, { label: "fine", client: scripted([() => text("Hello! All good.")]) }], [byId("small-talk")], 1);
    expect(both.map((r) => [r.model, r.pass])).toEqual([["unreadable", false], ["fine", true]]);
    expect(both[0]!.outcome).toMatchObject({ ok: false, error: "no model behind this client" });
  });

  test("earlier turns of the thread reach the model after the facts", async () => {
    const m = scripted([() => text("Your sister is Olena.")]);
    const o = await runCase(byId("multi-turn-recall"), m);
    const contents = m.requests[0]!.messages.map((x) => ("content" in x ? x.content : ""));
    expect(contents).toContain("Nice. And something for dessert?");
    expect(contents.at(-1)).toContain("what's my sister called");
    expect(contents.some((c) => c.startsWith(REMEMBERED_LABEL))).toBe(false);
    expect(m.requests[0]!.system).toContain("Olena");
    expect(byId("multi-turn-recall").grade(o).every((k) => k.pass)).toBe(true);
  });

  test("long memory: forgetting the wrong one of 20 facts fails", async () => {
    const c = byId("forget-long-memory");
    const wrong = await runCase(c, scripted([() => tool("memory_forget", { ordinal: 4, expected_text: "previously worked at Grammarly" }), () => text("Done.")]));
    expect(c.grade(wrong).some((k) => !k.pass)).toBe(true);
    const right = await runCase(c, scripted([() => tool("memory_forget", { ordinal: 5, expected_text: "brother works at Grammarly too" }), () => text("Done.")]));
    expect(c.grade(right).every((k) => k.pass)).toBe(true);
  });

  test("replace: a remember that replaces the old fact passes; keeping both fails", async () => {
    const c = byId("replace-fact");
    const replaced = await runCase(c, scripted([() => tool("memory_remember", { fact: "lives in Lviv", replaces_ordinal: 3, expected_text: "lives in Kyiv" }), () => text("Noted, Lviv.")]));
    expect(replaced.factsAfter).not.toContain("lives in Kyiv");
    expect(c.grade(replaced).every((k) => k.pass)).toBe(true);
    const both = await runCase(c, scripted([() => tool("memory_remember", { fact: "lives in Lviv" }), () => text("Noted.")]));
    expect(c.grade(both).some((k) => k.why === "old city still stored")).toBe(true);
  });

  test("recall-long-memory: answering with the past employer only fails", async () => {
    const c = byId("recall-long-memory");
    expect(c.grade(await runCase(c, scripted([() => text("You work at Grammarly.")]))).some((k) => k.why.startsWith("does not mention Monobank"))).toBe(true);
    expect(c.grade(await runCase(c, scripted([() => text("You work at Monobank; your brother is at Grammarly.")]))).every((k) => k.pass)).toBe(true);
  });
});
