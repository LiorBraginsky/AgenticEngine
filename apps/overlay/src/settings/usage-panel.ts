import type { UsageDaysReply, UsageRow } from "@agentic/contracts";
import { barChart, el, segments, seriesKey, tooltip, type Segments } from "../ui/index.js";
import { loadSettings, loadUsageDays, type SettingsApiDeps, type UsageDaysResult } from "./api.js";
import { block, setting } from "./dom.js";
import { nameOf } from "./index-of-settings.js";
import { modelName } from "./my-models.js";
import { OWN_SERVER, serviceMark, serviceOf, type Service } from "./model-service.js";
import { buildRef } from "./refs.js";
import { spendingOf, yearStart, type PaidPart, type SpendBy, type Spending, type SpendNames, type SpendPart, type SpendSpan, type SpendTime } from "./spending-sums.js";
import type { SettingsView } from "./types.js";
import { calls, costOf, detailOf, missingCost, usdText, type UsageSum } from "./usage-view.js";
import { vendorName } from "./who-panel.js";

type Look = "chart" | "list";

const LOOKS = [{ value: "chart", label: "Chart" }, { value: "list", label: "List" }] as const;
const BY = [{ value: "work", label: "Work" }, { value: "model", label: "Model" }, { value: "service", label: "Service" }] as const;
const SPANS = [{ value: "week", label: "7 days" }, { value: "month", label: "Month" }, { value: "year", label: "Year" }] as const;
const LOGO_PX = 18;
const LEAST_STEP_USD = 0.01;

export function sourceName({ billing, endpoint, provider }: UsageRow, catalog?: SettingsView["catalog"]): string {
  if (billing === "local") return "On this Mac";
  const entry = catalog?.providers.find((p) => (endpoint === null ? p.vendor === provider && p.endpoint === undefined : p.endpoint?.name === endpoint));
  return entry?.name ?? endpoint ?? vendorName(provider, catalog?.providers);
}

const refOf = (r: UsageRow): string => buildRef({ vendor: r.provider, model: r.model, endpoint: r.endpoint ?? "" });

function serviceFrom(view: SettingsView | undefined, row: UsageRow): Service {
  const name = sourceName(row, view?.catalog);
  if (row.billing === "local") return { name, local: true };
  if (view === undefined) return { name };
  const { name: kind, logo } = serviceOf(view, refOf(row));
  return kind === OWN_SERVER ? { name: kind } : { name, ...(logo === undefined ? {} : { logo }) };
}

function namesFrom(view: SettingsView | undefined): SpendNames {
  return {
    service: (r) => sourceName(r, view?.catalog),
    model: (r) => {
      const ref = refOf(r);
      return view?.settings.myModels?.find((m) => m.ref === ref)?.name ?? (view === undefined ? r.model : modelName(view, ref));
    },
  };
}

const inUs = (date: Date, parts: Intl.DateTimeFormatOptions): string => date.toLocaleDateString("en-US", parts);
const titleOf = ({ start }: SpendTime, span: SpendSpan): string => inUs(start, span === "year" ? { month: "long", year: "numeric" } : { month: "long", day: "numeric" });
const tickOf = ({ start }: SpendTime, span: SpendSpan): string => (span === "year" ? inUs(start, { month: "short" }) : String(start.getDate()));
const totalOf = (sum: UsageSum): string => (sum.calls === 0 ? "Nothing spent" : sum.usd === null ? costOf(sum) : usdText(sum.usd));

function shareText(share: number): string {
  const percent = Math.round(share * 100);
  return share > 0 && percent === 0 ? "<1%" : `${percent}%`;
}

function chart({ paid, times }: Spending, span: SpendSpan): HTMLElement {
  return barChart({
    label: `${nameOf("usage-activity")}, ${span === "year" ? "month by month" : "day by day"}`,
    series: paid,
    columns: times.map((t, i) => {
      const note = missingCost(t.sum);
      return { title: titleOf(t, span), tick: tickOf(t, span), values: paid.map((p) => p.usd[i] ?? 0), total: totalOf(t.sum), ...(note === null ? {} : { note }) };
    }),
    leastStep: LEAST_STEP_USD,
    format: usdText,
    formatTick: (usd, step) => `$${usd.toLocaleString("en-US", step < 1 ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : {})}`,
  });
}

function list({ paid, times }: Spending, span: SpendSpan): HTMLElement {
  const head = (text: string, scope: "col" | "row"): HTMLElement => {
    const th = el("th", undefined, [text]);
    th.scope = scope;
    return th;
  };
  const lines = times.map((t, i) => ({ t, i })).filter(({ t }) => t.sum.calls > 0).reverse().map(({ t, i }) => el("tr", undefined, [
    head(titleOf(t, span), "row"),
    ...paid.map((p) => el("td", undefined, [p.usd[i] ? usdText(p.usd[i]) : "–"])),
    el("td", undefined, [totalOf(t.sum), missingCost(t.sum) === null ? null : el("small", undefined, [missingCost(t.sum)])]),
  ]));
  const table = el("table", "us-list", [
    el("thead", undefined, [el("tr", undefined, [head(span === "year" ? "Month" : "Day", "col"), ...paid.map((p) => head(p.name, "col")), head("All", "col")])]),
    el("tbody", undefined, lines),
  ]);
  const scroll = el("div", "us-scroll", [table]);
  new window.ResizeObserver(() => scroll.toggleAttribute("data-wide", scroll.scrollWidth > scroll.clientWidth)).observe(scroll);
  scroll.tabIndex = 0;
  scroll.setAttribute("role", "region");
  scroll.setAttribute("aria-label", nameOf("usage-activity"));
  return scroll;
}

const noPrice = (sum: UsageSum): string => (sum.billings.has("metered") ? "No price, not in the limit" : costOf(sum));

function legend({ paid, unpriced, all }: Spending, detailed: boolean, markOf: (row: UsageRow) => Element): HTMLElement {
  const line = (part: SpendPart, from: string, mark: HTMLElement, end: readonly string[]): HTMLElement => el("li", "us-line", [
    el("span", "us-mark", [mark, part.first !== undefined ? markOf(part.first) : part.key === "other" ? el("i", "us-blank") : null]),
    el("span", "us-name", [part.name, detailed ? el("small", undefined, [`${from} · ${detailOf(part.sum)}`]) : null]),
    ...end.slice(0, -1).map((text) => el("span", "us-share", [text])),
    el("strong", undefined, [end.at(-1)]),
  ]);
  const priced = (p: PaidPart): HTMLElement => line(p, p.holds.length > 0 ? p.holds.join(", ") : p.service, seriesKey(p), [shareText(p.share), p.sum.calls === 0 ? usdText(0) : totalOf(p.sum)]);
  return el("ul", "us-legend", [
    ...paid.map(priced),
    ...unpriced.map((p) => line(p, p.service, seriesKey(null), [noPrice(p.sum)])),
    el("li", "us-line us-all", [el("span", "us-name", ["All"]), el("strong", undefined, [totalOf(all)])]),
  ]);
}

const AMOUNTS = [
  { title: "Amounts are estimates", text: "They come from public prices, so your bill may differ." },
  { title: "Cloud voice", text: "It has no known price and is not in the sum." },
];

export function footText({ all, unknownIn }: Spending, since: number): string {
  const n = all.unknownCost;
  return [
    "Amounts are estimates, without cloud voice.",
    n === 0 ? null : `${calls(n)} in this time ${n === 1 ? "has" : "have"} no known price and ${n === 1 ? "is" : "are"} not in the sum or in the limit: ${unknownIn.join(", ")}.`,
    `Counted on this Mac since ${inUs(new Date(since), { day: "numeric", month: "long", year: "numeric" })}.`,
  ].filter((t) => t !== null).join(" ");
}

export interface UsagePanelDeps {
  api: SettingsApiDeps;
  onRead?: (read: UsageDaysResult) => void;
  now?: () => Date;
}

export function mountUsagePanel(host: HTMLElement, { api, onRead, now = () => new Date() }: UsagePanelDeps): { refresh(): Promise<boolean> } {
  const pick: { look: Look; by: SpendBy; span: SpendSpan } = { look: "chart", by: "work", span: "month" };
  let asked = 0;
  let shown = "";
  let read: { usage: UsageDaysReply; names: SpendNames; markOf: (row: UsageRow) => Element; at: Date } | undefined;

  function choice<K extends keyof typeof pick>(key: K, label: string, options: Parameters<typeof segments<(typeof pick)[K]>>[1]): Segments<(typeof pick)[K]> {
    const picks = segments<(typeof pick)[K]>(label, options, (value) => { pick[key] = value; draw(); }, `usage-${key}`);
    picks.show(pick[key]);
    return picks;
  }
  const body = el("div", "us-body");
  const foot = el("p", "us-foot");
  const about = el("div", "us-about", [tooltip(foot, { about: "these amounts", points: AMOUNTS })]);
  const tools = el("div", "us-tools", [
    setting("usage-models", choice("by", nameOf("usage-models"), BY).el),
    setting("usage-period", choice("span", nameOf("usage-period"), SPANS).el),
  ]);
  const looks = choice("look", "Chart or list", LOOKS).el;
  const where = setting("usage-activity", block(nameOf("usage-activity"), [tools, body, about], looks));
  where.hidden = true;
  host.replaceChildren(where);
  const note = (text: string): HTMLElement => el("p", "us-note", [text]);

  function draw(): void {
    if (read === undefined) return;
    const { usage, names, markOf, at } = read;
    const empty = usage.since === null;
    for (const part of [tools, looks, about]) part.hidden = empty;
    if (usage.since === null) return body.replaceChildren(note("Nothing yet. Every call to an AI will be counted here."));
    const spending = spendingOf(usage.rows, { by: pick.by, span: pick.span, now: at, names });
    const { all } = spending;
    foot.textContent = footText(spending, usage.since);
    if (all.calls === 0) return body.replaceChildren(note("Nothing in this time."));
    const picture = pick.look === "list" ? list(spending, pick.span) : all.usd ? chart(spending, pick.span) : note(all.unknownCost > 0 ? "Nothing with a known price in this time." : "Nothing cost money in this time.");
    body.replaceChildren(picture, legend(spending, pick.look === "list" && pick.by === "model", markOf));
  }

  return {
    async refresh() {
      const mine = ++asked;
      const at = now();
      const [usage, settings] = await Promise.all([loadUsageDays(api, yearStart(at)), loadSettings(api)]);
      if (mine !== asked) return false;
      onRead?.(usage);
      where.hidden = usage.kind !== "ok";
      if (usage.kind !== "ok") {
        shown = "";
        return true;
      }
      const view = settings.kind === "ok" ? settings.view : undefined;
      const next = JSON.stringify([usage.usage, view?.catalog.providers, view?.settings.myModels, at.toDateString()]);
      if (next === shown) return true;
      shown = next;
      read = { usage: usage.usage, names: namesFrom(view), markOf: (row) => serviceMark(serviceFrom(view, row), LOGO_PX), at };
      draw();
      return true;
    },
  };
}
