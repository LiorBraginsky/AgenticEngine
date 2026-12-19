/**
 * The continuation window: speech this soon after a turn ended continues it, even while its
 * reply already speaks ("Remind me tomorrow morning… [2 s pause] …to call mum"). The half is
 * taken back and the whole phrase is answered as one turn. Until the window has passed a turn is
 * not final, so the brain answering it may not act (TurnGate, AdvanceHooks.turnKept).
 *
 * ContinuationWindow is the TurnTaker's part (pure, wall clock passed in). TurnGate is the voice
 * session's part: which brain session answers which spoken turn, and who waits for its fate.
 */

export type TurnFate = "open" | "kept" | "retracted";

/** Fates remembered (oldest dropped first); an unknown turn counts as kept. */
const MAX_FATES = 64;

export class ContinuationWindow {
  private open: { id: string; endedAt: number } | undefined;
  /** The last turn that ended (open, kept or taken back). */
  private last: string | undefined;
  private readonly fates = new Map<string, TurnFate>();
  /** Told once whether an open turn was kept (true) or taken back (false). */
  private readonly watchers = new Map<string, ((kept: boolean) => void)[]>();

  /** `ms`: the window; `onKept`: a turn became final (each ended turn gets it at most once). */
  constructor(
    readonly ms: number,
    private readonly onKept: (turnId: string) => void,
  ) {}

  /** A turn ended (wall ms). The one before it stays as it is; a `final` one is kept at once. */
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

  /** Speech that began at `speechStart` (wall ms) continues the open turn: it is taken back. */
  continued(speechStart: number): string | undefined {
    const open = this.open;
    if (!open || speechStart - open.endedAt >= this.ms) return undefined;
    this.open = undefined;
    this.fates.set(open.id, "retracted");
    this.tell(open.id, false);
    return open.id;
  }

  /**
   * At `now`, keep the open turn once its window passed, unless speech that began inside the
   * window is still being heard and not yet long enough to count (`undecided`: when it began).
   */
  due(now: number, undecided: number | undefined): void {
    const open = this.open;
    if (!open || now - open.endedAt < this.ms) return;
    if (undecided !== undefined && undecided - open.endedAt < this.ms) return;
    this.keep();
  }

  /** The open turn (or only `turnId`, if that is the open one) stays as it is, window over or not. */
  keep(turnId?: string): void {
    const open = this.open;
    if (!open || (turnId !== undefined && open.id !== turnId)) return;
    this.open = undefined;
    this.settle(open.id);
  }

  fate(turnId: string): TurnFate {
    return this.fates.get(turnId) ?? "kept";
  }

  /** `cb` hears once whether the turn, open now, is kept or taken back. */
  watch(turnId: string, cb: (kept: boolean) => void): void {
    this.watchers.set(turnId, [...(this.watchers.get(turnId) ?? []), cb]);
  }

  /** The last ended turn while it is not final: open, or taken back (its brain must still hear so). */
  get unsettledTurn(): string | undefined {
    return this.last !== undefined && this.fate(this.last) !== "kept" ? this.last : undefined;
  }

  /** When the open turn's window ends (wall ms), if a turn is open. */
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

/** Brain sessions remembered per voice socket (oldest dropped first). */
const MAX_LINKS = 32;
/**
 * How long a brain session not linked yet waits for its turn_link while a spoken turn is open and
 * unlinked. turn_link goes out on the voice socket right after session_start on the main one, so
 * the daemon can see the brain session first; a typed turn waits at most this long.
 */
export const LINK_WAIT_MS = 1_000;

/** What the gate needs from the voice session's current TurnTaker. */
export interface GateTaker {
  readonly window: ContinuationWindow;
  tick(): void;
}

export class TurnGate {
  /** client_session_id (turn_link) → the spoken turn that brain session answers. */
  private readonly links = new Map<string, string>();
  /** Brains still waiting; all may act when the session stops (the taker and its window are gone). */
  private readonly waiting = new Set<(kept: boolean) => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Waiting for the next turn_link (see LINK_WAIT_MS). */
  private readonly linkWaiters = new Set<() => void>();

  constructor(
    private readonly taker: () => GateTaker | undefined,
    private readonly now: () => number,
  ) {}

  link(turnId: string, clientSessionId: string): void {
    this.links.delete(clientSessionId);
    this.links.set(clientSessionId, turnId);
    if (this.links.size > MAX_LINKS) {
      const oldest = this.links.keys().next().value;
      if (oldest !== undefined) this.links.delete(oldest);
    }
    for (const wake of [...this.linkWaiters]) wake();
  }

  /** A spoken turn is linked to this brain session (turn_link): the user said it, not typed it. */
  linked(clientSessionId: string): boolean {
    return this.links.has(clientSessionId);
  }

  /**
   * true once the spoken turn this brain session answers is final, false when it was taken back.
   * undefined: no spoken turn is linked to it (a typed turn).
   */
  kept(clientSessionId: string): Promise<boolean> | undefined {
    if (this.links.has(clientSessionId) || !this.awaitsLink()) return this.keptNow(clientSessionId);
    // A spoken turn is open and its link may still be on its way: this may be its brain session.
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => wake(), LINK_WAIT_MS);
      const wake = () => {
        clearTimeout(timer);
        this.linkWaiters.delete(wake);
        resolve();
      };
      this.linkWaiters.add(wake);
    }).then(() => this.keptNow(clientSessionId) ?? true);
  }

  /** A spoken turn that is not final (open or already taken back) has no brain session linked yet. */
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

  /** The session stopped: nobody can go on with a turn, every brain still waiting may act. */
  settleAll(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    for (const once of [...this.waiting]) once(true);
    for (const wake of [...this.linkWaiters]) wake();
  }

  /** Mic frames may have stopped: wake the taker when the window ends (its next frames decide). */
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
