import {
  answered, DEFAULT_LIMIT_ACTION, HELD_GROUPS, heldBy, type HeldGroup, heldText, holdsWork, type LimitKey, limitText, marked, type MonthLimits, type MonthMark, monthName, monthStart, type ProactiveAction, reachedLimits, type Spend, spendOf, type UsageReply, withMark,
} from "@agentic/contracts";
import { background } from "@agentic/kernel";
import type { SettingsStore } from "./store.js";

const OF: Readonly<Record<LimitKey, string>> = { total: "this month", task: "tasks this month", conversation: "conversation this month", memory: "memory this month" };
const EACH: Readonly<Record<LimitKey, string>> = { total: "everything", task: "tasks", conversation: "conversation", memory: "memory" };
const CHECK_MS = 10 * 60_000;
const ASK_AGAIN_FROM_HOUR = 8;

type Reached = ReturnType<typeof reachedLimits>;

export interface ReachedLimits {
  id: string;
  label: string;
  text: string;
  action: Extract<ProactiveAction, { kind: "open_limits" }>;
}

export interface MonthLimitsDeps {
  settings: Pick<SettingsStore, "get" | "save">;
  usage: (from: number) => UsageReply | undefined;
  paid: (group: HeldGroup) => boolean;
  tell: (reached: ReachedLimits) => Promise<boolean>;
  free?: (group: HeldGroup) => void;
  now?: () => number;
}

const amounts = (reached: Reached): MonthMark["usd"] => Object.fromEntries(reached.map(({ key, limit }) => [key, limit]));

function reachedText(reached: Reached): string {
  const [first, ...more] = reached;
  if (more.length === 0) return `You reached your ${limitText(first!.limit)} limit for ${OF[first!.key]}`;
  const each = reached.map(({ key, limit }) => `${limitText(limit)} for ${EACH[key]}`);
  return `You reached your limits this month: ${each.slice(0, -1).join(", ")} and ${each.at(-1)}`;
}

export class MonthLimitsWatch {
  private told: MonthMark | undefined;
  private asked: (MonthMark & { day: string }) | undefined;
  private spent: { month: string; usd: Spend["usd"] } | undefined;
  private held = new Set<HeldGroup>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly now: () => number;

  constructor(private readonly deps: MonthLimitsDeps) {
    this.now = deps.now ?? Date.now;
  }

  start(): void {
    const { limits } = this.deps.settings.get();
    const stops = (limits?.reached ?? DEFAULT_LIMIT_ACTION) !== "tell";
    this.held = new Set(HELD_GROUPS.filter((g) => stops && (limits?.usd[g] ?? limits?.usd.total) !== undefined));
    this.timer = setInterval(() => this.check(), CHECK_MS);
    this.timer.unref();
    this.check();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  waits(group: HeldGroup): boolean {
    const { limits } = this.deps.settings.get();
    const month = this.month();
    return this.reached(limits).some(({ key, limit }) => heldBy(key, [group]).length > 0 && holdsWork(limits, month, key, limit));
  }

  check(): void {
    this.spent = undefined;
    const month = this.month();
    const { limits } = this.deps.settings.get();
    const reached = this.reached(limits);
    const paid = reached.length === 0 ? [] : HELD_GROUPS.filter((g) => this.deps.paid(g));
    const holding = reached.filter(({ key, limit }) => holdsWork(limits, month, key, limit) && heldBy(key, paid).length > 0);
    const waiting = HELD_GROUPS.filter((g) => holding.some(({ key }) => heldBy(key, paid).includes(g)));
    if (limits !== undefined) this.news(month, limits, reached, holding, paid);
    for (const group of HELD_GROUPS) {
      if (waiting.includes(group)) this.held.add(group);
      else if (this.held.delete(group)) this.deps.free?.(group);
    }
  }

  private news(month: string, limits: MonthLimits, reached: Reached, holding: Reached, paid: readonly HeldGroup[]): void {
    const asks = (limits.reached ?? DEFAULT_LIMIT_ACTION) === "ask" && this.asksNow(month, holding);
    const wasTold = ({ key, limit }: Reached[number]): boolean => marked(this.told, month, key, limit) || marked(limits.told, month, key, limit);
    const news = reached.filter((r) => !wasTold(r) || (asks && holding.includes(r)));
    if (news.length === 0) return;
    const mark = { month, usd: amounts(news) };
    this.told = withMark(this.told, mark);
    const groups = HELD_GROUPS.filter((g) => news.some((r) => holding.includes(r) && heldBy(r.key, paid).includes(g)));
    const next = new Date(this.now());
    next.setMonth(next.getMonth() + 1, 1);
    const until = asks ? "for your answer" : `until ${next.toLocaleDateString("en-GB", { month: "long" })}`;
    const [{ key }] = news as [Reached[number]];
    const [id, label] = news.length === 1 ? [key, OF[key]] : ["several", "limits this month"];
    background(this.tell(mark, {
      id,
      label: `${label[0]!.toUpperCase()}${label.slice(1)}`,
      text: `${reachedText(news)}${groups.length === 0 ? "" : `, so ${heldText(groups)} ${until}`}.`,
      action: { kind: "open_limits", ...(asks ? { ask: { month, usd: amounts(holding) } } : {}) },
    }), "limits");
  }

  private asksNow(month: string, holding: Reached): boolean {
    if (holding.length === 0) return false;
    const now = new Date(this.now());
    const day = now.toDateString();
    const sameQuestion = holding.every(({ key, limit }) => answered(this.asked, month, key, limit));
    if (sameQuestion && (this.asked?.day === day || now.getHours() < ASK_AGAIN_FROM_HOUR)) return false;
    this.asked = { month, day, usd: amounts(holding) };
    return true;
  }

  private async tell(mark: MonthMark, news: ReachedLimits): Promise<void> {
    if (!(await this.deps.tell(news))) return;
    const settings = this.deps.settings.get();
    const { limits } = settings;
    if (limits === undefined || Object.entries(mark.usd).every(([key, usd]) => marked(limits.told, mark.month, key as LimitKey, usd))) return;
    const saved = this.deps.settings.save({ ...settings, limits: { ...limits, told: withMark(limits.told, mark) } });
    if (!saved.ok) console.error("[limits] could not save that a limit was told");
  }

  private month(): string {
    return monthName(new Date(this.now()));
  }

  private reached(limits: MonthLimits | undefined): Reached {
    if (Object.values(limits?.usd ?? {}).every((usd) => usd === undefined)) return [];
    const month = this.month();
    if (this.spent?.month !== month) this.spent = { month, usd: spendOf(this.deps.usage(monthStart(new Date(this.now())))?.rows ?? []).usd };
    return reachedLimits(limits, this.spent.usd);
  }
}
