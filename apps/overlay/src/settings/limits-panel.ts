import { DEFAULT_LIMIT_ACTION, DEFAULT_SILENCE_MINUTES, HELD_GROUPS, heldBy, type HeldGroup, heldText, holdsWork, LIMIT_CHOICES, LIMIT_KEYS, type LimitAction, type LimitKey, limitText, type MonthLimits, monthName, monthStart, SILENCE_MINUTES, SPEND_GROUPS, spendOf, type Spend, type SpendGroup, withMark } from "@agentic/contracts";
import { button, dropdown, el, segments, type Dropdown, type DropdownOption, type Segment } from "../ui/index.js";
import { loadUsage, type SettingsApiDeps } from "./api.js";
import { block, row, setting } from "./dom.js";
import { nameOf } from "./index-of-settings.js";
import type { EngineSettings } from "./types.js";
import { aboutUsd, calls } from "./usage-view.js";

const GROUPS: Readonly<Record<SpendGroup, readonly [name: string, about: string]>> = {
  task: ["Tasks", "Work in the background"],
  conversation: ["Conversation", "What you ask and hear"],
  memory: ["Memory", "Facts and summaries"],
};

const ACTIONS: readonly Segment<LimitAction>[] = [
  { value: "tell", label: "Only tell me" },
  { value: "ask", label: "Ask me" },
  { value: "pause", label: "Pause it" },
];

const silenceLabel = (m: (typeof SILENCE_MINUTES)[number]): string => (m === "never" ? "Never" : m === 1 ? "1 minute" : `${m} minutes`);

export function monthText(now: Date): string {
  const left = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate() - now.getDate() + 1;
  return `Everything together in ${now.toLocaleDateString("en-GB", { month: "long" })}, ${left === 1 ? "the last day" : `${left} days left`}`;
}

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
      const text = heldText(groups);
      waits.textContent = `${text[0]!.toUpperCase()}${text.slice(1)}.`;
      held.hidden = groups.length === 0 || limit === undefined || usd === undefined || usd < limit || !holdsWork(limits, month, key, limit);
      goOn.hidden = (limits.reached ?? DEFAULT_LIMIT_ACTION) !== "ask";
    },
  };
}

export interface LimitsPanelDeps {
  api: SettingsApiDeps;
  edit(change: (draft: EngineSettings) => void): void;
  now?: () => Date;
}

export function mountLimitsPanel(host: HTMLElement, { api, edit, now = () => new Date() }: LimitsPanelDeps): { show(draft: EngineSettings): void; refresh(): Promise<void> } {
  let spend: Spend | string | undefined;
  let paid: readonly HeldGroup[] = HELD_GROUPS;
  let asked = 0;
  let limits: MonthLimits = { usd: {} };

  const total = el("div", "lm-total");
  const when = el("div", "lm-when");
  const parts = Object.fromEntries(LIMIT_KEYS.map((key) => [key, limitPart(key, edit)])) as Record<LimitKey, LimitPart>;
  const band = setting("limit-total", el("div", "lm-band", [el("div", "lm-band-row", [el("div", "lm-band-text", [total, when]), parts.total.pick.el]), parts.total.bar, parts.total.held]));
  const rows = SPEND_GROUPS.map((g) => setting(`limit-${g}`, el("div", "lm-row", [
    el("div", "lm-name", [GROUPS[g][0], el("small", undefined, [GROUPS[g][1]])]),
    el("div", "lm-count", [parts[g].bar, parts[g].spent, parts[g].held]),
    el("div", "lm-pick", [parts[g].pick.el]),
  ])));
  const actions = segments<LimitAction>(nameOf("limit-reached"), ACTIONS, (reached) => edit((d) => { d.limits = { ...d.limits, usd: d.limits?.usd ?? {}, reached }; }), "limit-reached");
  const silences = [{ options: SILENCE_MINUTES.map((m) => ({ value: String(m), label: silenceLabel(m) })) }];
  const silence = dropdown({
    label: nameOf("microphone-silence"),
    name: "microphone-silence",
    value: String(DEFAULT_SILENCE_MINUTES),
    groups: silences,
    onChange: (value) => edit((d) => { d.voice.silenceMinutes = SILENCE_MINUTES.find((m) => String(m) === value); }),
  });
  const unknown = el("span");
  host.replaceChildren(
    band,
    block("Of that", [...rows, row("limit-reached", actions.el, "Talking to you never stops by itself.")]),
    block("Voice", [row("microphone-silence", silence.el, "Not while Engine works or speaks.")]),
    el("p", "lm-foot", ["Only models you pay for by key are counted. Models on this Mac and subscriptions are not. Amounts are estimates from public prices.", unknown]),
  );

  function paint(): void {
    const known = typeof spend === "object" ? spend : undefined;
    when.textContent = known ? monthText(now()) : "";
    total.textContent = known ? spentText(known.usd.total, limits.usd.total, "") : typeof spend === "string" ? spend : "Counting…";
    for (const key of LIMIT_KEYS) parts[key].show(known?.usd[key], limits, monthName(now()), paid);
    const missing = known?.unknownCalls ?? 0;
    unknown.textContent = missing === 0 ? "" : ` ${calls(missing)} this month ${missing === 1 ? "has" : "have"} no known price and ${missing === 1 ? "is" : "are"} not counted.`;
  }
  paint();

  return {
    show(draft) {
      silence.update(silences, String(draft.voice.silenceMinutes ?? DEFAULT_SILENCE_MINUTES));
      limits = draft.limits ?? { usd: {} };
      actions.show(limits.reached ?? DEFAULT_LIMIT_ACTION);
      paint();
    },
    async refresh() {
      const mine = ++asked;
      const usage = await loadUsage(api, monthStart(now()));
      if (mine !== asked) return;
      paid = (usage.kind === "ok" ? usage.usage.paid : undefined) ?? HELD_GROUPS;
      spend = usage.kind === "ok" ? spendOf(usage.usage.rows) : usage.kind === "off" ? "Engine can't count money right now." : "The engine is not reachable.";
      paint();
    },
  };
}
