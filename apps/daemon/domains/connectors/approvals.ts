export const APPROVAL_TTL_MS = 10 * 60_000;
export const MAX_PENDING_TOTAL = 32;
export const SPOKEN_WINDOW_MS = 2 * 60_000;
export const CARD_NOTICE_MS = 500;

export interface PendingApproval {
  id: string;
  threadId: string | undefined;
  connectorId: string;
  connectorName: string;
  connectorInstance?: string | undefined;
  toolName: string;
  arguments: Record<string, unknown>;
  createdAt: number;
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

  take(id: string): PendingApproval | undefined {
    const a = this.items.get(id);
    if (!a) return undefined;
    this.items.delete(id);
    return this.fresh(a) ? a : undefined;
  }

  discard(id: string): void {
    this.items.delete(id);
  }

  markShown(id: string): void {
    const a = this.items.get(id);
    if (a && this.fresh(a)) a.cardShownAt = this.now();
  }

  isAnswer(text: string): boolean {
    return classifyAnswer(text) !== "unclear";
  }

  waitsForWords(threadId: string, spokenFrom: number): boolean {
    const shown = this.forThread(threadId).flatMap((a) => a.cardShownAt ?? []);
    return shown.length === 1 && spokenFrom >= shown[0]! + CARD_NOTICE_MS && this.now() - shown[0]! < SPOKEN_WINDOW_MS;
  }

  takeSpoken(threadId: string, answered: boolean, spokenFrom?: number): PendingApproval | undefined {
    const pending = this.forThread(threadId);
    const eligible = pending.flatMap((a) => (a.cardShownAt !== undefined ? [{ id: a.id, shownAt: a.cardShownAt }] : []));
    const early = spokenFrom !== undefined && eligible.some((a) => spokenFrom < a.shownAt + CARD_NOTICE_MS);
    for (const a of pending) delete a.cardShownAt;
    if (early || !answered || eligible.length !== 1) return undefined;
    const { id, shownAt } = eligible[0]!;
    if (this.now() - shownAt >= SPOKEN_WINDOW_MS) return undefined;
    return this.take(id);
  }

  forThread(threadId: string): PendingApproval[] {
    this.sweep();
    return [...this.items.values()].filter((a) => a.threadId === threadId);
  }

  get size(): number {
    this.sweep();
    return this.items.size;
  }
}

export const ANSWER_MAX_WORDS = 4;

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
const FILLERS = ["будь ласка", "пожалуйста", "please", "плиз", "thanks", "дякую", "спасибо"];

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
  return list.map((p) => p.split(" ")).sort((a, b) => b.length - a.length);
}

const PHRASES: Array<{ kind: "yes" | "no" | "filler"; words: string[] }> = [
  ...splitPhrases(AFFIRMATIVE).map((words) => ({ kind: "yes" as const, words })),
  ...splitPhrases(NEGATIVE).map((words) => ({ kind: "no" as const, words })),
  ...splitPhrases(FILLERS).map((words) => ({ kind: "filler" as const, words })),
].sort((a, b) => b.words.length - a.words.length);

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

export { ARGS_SUMMARY_MAX_CHARS, summarizeArguments } from "@agentic/contracts";
