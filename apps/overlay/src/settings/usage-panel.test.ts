import { afterEach, describe, expect, test } from "bun:test";
import type { UsageRow } from "@agentic/contracts";
import { sampleView } from "./fixtures.test-util.js";
import { mountUsagePanel, periodStart, sourceName } from "./usage-panel.js";
import { costOf, sumUsage, tokensOf } from "./usage-view.js";

const row = (o: Partial<UsageRow> = {}): UsageRow => ({
  provider: "anthropic", model: "big", endpoint: null, activity: "task", billing: "metered", calls: 2,
  tokens: { input: 1000, output: 200, cacheRead: 30, cacheWrite: 4, unknownCalls: 0 },
  cost: { usd: 1.5, unknownCalls: 0 },
  ...o,
});
const NO_TOKENS = { input: null, output: null, cacheRead: null, cacheWrite: null };
const LOCAL = row({ provider: "openai-compat", endpoint: "ollama", model: "small", billing: "local", activity: "memory", cost: { usd: 0, unknownCalls: 0 } });
const PLAN = row({ provider: "chatgpt", model: "planned", billing: "plan", activity: "conversation", cost: { usd: null, unknownCalls: 0 } });

let host: HTMLElement | null = null;
afterEach(() => {
  host?.remove();
  host = null;
});

const NOW = new Date(2026, 11, 24, 15, 30);

function page(answer: (from: string | null) => Response | Promise<Response>) {
  host = document.createElement("div");
  const period = document.createElement("div");
  const body = document.createElement("section");
  host.append(period, body);
  document.body.append(host);
  const asked: (string | null)[] = [];
  const panel = mountUsagePanel(body, {
    period,
    now: () => NOW,
    api: {
      baseUrl: "http://127.0.0.1:7777",
      token: "T",
      timeoutMs: 1000,
      fetchFn: (url) => {
        const { pathname, searchParams } = new URL(url);
        if (pathname === "/settings") return Promise.resolve(Response.json(sampleView()));
        asked.push(searchParams.get("from"));
        return Promise.resolve(answer(searchParams.get("from")));
      },
    },
  });
  return { panel, body, period, asked };
}

const cells = (body: HTMLElement): (string | null)[][] => [...body.querySelectorAll("tbody tr")].map((tr) => [...tr.children].map((c) => c.textContent));

describe("what is not known", () => {
  test("is said, and never shown as zero", () => {
    const blind = row({ calls: 3, tokens: { ...NO_TOKENS, unknownCalls: 3 }, cost: { usd: null, unknownCalls: 3 } });
    expect(costOf(sumUsage([blind]))).toBe("Cost unknown");
    expect(tokensOf(sumUsage([blind]))).toBe("tokens unknown");
    expect(costOf(sumUsage([blind, row()]))).toBe("About $1.50");
    expect(tokensOf(sumUsage([blind, row()]))).toBe("1,234 tokens, 3 calls unknown");
  });

  test("shows in the total, the kinds and the table", async () => {
    const blind = row({ model: "blind", activity: "ritual", calls: 1, tokens: { ...NO_TOKENS, unknownCalls: 1 }, cost: { usd: null, unknownCalls: 1 } });
    const { panel, body } = page(() => Response.json({ since: 1, rows: [row(), blind] }));
    await panel.refresh();
    expect(body.querySelector(".us-total")?.textContent).toBe("About $1.50plus 1 call with unknown cost · 3 calls · 1,234 tokens, 1 call unknown");
    expect(body.querySelector('[data-kind="ritual"] .us-cost')?.textContent).toBe("Cost unknown");
    expect(body.querySelector('[data-kind="ritual"] .us-fill')).toBeNull();
    expect(cells(body)[1]).toStrictEqual(["blindAnthropic", "1", "unknown", "unknown", "unknown", "unknown", "Cost unknown"]);
  });

  test("tokens missing from a free call are said too", async () => {
    const { panel, body } = page(() => Response.json({ since: 1, rows: [{ ...LOCAL, tokens: { ...LOCAL.tokens, unknownCalls: 1 } }] }));
    await panel.refresh();
    expect(cells(body)[0]?.at(-1)).toBe("Free, on this Macplus 1 call with unknown tokens");
  });

  test("part of the tokens missing is said whatever is known about the price", async () => {
    const { tokens } = row();
    const unpriced = row({ model: "unpriced", calls: 3, tokens: { ...tokens, unknownCalls: 1 }, cost: { usd: null, unknownCalls: 3 } });
    const charged = row({ model: "charged", calls: 5, tokens: { ...tokens, unknownCalls: 3 }, cost: { usd: 1, unknownCalls: 1 } });
    const same = row({ model: "same", calls: 5, tokens: { ...tokens, unknownCalls: 1 }, cost: { usd: 2, unknownCalls: 1 } });
    const { panel, body } = page(() => Response.json({ since: 1, rows: [unpriced, charged, same] }));
    await panel.refresh();
    expect(cells(body).map((c) => c.at(-1))).toStrictEqual([
      "About $2.00plus 1 call with unknown costplus 1 call with unknown tokens",
      "About $1.00plus 1 call with unknown costplus 3 calls with unknown tokens",
      "Cost unknownplus 1 call with unknown tokens",
    ]);
  });
});

test("money is about, tiny money is less than a cent, and a plan or this Mac has no price", () => {
  const cost = (...rows: UsageRow[]) => costOf(sumUsage(rows));
  expect(cost(row({ cost: { usd: 1234.5, unknownCalls: 0 } }))).toBe("About $1,234.50");
  expect(cost(row({ cost: { usd: 0.004, unknownCalls: 0 } }))).toBe("Less than $0.01");
  expect([cost(LOCAL), cost(PLAN), cost(LOCAL, PLAN), cost(LOCAL, PLAN, row())]).toStrictEqual(["Free, on this Mac", "In your plan", "In your plan or free", "About $1.50"]);
});

test("the dearest comes first, bars are to scale, and one model from two places has two lines", async () => {
  const talk = row({ activity: "conversation", cost: { usd: 3, unknownCalls: 0 }, provider: "openai-compat", endpoint: "mine" });
  const { panel, body } = page(() => Response.json({ since: 1, rows: [LOCAL, row(), talk, row({ activity: "memory", cost: { usd: 0.25, unknownCalls: 0 } })] }));
  await panel.refresh();
  expect([...body.querySelectorAll<HTMLElement>(".us-kind")].map((k) => [k.dataset["kind"], k.querySelector<HTMLElement>(".us-fill")?.style.width])).toStrictEqual([
    ["conversation", "100%"], ["task", "50%"], ["memory", `${(0.25 / 3) * 100}%`],
  ]);
  expect(cells(body).map((c) => [c[0], c[1], c.at(-1)])).toStrictEqual([
    ["bigmine", "2", "About $3.00"], ["bigAnthropic", "4", "About $1.75"], ["smallOn this Mac", "2", "Free, on this Mac"],
  ]);
  const kind = body.querySelector<HTMLElement>('[data-kind="task"]')!;
  expect(kind.tabIndex).toBe(0);
  expect(body.querySelector(`#${kind.getAttribute("aria-describedby")}`)?.textContent).toBe("2 calls · 1,234 tokens");
});

test("a server Engine offers is called by its name, another by the person's own", () => {
  const catalog = { ...sampleView().catalog, providers: [{ vendor: "openai-compat", label: "Router (one key)", name: "Router", connection: "api-key" as const, endpoint: { name: "router", baseUrl: "", profile: "generic" }, suggestedModels: [] }] };
  expect(sourceName(row({ endpoint: "router" }), catalog)).toBe("Router");
  expect(sourceName(row({ endpoint: "box" }), catalog)).toBe("box");
  expect(sourceName(row({ endpoint: "router" }))).toBe("router");
});

test("a service with no server of its own is called what the catalogue calls it, once the catalogue is here", () => {
  const catalog = { ...sampleView().catalog, providers: [{ vendor: "xai", label: "xAI (Grok)", name: "Grok", connection: "api-key" as const, suggestedModels: [] }] };
  expect([sourceName(row({ provider: "xai" }), catalog), sourceName(row({ provider: "xai" })), sourceName(row(), catalog)]).toStrictEqual(["Grok", "xai", "Anthropic"]);
});

describe("the period", () => {
  test("starts at midnight here, today included", () => {
    expect(periodStart("today", NOW)).toBe(new Date(2026, 11, 24).getTime());
    expect(periodStart("week", NOW)).toBe(new Date(2026, 11, 18).getTime());
    expect(periodStart("month", NOW)).toBe(new Date(2026, 10, 25).getTime());
    expect(periodStart("all", NOW)).toBeUndefined();
  });

  test("a late answer for the period before does not replace the chosen one", async () => {
    const first = Promise.withResolvers<Response>();
    const { panel, body, period, asked } = page((from) => (from === String(periodStart("month", NOW)) && asked.length > 1 ? first.promise : Response.json({ since: 1, rows: [row({ model: from === null ? "ever" : "recent" })] })));
    await panel.refresh();
    const late = panel.refresh();
    period.querySelector<HTMLInputElement>('input[value="all"]')!.click();
    expect(body.getAttribute("aria-busy")).toBe("true");
    while (cells(body)[0]?.[0] !== "everAnthropic") await new Promise((r) => setTimeout(r, 0));
    first.resolve(Response.json({ since: 1, rows: [row({ model: "late" })] }));
    await late;
    expect(asked.at(-1)).toBeNull();
    expect(body.hasAttribute("aria-busy")).toBe(false);
    expect(cells(body)[0]?.[0]).toBe("everAnthropic");
  });

  test("without calls in it says so and keeps the choice", async () => {
    const { panel, body, period } = page(() => Response.json({ since: new Date(2026, 11, 24).getTime(), rows: [] }));
    await panel.refresh();
    expect(body.textContent).toBe("Nothing in this time.Counted on this Mac since 24 December 2026. Costs are estimates from public prices, so your bill may differ.");
    expect(period.querySelector<HTMLInputElement>("input:checked")?.value).toBe("month");
  });
});

test("before the first call there is one line and nothing to choose", async () => {
  const { panel, body, period } = page(() => Response.json({ since: null, rows: [] }));
  await panel.refresh();
  expect(body.textContent).toBe("Nothing yet. Every call to an AI will be counted here.");
  expect(period.childElementCount).toBe(0);
});

test("a ledger that is off, a wrong answer and no engine are said; the next good answer replaces them", async () => {
  const answers = [Response.json({ error: "unavailable" }, { status: 503 }), Response.json({ since: 1, rows: [{ model: 1 }] }), new Response("", { status: 500 }), Response.json({ since: 1, rows: [row()] })];
  const { panel, body } = page(() => answers.shift()!);
  const said: (string | null)[] = [];
  for (let i = 0; i < 3; i++) {
    await panel.refresh();
    said.push(body.textContent);
  }
  expect(said).toStrictEqual(["Engine can't count usage right now.", "The engine is not reachable.", "The engine is not reachable."]);
  await panel.refresh();
  expect(cells(body)).toHaveLength(1);
});

test("the same numbers again leave the page alone, so the keyboard keeps its place", async () => {
  const { panel, body } = page(() => Response.json({ since: 1, rows: [row()] }));
  await panel.refresh();
  const kind = body.querySelector<HTMLElement>(".us-kind")!;
  kind.focus();
  await panel.refresh();
  expect(document.activeElement).toBe(kind);
});
