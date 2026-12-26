import type { SpokenTurn } from "./spoken-turn.js";

export class Aside {
  private readonly phrases = new Map<string, { turn?: SpokenTurn; late: boolean }>();
  private held: SpokenTurn | undefined;
  private lastSkipped = 0;

  constructor(
    private readonly hearing: () => boolean,
    private readonly onSkipped: (turn: SpokenTurn) => void,
  ) {}

  get waiting(): boolean {
    return [...this.phrases.values()].some((p) => !p.late);
  }

  put(turnId: string): void {
    this.phrases.set(turnId, { late: false });
  }

  has(turnId: string): boolean {
    return this.phrases.has(turnId);
  }

  mayAsk(turn: SpokenTurn): boolean {
    const phrase = this.phrases.get(turn.turnId);
    if (!phrase) return false;
    phrase.turn = turn;
    if (phrase.late) this.skip(turn.turnId);
    return !phrase.late;
  }

  newerEnded(): void {
    for (const [id, phrase] of [...this.phrases]) {
      phrase.late = true;
      if (phrase.turn) this.skip(id);
    }
  }

  take(turnId: string): SpokenTurn | undefined {
    const turn = this.phrases.get(turnId)?.turn;
    this.phrases.delete(turnId);
    return turn;
  }

  skip(turnId: string): void {
    const turn = this.take(turnId);
    if (!turn || turn.startedAt < this.lastSkipped) return;
    this.lastSkipped = turn.startedAt;
    this.held = turn;
    this.show();
  }

  show(): void {
    const turn = this.held;
    if (!turn || this.hearing()) return;
    this.held = undefined;
    this.onSkipped(turn);
  }

  clear(): void {
    this.phrases.clear();
    this.held = undefined;
  }
}
