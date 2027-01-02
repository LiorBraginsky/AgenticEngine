import { afterEach, describe, expect, test } from "bun:test";
import type { UsageDayRow } from "@agentic/contracts";
import type { UsageDaysResult } from "./api.js";
import { sampleView } from "./fixtures.test-util.js";
import { mountUsagePanel, sourceName } from "./usage-panel.js";
import { costOf, detailOf, sumUsage, tokensOf } from "./usage-view.js";

const row = (o: Partial<UsageDayRow> = {}): UsageDayRow => ({
  day: "2026-12-24", provider: "anthropic", model: "big", endpoint: null, activity: "task", billing: "metered", calls: 2,
  tokens: { input: 1000, output: 200, cacheRead: 30, cacheWrite: 4, unknownCalls: 0 },
  cost: { usd: 1.5, unknownCalls: 0 },
  ...o,
});
const cost = (usd: number | null, unknownCalls = 0): UsageDayRow["cost"] => ({ usd, unknownCalls });
const NO_TOKENS = { input: null, output: null, cacheRead: null, cacheWrite: null };
const LOCAL = row({ provider: "openai-compat", endpoint: "ollama", model: "small", billing: "local", activity: "memory", cost: cost(0) });
const PLAN = row({ provider: "chatgpt", model: "planned", billing: "plan", activity: "conversation", cost: cost(null) });

let host: HTMLElement | null = null;
afterEach(() => {
  host?.remove();
  host = null;
});

const NOW = new Date(2026, 11, 24, 15, 30);
const reply = (...rows: UsageDayRow[]) => (): Response => Response.json({ since: new Date(2026, 10, 3).getTime(), rows });

function page(answer: () => Response | Promise<Response>) {
  host = document.createElement("section");
  document.body.append(host);
  const body = host;
  const asked: string[] = [];
  const read: UsageDaysResult[] = [];
  const panel = mountUsagePanel(body, {
    now: () => NOW,
    onRead: (r) => { read.push(r); },
    api: {
      baseUrl: "http://127.0.0.1:7777",
      token: "T",
      timeoutMs: 1000,
      fetchFn: (url) => {
        const { pathname, search } = new URL(url);
        if (pathname === "/settings") return Promise.resolve(Response.json(sampleView()));
        asked.push(search);
        return Promise.resolve(answer());
      },
    },
  });
  const words = (at: string): string[] => [...body.querySelectorAll(at)].map((n) => n.textContent);
  const parts = (at: string): string[][] => [...body.querySelectorAll(at)].map((n) => [...n.children].filter((c) => !c.matches(".us-mark")).map((c) => c.textContent).filter((t) => t !== ""));
  return {
    panel, body, asked, read, words,
    pick: (value: string): void => body.querySelector<HTMLInputElement>(`input[value="${value}"]`)!.click(),
    legend: () => parts(".us-legend li"),
    table: () => parts(".us-list tr"),
    bars: () => [...body.querySelectorAll(".ds-bars-col")].map((n) => n.getAttribute("aria-label") ?? "").filter((t) => !t.endsWith("Nothing spent")),
    section: () => body.querySelector<HTMLElement>('[data-setting="usage-activity"]')!,
  };
}

describe("what is not known", () => {
  test("is said, and never shown as zero", () => {
    const blind = row({ calls: 3, tokens: { ...NO_TOKENS, unknownCalls: 3 }, cost: cost(null, 3) });
    expect(costOf(sumUsage([blind]))).toBe("Cost unknown");
    expect(tokensOf(sumUsage([blind]))).toBe("tokens unknown");
    expect(costOf(sumUsage([blind, row()]))).toBe("About $1.50");
    expect(tokensOf(sumUsage([blind, row()]))).toBe("1,234 tokens, 3 calls unknown");
  });

  test("shows in the day, the lines and the foot, by name", async () => {
    const blind = row({ model: "blind", activity: "ritual", calls: 1, tokens: { ...NO_TOKENS, unknownCalls: 1 }, cost: cost(null, 1) });
    const p = page(reply(row(), blind));
    await p.panel.refresh();
    p.pick("model");
    expect(p.bars()).toStrictEqual(["December 24: $1.50. big $1.50. plus 1 call with unknown cost"]);
    expect(p.legend()).toStrictEqual([["big", "100%", "$1.50"], ["blind", "No price, not in the limit"], ["All", "$1.50"]]);
    expect(p.words(".us-foot")[0]).toContain(" 1 call in this time has no known price and is not in the sum or in the limit: blind. ");
    p.pick("list");
    expect(p.words(".us-name small")).toStrictEqual(["Claude · 2 calls · 1,234 tokens · 30 from cache · 4 saved to cache", "Claude · 1 call · tokens unknown"]);
  });

  test("is said in the list of a day that is partly priced, as in the chart", async () => {
    const p = page(reply(row(), row({ activity: "memory", cost: cost(null, 2) }), row({ day: "2026-12-20" })));
    await p.panel.refresh();
    expect(p.bars()[1]).toEndWith("plus 2 calls with unknown cost");
    p.pick("list");
    expect(p.words(".us-list tbody td:last-child")).toStrictEqual(["$1.50plus 2 calls with unknown cost", "$1.50"]);
  });

  test("tokens missing from a free call are said too", () => {
    expect(detailOf(sumUsage([{ ...LOCAL, tokens: { ...LOCAL.tokens, unknownCalls: 1 } }]))).toStartWith("2 calls · 1,234 tokens, 1 call unknown · ");
  });

  test("part of the tokens missing is said whatever is known about the price", () => {
    const { tokens } = row();
    const said = (calls: number, unknownCalls: number, c: UsageDayRow["cost"]): string => detailOf(sumUsage([row({ calls, tokens: { ...tokens, cacheRead: null, cacheWrite: null, unknownCalls }, cost: c })]));
    expect([said(3, 1, cost(null, 3)), said(5, 3, cost(1, 1)), said(5, 1, cost(2, 1))]).toStrictEqual([
      "3 calls · 1,200 tokens, 1 call unknown",
      "5 calls · 1,200 tokens, 3 calls unknown · plus 1 call with unknown cost",
      "5 calls · 1,200 tokens, 1 call unknown · plus 1 call with unknown cost",
    ]);
  });

  test("a time with nothing but unknown prices has no chart that would show zero", async () => {
    const p = page(reply(row({ cost: cost(null, 2) })));
    await p.panel.refresh();
    expect([p.words(".us-note"), p.words(".ds-bars"), p.legend().at(-1)]).toStrictEqual([["Nothing with a known price in this time."], [], ["All", "Cost unknown"]]);
  });
});

test("money is about, tiny money is less than a cent, and a plan or this Mac has no price", () => {
  const said = (...rows: UsageDayRow[]) => costOf(sumUsage(rows));
  expect(said(row({ cost: cost(1234.5) }))).toBe("About $1,234.50");
  expect(said(row({ cost: cost(0.004) }))).toBe("Less than $0.01");
  expect([said(LOCAL), said(PLAN), said(LOCAL, PLAN), said(LOCAL, PLAN, row())]).toStrictEqual(["Free, on this Mac", "In your plan", "In your plan or free", "About $1.50"]);
});

test("the dearest comes first, one model from two places has two lines, and what is free keeps its own line", async () => {
  const talk = row({ activity: "conversation", cost: cost(3), provider: "openai-compat", endpoint: "mine" });
  const p = page(reply(LOCAL, PLAN, row(), talk, row({ activity: "memory", cost: cost(0.25) })));
  await p.panel.refresh();
  expect(p.legend()).toStrictEqual([["Tasks", "32%", "$1.50"], ["Conversation", "63%", "$3.00"], ["Memory", "5%", "$0.25"], ["All", "$4.75"]]);
  p.pick("model");
  expect(p.legend()).toStrictEqual([["big, mine", "63%", "$3.00"], ["big, Claude", "37%", "$1.75"], ["small", "Free, on this Mac"], ["planned", "In your plan"], ["All", "$4.75"]]);
  const marks = (): (string | undefined)[][] => [...p.body.querySelectorAll<HTMLElement>(".us-legend .us-mark")].map((n) => [n.querySelector<HTMLElement>(".ds-series-key")?.dataset["tone"], n.children[1]?.tagName.toLowerCase()]);
  expect(marks()).toStrictEqual([["1", "svg"], ["2", "svg"], [undefined, "svg"], [undefined, "svg"]]);
  p.pick("service");
  expect(p.legend().map(([name]) => name)).toStrictEqual(["mine", "Claude", "On this Mac", sourceName(PLAN, sampleView().catalog), "All"]);
});

test("a server Engine offers is called by its name, another by the person's own", () => {
  const catalog = { ...sampleView().catalog, providers: [{ vendor: "openai-compat", label: "Router (one key)", name: "Router", connection: "api-key" as const, endpoint: { name: "router", baseUrl: "", profile: "generic" }, suggestedModels: [] }] };
  expect(sourceName(row({ endpoint: "router" }), catalog)).toBe("Router");
  expect(sourceName(row({ endpoint: "box" }), catalog)).toBe("box");
  expect(sourceName(row({ endpoint: "router" }))).toBe("router");
});

test("a service with no server of its own is called what the catalogue calls it, once the catalogue is here", () => {
  const catalog = { ...sampleView().catalog, providers: [{ vendor: "xai", label: "xAI (Grok)", name: "Grok", connection: "api-key" as const, suggestedModels: [] }] };
  expect([sourceName(row({ provider: "xai" }), catalog), sourceName(row({ provider: "xai" })), sourceName(row(), catalog)]).toStrictEqual(["Grok", "xai", "Claude"]);
});

describe("one reply", () => {
  const rows = [
    row({ day: "2026-12-24", cost: cost(1) }), row({ day: "2026-12-20", cost: cost(2), activity: "ritual" }),
    row({ day: "2026-12-01", cost: cost(4), activity: "conversation" }), row({ day: "2026-02-10", cost: cost(8), activity: "memory", model: "old" }),
  ];

  test("feeds every view: the last twelve months by day are asked once, and a choice asks nothing", async () => {
    const p = page(reply(...rows));
    await p.panel.refresh();
    const all = (): string | undefined => p.legend().at(-1)?.at(-1);
    const sums = [all()];
    for (const choice of ["week", "year", "model", "service", "list"]) {
      p.pick(choice);
      sums.push(all());
    }
    expect(sums).toStrictEqual(["$7.00", "$3.00", "$15.00", "$15.00", "$15.00", "$15.00"]);
    expect(p.asked).toStrictEqual([`?from=${new Date(2026, 0, 1).getTime()}&by=day`]);
    expect(p.read).toHaveLength(1);
  });

  test("shows as a table with the same numbers, newest first, days for a month and months for a year", async () => {
    const p = page(reply(...rows));
    await p.panel.refresh();
    expect(p.bars()).toStrictEqual(["December 1: $4.00. Conversation $4.00", "December 20: $2.00. Tasks $2.00", "December 24: $1.00. Tasks $1.00"]);
    p.pick("list");
    expect(p.table()).toStrictEqual([
      ["Day", "Tasks", "Conversation", "Memory", "All"],
      ["December 24", "$1.00", "–", "–", "$1.00"],
      ["December 20", "$2.00", "–", "–", "$2.00"],
      ["December 1", "–", "$4.00", "–", "$4.00"],
    ]);
    p.pick("year");
    expect(p.table()).toStrictEqual([
      ["Month", "Tasks", "Conversation", "Memory", "All"],
      ["December 2026", "$3.00", "$4.00", "–", "$7.00"],
      ["February 2026", "–", "–", "$8.00", "$8.00"],
    ]);
    p.pick("chart");
    expect(p.bars()).toStrictEqual(["February 2026: $8.00. Memory $8.00", "December 2026: $7.00. Tasks $3.00, Conversation $4.00"]);
  });

  test("past five models the rest is Other, and the list says who is in it", async () => {
    const p = page(reply(...[7, 6, 5, 4, 3, 2, 1].map((usd) => row({ model: `m${usd}`, cost: cost(usd) }))));
    await p.panel.refresh();
    p.pick("model");
    expect(p.legend().map(([name, , usd]) => [name, usd])).toStrictEqual([["m7", "$7.00"], ["m6", "$6.00"], ["m5", "$5.00"], ["m4", "$4.00"], ["m3", "$3.00"], ["Other", "$3.00"], ["All", undefined]]);
    p.pick("list");
    expect(p.words(".us-name small").at(-1)).toStartWith("m2, m1 · 4 calls · ");
  });

  test("that comes late does not replace a newer one", async () => {
    const first = Promise.withResolvers<Response>();
    const answers = [first.promise, reply(row({ cost: cost(2) }))()];
    const p = page(() => answers.shift()!);
    const late = p.panel.refresh();
    await p.panel.refresh();
    first.resolve(reply(row({ cost: cost(1) }))());
    await late;
    expect([p.legend().at(-1), p.read.length]).toStrictEqual([["All", "$2.00"], 1]);
  });
});

test("a time without calls says so and keeps the choice", async () => {
  const p = page(reply(row({ day: "2026-11-10" })));
  await p.panel.refresh();
  expect(p.words(".us-body, .us-foot")).toStrictEqual([
    "Nothing in this time.",
    "Amounts are estimates, without cloud voice. Counted on this Mac since November 3, 2026.",
  ]);
  expect([...p.body.querySelectorAll<HTMLInputElement>("input:checked")].map((n) => n.value)).toContain("month");
  p.pick("year");
  expect(p.legend().at(-1)).toStrictEqual(["All", "$1.50"]);
});

test("a time in which nothing cost money says that instead of an empty chart", async () => {
  const p = page(reply(LOCAL));
  await p.panel.refresh();
  p.pick("service");
  expect([p.words(".us-note"), p.legend()[0]]).toStrictEqual([["Nothing cost money in this time."], ["On this Mac", "Free, on this Mac"]]);
});

test("before the first call there is one line and nothing to choose", async () => {
  const p = page(() => Response.json({ since: null, rows: [] }));
  await p.panel.refresh();
  expect(p.words(".us-body")).toStrictEqual(["Nothing yet. Every call to an AI will be counted here."]);
  expect([...p.body.querySelectorAll("input")].filter((n) => n.closest("[hidden]") === null)).toStrictEqual([]);
});

test("a ledger that is off, a wrong answer and no engine leave no empty chart and are told to the page; the next good answer brings the chart", async () => {
  const answers = [Response.json({ error: "unavailable" }, { status: 503 }), Response.json({ since: 1, rows: [{ model: 1 }] }), Response.json({ since: 1, rows: [{ ...row(), day: undefined }] }), new Response("", { status: 500 }), reply(row())()];
  const p = page(() => answers.shift()!);
  const hidden: boolean[] = [];
  for (let i = 0; i < 5; i++) {
    await p.panel.refresh();
    hidden.push(p.section().hasAttribute("hidden"));
  }
  expect(p.read.map((r) => r.kind)).toStrictEqual(["off", "unreachable", "unreachable", "unreachable", "ok"]);
  expect(hidden).toStrictEqual([true, true, true, true, false]);
  expect(p.bars()).toHaveLength(1);
});

test("the same numbers again leave the page alone, so the keyboard keeps its place", async () => {
  const p = page(reply(row()));
  await p.panel.refresh();
  const bar = p.body.querySelector<HTMLElement>('.ds-bars-col[tabindex="0"]')!;
  bar.focus();
  await p.panel.refresh();
  expect(document.activeElement).toBe(bar);
});
