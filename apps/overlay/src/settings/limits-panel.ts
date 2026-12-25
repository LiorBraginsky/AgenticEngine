import { DEFAULT_SILENCE_MINUTES, monthStart, SILENCE_MINUTES, SPEND_GROUPS, spendOf, type Spend, type SpendGroup } from "@agentic/contracts";
import { el } from "../ui/ds.js";
import { loadUsage, type SettingsApiDeps } from "./api.js";
import { block, row, select } from "./dom.js";
import type { EngineSettings } from "./types.js";
import { aboutUsd, calls } from "./usage-view.js";

const GROUPS: Readonly<Record<SpendGroup, readonly [name: string, about: string]>> = {
  task: ["Tasks", "Work in the background"],
  conversation: ["Conversation", "What you ask and hear"],
  memory: ["Memory", "Facts and summaries"],
};

const silenceLabel = (m: (typeof SILENCE_MINUTES)[number]): string => (m === "never" ? "Never" : m === 1 ? "1 minute" : `${m} minutes`);

export function monthText(now: Date): string {
  const left = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate() - now.getDate() + 1;
  return `Everything together in ${now.toLocaleDateString("en-GB", { month: "long" })}, ${left === 1 ? "the last day" : `${left} days left`}`;
}

export interface LimitsPanelDeps {
  api: SettingsApiDeps;
  edit(change: (draft: EngineSettings) => void): void;
  now?: () => Date;
}

export function mountLimitsPanel(host: HTMLElement, { api, edit, now = () => new Date() }: LimitsPanelDeps): { show(draft: EngineSettings): void; refresh(): Promise<void> } {
  let spend: Spend | string | undefined;
  let asked = 0;

  const total = el("div", "lm-total");
  const when = el("div", "lm-when");
  const band = el("div", "lm-band", [el("div", "lm-band-row", [el("div", "lm-band-text", [total, when])])]);
  const groups = { task: el("div", "lm-spent"), conversation: el("div", "lm-spent"), memory: el("div", "lm-spent") } satisfies Record<SpendGroup, HTMLElement>;
  const rows = SPEND_GROUPS.map((g) => el("div", "lm-row", [el("div", "lm-name", [GROUPS[g][0], el("small", undefined, [GROUPS[g][1]])]), el("div", "lm-count", [groups[g]])]));
  const silence = select("microphone-silence", SILENCE_MINUTES.map((m) => ({ value: String(m), label: silenceLabel(m) })), String(DEFAULT_SILENCE_MINUTES), (value) =>
    edit((d) => { d.voice.silenceMinutes = SILENCE_MINUTES.find((m) => String(m) === value); }));
  const unknown = el("span");
  host.replaceChildren(
    band,
    block("Of that", rows),
    block("Voice", [row("microphone-silence", silence, "Not while Engine works or speaks.")]),
    el("p", "lm-foot", ["Only models you pay for by key are counted. Models on this Mac and subscriptions are not. Amounts are estimates from public prices.", unknown]),
  );

  function paint(): void {
    when.textContent = typeof spend === "object" ? monthText(now()) : "";
    total.textContent = typeof spend === "object" ? aboutUsd(spend.usd.total) : (spend ?? "Counting…");
    for (const g of SPEND_GROUPS) groups[g].textContent = typeof spend === "object" ? aboutUsd(spend.usd[g]) : "";
    const missing = typeof spend === "object" ? spend.unknownCalls : 0;
    unknown.textContent = missing === 0 ? "" : ` ${calls(missing)} this month ${missing === 1 ? "has" : "have"} no known price and ${missing === 1 ? "is" : "are"} not counted.`;
  }
  paint();

  return {
    show(draft) {
      silence.value = String(draft.voice.silenceMinutes ?? DEFAULT_SILENCE_MINUTES);
    },
    async refresh() {
      const mine = ++asked;
      const usage = await loadUsage(api, monthStart(now()));
      if (mine !== asked) return;
      spend = usage.kind === "ok" ? spendOf(usage.usage.rows) : usage.kind === "off" ? "Engine can't count money right now." : "The engine is not reachable.";
      paint();
    },
  };
}
