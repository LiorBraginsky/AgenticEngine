import { DEFAULT_LIMIT_ACTION, HELD_GROUPS, heldBy, type HeldGroup, heldText, holdsWork, LIMIT_CHOICES, LIMIT_KEYS, type LimitAction, type LimitKey, limitText, type MonthLimits, monthName, monthStart, reachedLimits, SPEND_GROUPS, spendOf, type Spend, type SpendGroup, type UsageReply, withMark } from "@agentic/contracts";
import { button, dropdown, el, segments, tooltip, type Dropdown, type DropdownOption, type Segment } from "../ui/index.js";
import { loadUsage, type SettingsApiDeps, type UsageResult } from "./api.js";
import { row, setting } from "./dom.js";
import { nameOf } from "./index-of-settings.js";
import type { EngineSettings } from "./types.js";
import { WORK_NAMES } from "./spending-sums.js";
import { aboutUsd, calls } from "./usage-view.js";

const ABOUT: Readonly<Record<SpendGroup, string>> = {
  task: "Work in the background",
  conversation: "What you ask and hear",
  memory: "Facts and summaries",
};

const COUNTED = [
  { title: "Not counted", text: "Models on this Mac and subscriptions." },
  { title: "Amounts", text: "Estimates from public prices." },
];

const ACTIONS: readonly Segment<LimitAction>[] = [
  { value: "tell", label: "Only tell me" },
  { value: "ask", label: "Ask me" },
  { value: "pause", label: "Pause" },
];

const monthOf = (now: Date): string => now.toLocaleDateString("en-US", { month: "long" });
const sentence = (text: string): string => `${text.slice(0, 1).toUpperCase()}${text.slice(1)}`;
const NO_ANSWER: Readonly<Record<Exclude<UsageResult["kind"], "ok">, string>> = { off: "Engine can't count money right now.", unreachable: "The engine is not reachable." };

const spentText = (usd: number, limit: number | undefined, unlimited: string): string => `${aboutUsd(usd)}${limit === undefined ? unlimited : ` of ${limitText(limit)}`}`;

interface LimitPart {
  pick: Dropdown;
  bar: HTMLElement;
  spent: HTMLElement;
  held: HTMLElement;
  show(usd: number | undefined, limits: MonthLimits, month: string, paid: readonly HeldGroup[]): void;
}

function limitPart(key: LimitKey, edit: LimitsPanelDeps["edit"]): LimitPart {
  const options = (limit?: number): DropdownOption[] => [
    { value: "", label: "No limit" },
    ...[...new Set([...LIMIT_CHOICES, ...(limit === undefined ? [] : [limit])])].sort((a, b) => a - b).map((usd) => ({ value: String(usd), label: limitText(usd) })),
  ];
  const pick = dropdown({
    label: nameOf(`limit-${key}`),
    name: `limit-${key}`,
    value: "",
    groups: [{ options: options() }],
    onChange: (value) => edit((d) => { d.limits = { ...d.limits, usd: { ...d.limits?.usd, [key]: value === "" ? undefined : Number(value) } }; }),
  });
  const fill = el("span", "lm-fill");
  const bar = el("span", "lm-bar", [fill]);
  const spent = el("div", "lm-spent");
  let mark: { month: string; limit: number } | undefined;
  const goOn = button("Go on this month", { onClick: () => {
    const { month, limit } = mark ?? {};
    if (month === undefined || limit === undefined) return;
    edit((d) => { if (d.limits) d.limits.goOn = withMark(d.limits.goOn, { month, usd: { [key]: limit } }); });
  } });
  const waits = el("span");
  const held = el("div", "lm-held", [waits, goOn]);
  return {
    held,
    pick,
    bar,
    spent,
    show(usd, limits, month, paid) {
      const limit = limits.usd[key];
      const others = LIMIT_KEYS.some((k) => limits.usd[k] !== undefined);
      pick.update([{ options: options(limit) }], limit === undefined ? "" : String(limit));
      const part = usd === undefined || limit === undefined ? 0 : Math.min(1, usd / limit);
      fill.style.width = `${part * 100}%`;
      fill.hidden = part === 0;
      bar.dataset["full"] = String(part === 1);
      bar.hidden = key === "total" && (limit === undefined || usd === undefined);
      spent.textContent = usd === undefined ? "" : spentText(usd, limit, others ? ", no limit of its own" : "");
      mark = limit === undefined ? undefined : { month, limit };
      const groups = heldBy(key, paid);
      waits.textContent = `${sentence(heldText(groups))}.`;
      held.hidden = groups.length === 0 || limit === undefined || usd === undefined || usd < limit || !holdsWork(limits, month, key, limit);
      goOn.hidden = (limits.reached ?? DEFAULT_LIMIT_ACTION) !== "ask";
    },
  };
}

export interface MonthLimitDeps {
  edit(change: (draft: EngineSettings) => void): void;
  now?: () => Date;
}

export interface MonthLimit {
  show(draft: EngineSettings): void;
  count(read: { kind: "ok"; usage: Pick<UsageReply, "rows" | "paid"> } | Exclude<UsageResult, { kind: "ok" }>): void;
  known(): boolean;
  toShow(): LimitKey;
}

function kindsText(limits: MonthLimits, spent: Spend["usd"] | undefined, month: string, paid: readonly HeldGroup[]): string {
  const own = SPEND_GROUPS.flatMap((key) => (limits.usd[key] === undefined ? [] : [{ key, limit: limits.usd[key] }]));
  if (own.length === 0) return "No limits for tasks, conversation, memory";
  const reached = spent === undefined ? [] : reachedLimits(limits, spent).map((r) => r.key);
  const waiting = paid.filter((g) => own.some(({ key, limit }) => key === g && reached.includes(key) && holdsWork(limits, month, key, limit)));
  const each = own.map(({ key, limit }) => `${WORK_NAMES[key]} ${limitText(limit)}${reached.includes(key) ? ", reached" : ""}`).join(" · ");
  return waiting.length === 0 ? each : `${sentence(heldText(waiting))} · ${each}`;
}

export function mountMonthLimit(host: HTMLElement, kinds: HTMLElement, { edit, now = () => new Date() }: MonthLimitDeps): MonthLimit {
  let read: Parameters<MonthLimit["count"]>[0] | undefined;
  let limits: MonthLimits | undefined;
  const total = el("div", "lm-total");
  const who = el("div", "lm-when", ["Paid by your keys"]);
  const part = limitPart("total", edit);
  const text = el("div", "lm-band-text", [tooltip(total, { about: "this month", points: [{ title: "On this Mac", text: "Models on this Mac are free." }] }), who]);
  text.dataset["tipRow"] = "";
  host.replaceChildren(setting("limit-total", el("div", "lm-band", [
    el("div", "lm-band-row", [text, el("div", "lm-band-pick", [el("span", undefined, [nameOf("limit-total")]), part.pick.el])]),
    part.bar,
    part.held,
  ])));

  function paint(): void {
    const at = now();
    const spend = read?.kind === "ok" ? spendOf(read.usage.rows) : undefined;
    const paid = (read?.kind === "ok" ? read.usage.paid : undefined) ?? HELD_GROUPS;
    const own = limits ?? { usd: {} };
    const isUnknown = spend !== undefined && spend.usd.total === 0 && spend.unknownCalls > 0;
    const nothing = spend !== undefined && spend.usd.total === 0 && !isUnknown && own.usd.total === undefined;
    if (read === undefined) total.textContent = "Counting…";
    else if (read.kind !== "ok") total.textContent = NO_ANSWER[read.kind];
    else if (isUnknown) total.textContent = `Cost not known in ${monthOf(at)}`;
    else total.textContent = nothing ? `Nothing spent in ${monthOf(at)}` : `${spentText(spend?.usd.total ?? 0, own.usd.total, "")} in ${monthOf(at)}`;
    who.hidden = spend === undefined;
    part.show(isUnknown ? undefined : spend?.usd.total, own, monthName(at), paid);
    kinds.textContent = kindsText(own, spend?.usd, monthName(at), paid);
  }
  paint();

  return {
    show(draft) {
      limits = draft.limits ?? { usd: {} };
      paint();
    },
    count(next) {
      read = next;
      paint();
    },
    known: () => read !== undefined && limits !== undefined,
    toShow: () => (read?.kind === "ok" ? reachedLimits(limits, spendOf(read.usage.rows).usd)[0]?.key : undefined) ?? "total",
  };
}

export interface LimitsPanelDeps extends MonthLimitDeps {
  api: SettingsApiDeps;
}

export function mountLimitsPanel(host: HTMLElement, { api, edit, now = () => new Date() }: LimitsPanelDeps): { show(draft: EngineSettings): void; refresh(): Promise<void> } {
  let spend: Spend | undefined;
  let paid: readonly HeldGroup[] = HELD_GROUPS;
  let asked = 0;
  let limits: MonthLimits = { usd: {} };

  const parts = Object.fromEntries(SPEND_GROUPS.map((key) => [key, limitPart(key, edit)])) as Record<SpendGroup, LimitPart>;
  const rows = SPEND_GROUPS.map((g) => setting(`limit-${g}`, el("div", "lm-row", [
    el("div", "lm-name", [WORK_NAMES[g], el("small", undefined, [ABOUT[g]])]),
    el("div", "lm-count", [parts[g].bar, parts[g].spent, parts[g].held]),
    el("div", "lm-pick", [parts[g].pick.el]),
  ])));
  const actions = segments<LimitAction>(nameOf("limit-reached"), ACTIONS, (reached) => edit((d) => { d.limits = { ...d.limits, usd: d.limits?.usd ?? {}, reached }; }), "limit-reached");
  const problem = el("p", "lm-problem");
  const unknown = el("span");
  host.replaceChildren(
    problem,
    el("div", undefined, [...rows, row("limit-reached", actions.el, "Talking never stops by itself", nameOf("limit-reached"), [{ title: "What can pause", text: "Tasks and memory can pause. Talking never stops by itself." }])]),
    el("p", "lm-foot", [tooltip(el("span", undefined, ["Counts only models paid by key."]), { about: "what is counted", points: COUNTED }), unknown]),
  );
  problem.hidden = true;

  function paint(): void {
    for (const key of SPEND_GROUPS) parts[key].show(spend?.usd[key], limits, monthName(now()), paid);
    const missing = spend?.unknownCalls ?? 0;
    unknown.textContent = missing === 0 ? "" : ` ${calls(missing)} this month ${missing === 1 ? "has" : "have"} no known price and ${missing === 1 ? "is" : "are"} not counted.`;
  }
  paint();

  return {
    show(draft) {
      limits = draft.limits ?? { usd: {} };
      actions.show(limits.reached ?? DEFAULT_LIMIT_ACTION);
      paint();
    },
    async refresh() {
      const mine = ++asked;
      const usage = await loadUsage(api, monthStart(now()));
      if (mine !== asked) return;
      paid = (usage.kind === "ok" ? usage.usage.paid : undefined) ?? HELD_GROUPS;
      spend = usage.kind === "ok" ? spendOf(usage.usage.rows) : undefined;
      problem.textContent = usage.kind === "ok" ? "" : NO_ANSWER[usage.kind];
      problem.hidden = usage.kind === "ok";
      paint();
    },
  };
}
