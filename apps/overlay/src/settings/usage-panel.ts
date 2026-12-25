import type { UsageReply, UsageRow } from "@agentic/contracts";
import { background } from "../lifecycle/background.js";
import { el, popup } from "../ui/ds.js";
import { loadSettings, loadUsage, type SettingsApiDeps } from "./api.js";
import { setting } from "./dom.js";
import type { SettingsView } from "./types.js";
import { renderUsage } from "./usage-view.js";
import { vendorName } from "./who-panel.js";

const PERIODS = [
  { value: "today", label: "Today", days: 1 },
  { value: "week", label: "Last 7 days", days: 7 },
  { value: "month", label: "Last 30 days", days: 30 },
  { value: "all", label: "All time", days: null },
] as const;
type Period = (typeof PERIODS)[number]["value"];

export function periodStart(period: Period, now: Date): number | undefined {
  const days = PERIODS.find((p) => p.value === period)?.days ?? null;
  return days === null ? undefined : new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1)).getTime();
}

export function sourceName({ billing, endpoint, provider }: UsageRow, catalog?: SettingsView["catalog"]): string {
  if (billing === "local") return "On this Mac";
  if (endpoint === null) return vendorName(provider);
  return catalog?.providers.find((p) => p.endpoint?.name === endpoint)?.name ?? endpoint;
}

export interface UsagePanelDeps {
  api: SettingsApiDeps;
  period: HTMLElement;
  now?: () => Date;
}

export function mountUsagePanel(host: HTMLElement, deps: UsagePanelDeps): { refresh(): Promise<void> } {
  const now = deps.now ?? (() => new Date());
  let period: Period = "month";
  let asked = 0;
  let shown = "";
  const picker = setting("usage-period", popup({
    label: "Period",
    options: PERIODS,
    value: period,
    onChange: (value) => {
      period = PERIODS.find((p) => p.value === value)?.value ?? period;
      host.setAttribute("aria-busy", "true");
      background(refresh(), "settings/usage-panel");
    },
  }));

  const note = (text: string): HTMLElement => el("p", "us-note", [text]);

  function show(usage: UsageReply, catalog: SettingsView["catalog"] | undefined): void {
    const next = JSON.stringify([usage, catalog?.providers]);
    if (next === shown) return;
    shown = next;
    if (usage.since === null) {
      deps.period.replaceChildren();
      host.replaceChildren(note("Nothing yet. Every call to an AI will be counted here."));
      return;
    }
    if (!deps.period.contains(picker)) deps.period.replaceChildren(picker);
    const since = new Date(usage.since).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
    host.replaceChildren(
      ...(usage.rows.length > 0 ? renderUsage(usage.rows, (r) => sourceName(r, catalog)) : [note("Nothing in this time.")]),
      el("p", "us-foot", [`Counted on this Mac since ${since}. Costs are estimates from public prices, so your bill may differ.`]),
    );
  }

  async function refresh(): Promise<void> {
    const mine = ++asked;
    const [usage, settings] = await Promise.all([loadUsage(deps.api, periodStart(period, now())), loadSettings(deps.api)]);
    if (mine !== asked) return;
    host.removeAttribute("aria-busy");
    if (usage.kind === "ok") return show(usage.usage, settings.kind === "ok" ? settings.view.catalog : undefined);
    shown = "";
    host.replaceChildren(note(usage.kind === "off" ? "Engine can't count usage right now." : "The engine is not reachable."));
  }

  return { refresh };
}
