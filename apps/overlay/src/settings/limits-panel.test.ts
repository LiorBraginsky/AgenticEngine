import { afterEach, expect, test } from "bun:test";
import type { HeldGroup, UsageRow } from "@agentic/contracts";
import { sampleView } from "./fixtures.test-util.js";
import { listOn } from "../ui/dropdown/dropdown.test-util.js";
import { mountLimitsPanel, mountMonthLimit } from "./limits-panel.js";
import type { EngineSettings } from "./types.js";

const NOW = new Date(2026, 11, 25, 15, 30);
const paid = (activity: UsageRow["activity"], usd: number | null, unknownCalls = 0): UsageRow => ({
  provider: "p", model: "m", endpoint: null, activity, billing: "metered", calls: 1,
  tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, unknownCalls: 0 }, cost: { usd, unknownCalls },
});
const SPENT = [paid("task", 1.76), paid("ritual", 0.08), paid("conversation", 0.79), paid("memory", 0.05)];

let host: HTMLElement | null = null;
afterEach(() => {
  host?.remove();
  host = null;
});

function page(answer: () => Response) {
  host = document.createElement("section");
  document.body.append(host);
  const asked: (string | null)[] = [];
  const draft: EngineSettings = sampleView().settings;
  const fetchFn = (url: string): Promise<Response> => {
    asked.push(new URL(url).searchParams.get("from"));
    return Promise.resolve(answer());
  };
  const panel = mountLimitsPanel(host, { now: () => NOW, api: { baseUrl: "http://127.0.0.1:7777", token: "T", timeoutMs: 1000, fetchFn }, edit: (change) => { change(draft); panel.show(draft); } });
  panel.show(draft);
  const text = (at: string): string[] => [...host!.querySelectorAll(at)].map((n) => n.textContent ?? "");
  const pick = (name: string, label: string): void => listOn(host!, name).pick(label);
  const valueOf = (name: string): string | null | undefined => listOn(host!, name).trigger.querySelector(".dd-value")?.textContent;
  return { panel, draft, asked, text, pick, valueOf };
}

function band() {
  host = document.createElement("section");
  document.body.append(host);
  const root = host;
  const kinds = document.createElement("span");
  const draft: EngineSettings = sampleView().settings;
  const limit = mountMonthLimit(root, kinds, { now: () => NOW, edit: (change) => { change(draft); limit.show(draft); } });
  const bar = root.querySelector<HTMLElement>(".lm-bar")!;
  return {
    limit, draft, kinds,
    set: (limits: EngineSettings["limits"]): void => { draft.limits = limits; limit.show(draft); },
    count: (rows: UsageRow[], paid?: HeldGroup[]): void => limit.count({ kind: "ok", usage: { rows, ...(paid === undefined ? {} : { paid }) } }),
    says: (): string[] => [...root.querySelectorAll<HTMLElement>(".lm-total, .lm-when")].filter((n) => !n.hidden).map((n) => n.textContent),
    bar: () => (bar.hidden ? "hidden" : `${Number.parseFloat(bar.querySelector<HTMLElement>(".lm-fill")!.style.width).toFixed(1)}%${bar.dataset["full"] === "true" ? " full" : ""}`),
    held: () => [...root.querySelectorAll<HTMLElement>(".lm-held:not([hidden]) > :not([hidden])")].map((n) => n.textContent),
    pick: (label: string): void => listOn(root, "limit-total").pick(label),
  };
}

test("Spending says what this calendar month cost, who pays, and how much of the month's limit is used", () => {
  const b = band();
  b.limit.show(b.draft);
  expect([b.says(), b.bar()]).toStrictEqual([["Counting…"], "hidden"]);
  b.count([]);
  expect(b.says()).toStrictEqual(["Nothing spent in December", "Paid by your keys. Models on this Mac are free"]);
  b.count(SPENT);
  expect([b.says()[0], b.bar()]).toStrictEqual(["About $2.68 in December", "hidden"]);
  b.pick("$20");
  expect([b.draft.limits, b.says()[0], b.bar()]).toStrictEqual([{ usd: { total: 20 } }, "About $2.68 of $20 in December", "13.4%"]);
  b.pick("No limit");
  expect([b.draft.limits?.usd.total, b.says()[0], b.bar()]).toStrictEqual([undefined, "About $2.68 in December", "hidden"]);
});

test("Spending says when Engine cannot count, never zero", () => {
  const b = band();
  b.set({ usd: { total: 1 } });
  b.limit.count({ kind: "off" });
  expect([b.says(), b.bar(), b.held()]).toStrictEqual([["Engine can't count money right now."], "hidden", []]);
  b.limit.count({ kind: "unreachable" });
  expect(b.says()).toStrictEqual(["The engine is not reachable."]);
});

test("a month whose every price is unknown says that its cost is not known, not that it is zero", () => {
  const b = band();
  b.set({ usd: { total: 20 } });
  b.count([paid("task", null, 3)]);
  expect([b.says(), b.bar(), b.held()]).toStrictEqual([["The cost in December is not known", "Paid by your keys. Models on this Mac are free"], "hidden", []]);
  b.count([paid("task", null, 3), paid("memory", 0.5)]);
  expect([b.says()[0], b.bar()]).toStrictEqual(["About $0.50 of $20 in December", "2.5%"]);
});

test("over the month's limit the paid work waits, and one press lets it go on this month", () => {
  const b = band();
  b.set({ usd: { total: 1 } });
  b.count(SPENT, []);
  expect(b.held()).toStrictEqual([]);
  b.count(SPENT, ["task", "memory"]);
  expect(b.held()[0]).toBe("Tasks and memory wait.");
  b.count(SPENT, ["task"]);
  expect([b.bar(), b.held()]).toStrictEqual(["100.0% full", ["Tasks wait.", "Go on this month"]]);
  host!.querySelector<HTMLButtonElement>(".lm-held button")!.click();
  expect([b.draft.limits?.goOn, b.held()]).toStrictEqual([{ month: "2026-12", usd: { total: 1 } }, []]);
});

test("the row to the other limits tells what they are and which one is reached, and a link learns which limit it is about", () => {
  const b = band();
  const said = (limits: EngineSettings["limits"], paid?: HeldGroup[]): [string | null, boolean] => {
    b.count(SPENT, paid);
    b.set(limits);
    return [b.kinds.textContent, b.limit.kindReached()];
  };
  expect(b.limit.known()).toBe(false);
  expect(said({ usd: { total: 1 } })).toStrictEqual(["Tasks, conversation and memory have no limits of their own", false]);
  expect(b.limit.known()).toBe(true);
  expect(said({ usd: { task: 10, conversation: 2 } })).toStrictEqual(["Tasks $10 · Conversation $2", false]);
  expect(said({ usd: { total: 20, task: 1 } })).toStrictEqual(["Tasks wait · Tasks $1, reached", true]);
  expect(said({ usd: { task: 1 } }, [])).toStrictEqual(["Tasks $1, reached", true]);
  expect(said({ usd: { total: 2, task: 1 } })).toStrictEqual(["Tasks wait · Tasks $1, reached", false]);
});

test("the kinds page counts this calendar month, leaves the month's limit to Spending and says what is not counted", async () => {
  const p = page(() => Response.json({ since: 1, rows: [...SPENT, paid("conversation", null, 2)] }));
  await p.panel.refresh();
  expect(p.asked).toStrictEqual([String(new Date(2026, 11, 1).getTime())]);
  expect(p.text(".lm-spent")).toStrictEqual(["About $1.84", "About $0.79", "About $0.05"]);
  expect(p.text(".lm-foot")[0]).toEndWith("2 calls this month have no known price and are not counted.");
  expect(host!.querySelector('[name="limit-total"], [data-setting="limit-total"]')).toBeNull();
});

test("when Engine cannot count, the page says so instead of showing zero", async () => {
  const p = page(() => new Response("{}", { status: 503 }));
  await p.panel.refresh();
  expect(p.text(".lm-problem, .lm-spent")).toStrictEqual(["Engine can't count money right now.", "", "", ""]);
});

test("a limit for each kind: the page shows how much of each is used, and No limit takes it off", async () => {
  const p = page(() => Response.json({ since: 1, rows: SPENT }));
  await p.panel.refresh();
  const bars = (): (string | undefined)[] => [...host!.querySelectorAll<HTMLElement>(".lm-bar")].map((b) => (b.hidden ? "hidden" : `${b.querySelector<HTMLElement>(".lm-fill")!.style.width}${b.dataset["full"] === "true" ? " full" : ""}`));
  expect([p.valueOf("limit-task"), ...bars()]).toStrictEqual(["No limit", "0%", "0%", "0%"]);
  p.pick("limit-task", "$10");
  p.pick("limit-conversation", "$2");
  p.pick("limit-conversation", "No limit");
  expect(JSON.parse(JSON.stringify(p.draft.limits))).toStrictEqual({ usd: { task: 10 } });
  expect(p.text(".lm-spent")).toStrictEqual(["About $1.84 of $10", "About $0.79, no limit of its own", "About $0.05, no limit of its own"]);
  expect(bars().map((b) => (b?.endsWith("%") ? `${Number.parseFloat(b).toFixed(1)}%` : b))).toStrictEqual(["18.4%", "0.0%", "0.0%"]);
  p.draft.limits = { usd: { task: 1.5 } };
  p.panel.show(p.draft);
  expect([p.valueOf("limit-task"), ...p.text(".lm-spent").slice(0, 1), bars()[0]]).toStrictEqual(["$1.50", "About $1.84 of $1.50", "100% full"]);
});

test("work that waits is said beside its limit; the person lets it go on this month, or picks what happens", async () => {
  const p = page(() => Response.json({ since: 1, rows: SPENT }));
  await p.panel.refresh();
  p.draft.limits = { usd: { task: 1, conversation: 0.5 } };
  p.panel.show(p.draft);
  const held = (): (string | null)[] => [...host!.querySelectorAll<HTMLElement>(".lm-held")].filter((n) => !n.hidden).map((n) => [...n.children].filter((c) => !(c as HTMLElement).hidden).map((c) => c.textContent).join(" | "));
  const choose = (value: string): void => host!.querySelector<HTMLInputElement>(`input[name="limit-reached"][value="${value}"]`)!.click();
  expect([host!.querySelector<HTMLInputElement>('input[name="limit-reached"]:checked')?.value, held()]).toStrictEqual(["ask", ["Tasks wait. | Go on this month"]]);
  choose("pause");
  expect([p.draft.limits.reached, held()]).toStrictEqual(["pause", ["Tasks wait."]]);
  choose("tell");
  expect(held()).toStrictEqual([]);
  choose("ask");
  host!.querySelector<HTMLButtonElement>(".lm-row .lm-held button")!.click();
  expect([p.draft.limits.goOn, held()]).toStrictEqual([{ month: "2026-12", usd: { task: 1 } }, []]);
});

test("the page names only the work whose model costs money, and nothing waits when none does", async () => {
  let paidWork: string[] = [];
  const p = page(() => Response.json({ since: 1, rows: SPENT, paid: paidWork }));
  p.draft.limits = { usd: { task: 1, memory: 0.01 } };
  p.panel.show(p.draft);
  const held = (): (string | null | undefined)[] => [...host!.querySelectorAll<HTMLElement>(".lm-held")].filter((n) => !n.hidden).map((n) => n.firstElementChild?.textContent);
  await p.panel.refresh();
  expect(held()).toStrictEqual([]);
  paidWork = ["task"];
  await p.panel.refresh();
  expect(held()).toStrictEqual(["Tasks wait."]);
  paidWork = ["task", "memory"];
  await p.panel.refresh();
  expect(held()).toStrictEqual(["Tasks wait.", "Memory waits."]);
});
