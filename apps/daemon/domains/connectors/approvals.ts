/**
 * The approval gate for connector tools with policy `ask` (ADR-0022 §5; Phase 3a spec D5).
 *
 * When the model calls an `ask` tool nothing runs: the daemon keeps a PendingApproval and the
 * turn shows the first-party approval card (approval-card.ts). The call runs only after an
 * explicit user approval:
 *   - the card's Allow button → POST /connectors/apps/call {connector_id:"engine", tool_name:"approve"}
 *   - or a short spoken/typed "yes" as the NEXT turn of the same thread (resolved by the daemon
 *     before the model runs), and only for the card the user was just shown:
 *       · an approval becomes spoken-eligible only once a successful turn emitted its card
 *         (markShown); a failed turn discards it entirely;
 *       · the very next turn of that thread consumes the eligibility (takeSpoken): a yes/no answers
 *         it, any other reply leaves it card-only (Allow/Deny still work until the TTL);
 *       · the reply must come within SPOKEN_WINDOW_MS of the card being emitted.
 * The model never approves: no model-callable tool reaches this store's take().
 *
 * In memory only (a restart drops every pending approval). TTL 10 min, single use, one pending
 * approval per thread (a newer one replaces the older, whose card then answers "expired"),
 * and at most MAX_PENDING_TOTAL overall (the oldest is dropped).
 */

export const APPROVAL_TTL_MS = 10 * 60_000;
export const MAX_PENDING_TOTAL = 32;
/** A spoken yes/no must come this soon after the card was emitted; later, only the card answers. */
export const SPOKEN_WINDOW_MS = 2 * 60_000;

export interface PendingApproval {
  id: string;
  /** The thread whose turn asked. Undefined when the turn had no thread (then only the card can approve). */
  threadId: string | undefined;
  connectorId: string;
  connectorName: string;
  /**
   * The connector record instance the call was asked against (ConnectorStore.instanceOf). An
   * approval never runs against a connector that was removed and added again under the same id.
   * Missing ⇒ the manager treats the approval as expired (nothing runs).
   */
  connectorInstance?: string | undefined;
  toolName: string;
  arguments: Record<string, unknown>;
  createdAt: number;
  /** When a successful turn emitted this approval's card; undefined ⇒ not spoken-eligible. */
  cardShownAt?: number;
}

export type NewApproval = Omit<PendingApproval, "id" | "createdAt" | "cardShownAt">;

export class PendingApprovals {
  private readonly items = new Map<string, PendingApproval>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly ttlMs: number = APPROVAL_TTL_MS,
  ) {}

  private fresh(a: PendingApproval): boolean {
    return this.now() - a.createdAt < this.ttlMs;
  }

  private sweep(): void {
    for (const [id, a] of this.items) if (!this.fresh(a)) this.items.delete(id);
  }

  /** Records a pending call. A pending approval of the same thread is replaced. */
  create(input: NewApproval): PendingApproval {
    this.sweep();
    if (input.threadId !== undefined) {
      for (const [id, a] of this.items) if (a.threadId === input.threadId) this.items.delete(id);
    }
    while (this.items.size >= MAX_PENDING_TOTAL) {
      const oldest = this.items.keys().next();
      if (oldest.done === true) break;
      this.items.delete(oldest.value);
    }
    const approval: PendingApproval = {
      ...input,
      arguments: structuredClone(input.arguments),
      id: crypto.randomUUID(),
      createdAt: this.now(),
    };
    this.items.set(approval.id, approval);
    return approval;
  }

  /** Removes and returns a fresh approval (single use). Unknown or expired → undefined. */
  take(id: string): PendingApproval | undefined {
    const a = this.items.get(id);
    if (!a) return undefined;
    this.items.delete(id);
    return this.fresh(a) ? a : undefined;
  }

  /** Drops an approval without running it (its turn failed, or its card was never emitted). */
  discard(id: string): void {
    this.items.delete(id);
  }

  /** The approval's card was emitted by a successful turn: a spoken answer may now answer it. */
  markShown(id: string): void {
    const a = this.items.get(id);
    if (a && this.fresh(a)) a.cardShownAt = this.now();
  }

  /**
   * Called once per new turn of a thread, before the model runs. Consumes the thread's spoken
   * eligibility in every case (one reply, one chance). When `answered` is true and exactly one
   * approval of the thread is spoken-eligible and still within SPOKEN_WINDOW_MS of its card,
   * that approval is removed and returned (single use); otherwise it stays pending, card-only.
   */
  takeSpoken(threadId: string, answered: boolean): PendingApproval | undefined {
    const pending = this.forThread(threadId);
    const eligible = pending.flatMap((a) => (a.cardShownAt !== undefined ? [{ id: a.id, shownAt: a.cardShownAt }] : []));
    for (const a of pending) delete a.cardShownAt;
    if (!answered || eligible.length !== 1) return undefined;
    const { id, shownAt } = eligible[0]!;
    if (this.now() - shownAt >= SPOKEN_WINDOW_MS) return undefined;
    return this.take(id);
  }

  /** Fresh approvals pending for a thread (oldest first). */
  forThread(threadId: string): PendingApproval[] {
    this.sweep();
    return [...this.items.values()].filter((a) => a.threadId === threadId);
  }

  get size(): number {
    this.sweep();
    return this.items.size;
  }
}

// ── Spoken / typed answers ────────────────────────────────────────────────

/** Longest answer (in words) that still counts as a bare yes/no. */
export const ANSWER_MAX_WORDS = 4;

/**
 * Closed lists (uk / ru / en / surzhyk). A phrase may span words; the whole answer must be made
 * of phrases from ONE list (plus fillers), so "так, але спочатку..." or "да нет" stay unclear.
 */
const AFFIRMATIVE = [
  "так", "да", "ага", "угу", "ок", "окей", "окi", "окі", "добре", "гаразд", "хорошо", "ладно", "давай", "давайте",
  "дозволяю", "дозволяємо", "підтверджую", "подтверждаю", "разрешаю", "звісно", "звичайно", "конечно", "авжеж",
  "роби", "зроби", "запускай", "делай", "сделай", "вперед", "вперёд", "погнали",
  "yes", "yeah", "yep", "yup", "ok", "okay", "sure", "allow", "approve", "approved", "confirm", "go", "go ahead",
  "do it", "run it",
];
const NEGATIVE = [
  "ні", "нi", "нє", "нет", "не", "не треба", "не надо", "не нужно", "скасуй", "скасувати", "відміна", "відмінити",
  "відмініть", "отмена", "отмени", "отменить", "стоп", "заборонити", "забороняю", "запрещаю",
  "no", "nope", "nah", "cancel", "stop", "deny", "don't", "dont", "do not",
];
/** Politeness that may accompany either answer but is not an answer on its own. */
const FILLERS = ["будь ласка", "пожалуйста", "please", "плиз", "thanks", "дякую", "спасибо"];

/** Lowercase, NFKC, punctuation and symbols stripped (apostrophes kept), whitespace collapsed. */
export function normalizeAnswer(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[’ʼ`]/g, "'")
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function splitPhrases(list: readonly string[]): string[][] {
  // Longest first, so "go ahead" wins over "go" and "не треба" over "не".
  return list.map((p) => p.split(" ")).sort((a, b) => b.length - a.length);
}

const PHRASES: Array<{ kind: "yes" | "no" | "filler"; words: string[] }> = [
  ...splitPhrases(AFFIRMATIVE).map((words) => ({ kind: "yes" as const, words })),
  ...splitPhrases(NEGATIVE).map((words) => ({ kind: "no" as const, words })),
  ...splitPhrases(FILLERS).map((words) => ({ kind: "filler" as const, words })),
].sort((a, b) => b.words.length - a.words.length);

/** "yes" / "no" when the whole (short) answer is an affirmative / negative; else "unclear". */
export function classifyAnswer(text: string): "yes" | "no" | "unclear" {
  const words = normalizeAnswer(text).split(" ").filter((w) => w.length > 0);
  if (words.length === 0 || words.length > ANSWER_MAX_WORDS) return "unclear";
  const kinds = new Set<string>();
  let i = 0;
  outer: while (i < words.length) {
    for (const p of PHRASES) {
      if (p.words.every((w, k) => words[i + k] === w)) {
        kinds.add(p.kind);
        i += p.words.length;
        continue outer;
      }
    }
    return "unclear";
  }
  kinds.delete("filler");
  if (kinds.size !== 1) return "unclear";
  return kinds.has("yes") ? "yes" : "no";
}

// ── What the card shows ───────────────────────────────────────────────────

export const ARGS_SUMMARY_MAX_CHARS = 600;
const ARG_VALUE_MAX_CHARS = 160;

function cut(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** A readable, bounded `key: value` summary of the call's arguments (plain text, never markup). */
export function summarizeArguments(args: Record<string, unknown>): string {
  const lines: string[] = [];
  for (const [k, v] of Object.entries(args)) {
    const value = typeof v === "string" ? v : (JSON.stringify(v) ?? String(v));
    lines.push(`${cut(k, 60)}: ${cut(value.replace(/\s+/g, " "), ARG_VALUE_MAX_CHARS)}`);
  }
  return lines.length === 0 ? "(no arguments)" : cut(lines.join("\n"), ARGS_SUMMARY_MAX_CHARS);
}
