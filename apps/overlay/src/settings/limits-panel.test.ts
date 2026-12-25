import { afterEach, expect, test } from "bun:test";
import type { UsageRow } from "@agentic/contracts";
import { sampleView } from "./fixtures.test-util.js";
import { monthText, mountLimitsPanel } from "./limits-panel.js";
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
  const pick = (name: string, value: string): void => {
    const s = host!.querySelector<HTMLSelectElement>(`select[name="${name}"]`)!;
    s.value = value;
    s.dispatchEvent(new window.Event("change") as unknown as Event);
  };
  const valueOf = (name: string): string | undefined => host!.querySelector<HTMLSelectElement>(`select[name="${name}"]`)?.value;
  return { panel, draft, asked, text, pick, valueOf };
}

test("the page counts this calendar month and says what is not counted", async () => {
  const p = page(() => Response.json({ since: 1, rows: [...SPENT, paid("conversation", null, 2)] }));
  await p.panel.refresh();
  expect(p.asked).toStrictEqual([String(new Date(2026, 11, 1).getTime())]);
  expect(p.text(".lm-total, .lm-when")).toStrictEqual(["About $2.68", "Everything together in December, 7 days left"]);
  expect(p.text(".lm-spent")).toStrictEqual(["About $1.84", "About $0.79", "About $0.05"]);
  expect(p.text(".lm-foot")[0]).toEndWith("2 calls this month have no known price and are not counted.");
  expect(monthText(new Date(2026, 11, 31))).toBe("Everything together in December, the last day");
});

test("when Engine cannot count, the page says so instead of showing zero", async () => {
  const p = page(() => new Response("{}", { status: 503 }));
  await p.panel.refresh();
  expect(p.text(".lm-total, .lm-when, .lm-spent")).toStrictEqual(["Engine can't count money right now.", "", "", "", ""]);
});

test("the microphone goes off after two minutes until the person picks another time", () => {
  const p = page(() => Response.json({ since: 1, rows: [] }));
  expect([p.valueOf("microphone-silence"), ...p.text('[name="microphone-silence"] option')]).toStrictEqual(["2", "1 minute", "2 minutes", "5 minutes", "10 minutes", "Never"]);
  p.pick("microphone-silence", "never");
  expect(p.draft.voice.silenceMinutes).toBe("never");
  p.pick("microphone-silence", "5");
  expect([p.draft.voice.silenceMinutes, p.valueOf("microphone-silence")]).toStrictEqual([5, "5"]);
});

test("a limit for the month and one for each kind: the page shows how much of each is used, and No limit takes it off", async () => {
  const p = page(() => Response.json({ since: 1, rows: SPENT }));
  await p.panel.refresh();
  const bars = (): (string | undefined)[] => [...host!.querySelectorAll<HTMLElement>(".lm-bar")].map((b) => (b.hidden ? "hidden" : `${b.querySelector<HTMLElement>(".lm-fill")!.style.width}${b.dataset["full"] === "true" ? " full" : ""}`));
  expect([p.valueOf("limit-total"), p.valueOf("limit-task"), ...bars()]).toStrictEqual(["", "", "hidden", "0%", "0%", "0%"]);
  p.pick("limit-total", "20");
  p.pick("limit-task", "10");
  p.pick("limit-conversation", "2");
  p.pick("limit-conversation", "");
  expect(JSON.parse(JSON.stringify(p.draft.limits))).toStrictEqual({ usd: { total: 20, task: 10 } });
  expect([...p.text(".lm-total"), ...p.text(".lm-spent")]).toStrictEqual(["About $2.68 of $20", "About $1.84 of $10", "About $0.79, no limit of its own", "About $0.05, no limit of its own"]);
  expect(bars().map((b) => (b?.endsWith("%") ? `${Number.parseFloat(b).toFixed(1)}%` : b))).toStrictEqual(["13.4%", "18.4%", "0.0%", "0.0%"]);
  p.draft.limits = { usd: { task: 1.5 } };
  p.panel.show(p.draft);
  expect([p.valueOf("limit-task"), ...p.text(".lm-spent").slice(0, 1), bars()[1]]).toStrictEqual(["1.5", "About $1.84 of $1.50", "100% full"]);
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
  p.draft.limits = { usd: { total: 1, memory: 0.01 } };
  p.panel.show(p.draft);
  const held = (): (string | null | undefined)[] => [...host!.querySelectorAll<HTMLElement>(".lm-held")].filter((n) => !n.hidden).map((n) => n.firstElementChild?.textContent);
  await p.panel.refresh();
  expect(held()).toStrictEqual([]);
  paidWork = ["task"];
  await p.panel.refresh();
  expect(held()).toStrictEqual(["Tasks wait."]);
  paidWork = ["task", "memory"];
  await p.panel.refresh();
  expect(held()).toStrictEqual(["Tasks and memory wait.", "Memory waits."]);
});
