import { expect, test } from "bun:test";
import { type ModelClient, type ModelRequest, UNKNOWN_USAGE } from "../models/index.js";
import { type PageLine, REMEMBERED_LABEL } from "../memory/index.js";
import { createLlmAgentProvider } from "./llm-agent-provider.js";
import { PAGE_HEADING, renderPageSection } from "./page-block.js";

const line = (section: PageLine["section"], text: string): PageLine => ({ id: text, section, text, messageId: "m", day: "2026-03-05" });

test("the page stands between the fixed instructions and what changes each turn, with its own cache mark", async () => {
  const requests: ModelRequest[] = [];
  const model: ModelClient = {
    ref: { provider: "fake", model: "m" },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream(req) {
      requests.push(structuredClone(req));
      yield { type: "text", delta: "ok" };
      yield { type: "done", stopReason: "end", usage: UNKNOWN_USAGE };
    },
  };
  let minute = 0;
  const agent = createLlmAgentProvider({ id: "llm", model, clock: { now: () => new Date(Date.UTC(2026, 2, 6, 10, minute++)), timeZone: () => "UTC" } });
  const ask = (page?: readonly PageLine[]) =>
    agent.advance({ phase: "done", session_id: "", messages: [{ role: "user", content: "a" }, { role: "assistant", content: "b" }], ...(page ? { page } : {}) }, { type: "session_start", trigger: "user", text: "hi", client_session_id: "c" });
  const page = [line("topic", "Trip to Lisbon"), line("decided", "Flat in Alfama")];
  await ask(page);
  await ask(page);
  await ask();
  const [first, second, without] = requests.map((r) => ({ fixed: r.system.slice(0, r.fixedSystemChars), steady: r.system.slice(r.fixedSystemChars, r.lastingSystemChars), rest: r.system.slice(r.lastingSystemChars) }));
  expect(first!.steady.trim()).toBe(renderPageSection(page));
  expect([second!.fixed, second!.steady]).toStrictEqual([first!.fixed, first!.steady]);
  expect(first!.rest).not.toBe("");
  expect(first!.fixed).toBe(without!.fixed);
  expect(without!.steady).toBe("");
  expect(requests[2]!.system).not.toContain(PAGE_HEADING);
});

test("the page follows the lasting facts inside the same cached block", async () => {
  let asked: ModelRequest | undefined;
  const model: ModelClient = {
    ref: { provider: "fake", model: "m" },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream(req) {
      asked = structuredClone(req);
      yield { type: "text", delta: "ok" };
      yield { type: "done", stopReason: "end", usage: UNKNOWN_USAGE };
    },
  };
  await createLlmAgentProvider({ id: "llm", model }).advance(
    { phase: "done", session_id: "", messages: [{ role: "user", content: `${REMEMBERED_LABEL}Likes tea` }], rememberedCount: 1, lastingCount: 1, page: [line("topic", "Trip to Lisbon")] },
    { type: "session_start", trigger: "user", text: "hi", client_session_id: "c" },
  );
  const lasting = asked!.system.slice(asked!.fixedSystemChars, asked!.lastingSystemChars);
  expect(lasting.indexOf("Likes tea")).toBeGreaterThan(0);
  expect(lasting.indexOf("Trip to Lisbon")).toBeGreaterThan(lasting.indexOf("Likes tea"));
});

test("lines keep their day and stand under their section, and an empty page adds nothing", () => {
  const text = renderPageSection([line("earlier", "Chose a phone"), line("topic", "Trip to Lisbon"), line("topic", "Flights")]);
  expect(text).toContain("Now:\n- 2026-03-05: Trip to Lisbon\n- 2026-03-05: Flights\nEarlier:\n- 2026-03-05: Chose a phone");
  expect(text).not.toContain("Decided");
  expect(renderPageSection([])).toBe("");
});
