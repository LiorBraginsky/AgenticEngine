export type TurnFate = "open" | "kept" | "retracted";

const MAX_FATES = 64;

export class ContinuationWindow {
  private open: { id: string; endedAt: number } | undefined;
  private last: string | undefined;
  private readonly fates = new Map<string, TurnFate>();
  private readonly watchers = new Map<string, ((kept: boolean) => void)[]>();

  constructor(
    readonly ms: number,
    private readonly onKept: (turnId: string) => void,
  ) {}

  ended(turnId: string, endedAt: number, final: boolean): void {
    this.keep();
    this.last = turnId;
    this.fates.set(turnId, "open");
    if (this.fates.size > MAX_FATES) {
      const oldest = this.fates.keys().next().value;
      if (oldest !== undefined) this.fates.delete(oldest);
    }
    if (final) this.settle(turnId);
    else this.open = { id: turnId, endedAt };
  }

  mayGoOn(speechStart: number): string | undefined {
    const open = this.open;
    return open && speechStart - open.endedAt < this.ms ? open.id : undefined;
  }

  retract(turnId: string): void {
    if (this.open?.id !== turnId) return;
    this.open = undefined;
    this.fates.set(turnId, "retracted");
    this.tell(turnId, false);
  }

  continued(speechStart: number): string | undefined {
    const id = this.mayGoOn(speechStart);
    if (id !== undefined) this.retract(id);
    return id;
  }

  due(now: number, undecided: number | undefined): void {
    const open = this.open;
    if (!open || now - open.endedAt < this.ms) return;
    if (undecided !== undefined && undecided - open.endedAt < this.ms) return;
    this.keep();
  }

  keep(turnId?: string): void {
    const open = this.open;
    if (!open || (turnId !== undefined && open.id !== turnId)) return;
    this.open = undefined;
    this.settle(open.id);
  }

  fate(turnId: string): TurnFate {
    return this.fates.get(turnId) ?? "kept";
  }

  watch(turnId: string, cb: (kept: boolean) => void): void {
    this.watchers.set(turnId, [...(this.watchers.get(turnId) ?? []), cb]);
  }

  get unsettledTurn(): string | undefined {
    return this.last !== undefined && this.fate(this.last) !== "kept" ? this.last : undefined;
  }

  get until(): number | undefined {
    return this.open ? this.open.endedAt + this.ms : undefined;
  }

  private settle(turnId: string): void {
    if (this.fates.get(turnId) !== "open") return;
    this.fates.set(turnId, "kept");
    this.tell(turnId, true);
    this.onKept(turnId);
  }

  private tell(turnId: string, kept: boolean): void {
    const list = this.watchers.get(turnId);
    this.watchers.delete(turnId);
    for (const cb of list ?? []) cb(kept);
  }
}

const MAX_LINKS = 32;
export const LINK_WAIT_MS = 1_000;

export interface GateTaker {
  readonly window: ContinuationWindow;
  tick(): void;
}

export class TurnGate {
  private readonly links = new Map<string, string>();
  private readonly waiting = new Set<(kept: boolean) => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly linkWaiters = new Set<() => void>();
  private sent: string | undefined;
  private readonly starts = new Map<string, number>();

  constructor(
    private readonly taker: () => GateTaker | undefined,
    private readonly now: () => number,
    private readonly onLeft: (startedAt: number) => void = () => undefined,
  ) {}

  spokenFrom(turnId: string, startedAt: number): void {
    this.starts.set(turnId, startedAt);
    if (this.starts.size > MAX_LINKS) {
      const oldest = this.starts.keys().next().value;
      if (oldest !== undefined) this.starts.delete(oldest);
    }
  }

  startedAt(turnId: string): number | undefined {
    return this.starts.get(turnId);
  }

  sentToApp(turnId: string): void {
    this.sent = turnId;
  }

  retracted(turnId: string): void {
    if (this.sent === turnId) this.sent = undefined;
  }

  linked(clientSessionId: string): Promise<void> | undefined {
    const turnId = this.sent;
    if (turnId === undefined || this.links.has(clientSessionId) || this.isLinked(turnId)) return undefined;
    return this.nextLink().then(() => {
      if (!this.isLinked(turnId)) this.retracted(turnId);
    });
  }

  private isLinked(turnId: string): boolean {
    return [...this.links.values()].includes(turnId);
  }

  link(turnId: string, clientSessionId: string): void {
    this.links.delete(clientSessionId);
    this.links.set(clientSessionId, turnId);
    if (this.links.size > MAX_LINKS) {
      const oldest = this.links.keys().next().value;
      if (oldest !== undefined) this.links.delete(oldest);
    }
    for (const wake of [...this.linkWaiters]) wake();
  }

  kept(clientSessionId: string): Promise<boolean> | undefined {
    if (this.links.has(clientSessionId) || !this.awaitsLink()) return this.keptNow(clientSessionId);
    return this.nextLink().then(() => this.keptNow(clientSessionId) ?? true);
  }

  private nextLink(): Promise<void> {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => wake(), LINK_WAIT_MS);
      const wake = () => {
        clearTimeout(timer);
        this.linkWaiters.delete(wake);
        resolve();
      };
      this.linkWaiters.add(wake);
    });
  }

  private awaitsLink(): boolean {
    const turn = this.taker()?.window.unsettledTurn;
    return turn !== undefined && ![...this.links.values()].includes(turn);
  }

  private keptNow(clientSessionId: string): Promise<boolean> | undefined {
    const turnId = this.links.get(clientSessionId);
    if (turnId === undefined) return undefined;
    const window = this.taker()?.window;
    const fate = window?.fate(turnId) ?? "kept";
    if (!window || fate !== "open") return Promise.resolve(fate === "kept");
    const answer = new Promise<boolean>((resolve) => {
      const once = (kept: boolean) => {
        this.waiting.delete(once);
        resolve(kept);
      };
      this.waiting.add(once);
      window.watch(turnId, once);
    });
    this.wakeAtWindowEnd();
    return answer;
  }

  settleAll(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.sent !== undefined && !this.isLinked(this.sent)) this.onLeft(this.startedAt(this.sent) ?? 0);
    this.sent = undefined;
    for (const once of [...this.waiting]) once(true);
    for (const wake of [...this.linkWaiters]) wake();
  }

  private wakeAtWindowEnd(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const until = this.taker()?.window.until;
    if (until === undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.taker()?.tick();
    }, Math.max(0, until - this.now()) + 1);
  }
}
