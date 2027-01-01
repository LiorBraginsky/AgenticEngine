import type { SendPlace } from "./approvals.js";
import type { CardFor } from "./final-card.js";
import type { AboutToSend } from "./texts.js";

export interface UserWords {
  now: string;
  before: string[];
  engine: string;
}

export interface AskedFor {
  work(said: UserWords, what: string): Promise<boolean>;
  sending(said: UserWords, what: AboutToSend): Promise<boolean>;
}

export type Judged = { card?: never; does: "safe" } | { card?: never; does: "sends"; place: SendPlace | undefined; seen: string } | CardFor | { card?: never; does: "stops"; told: unknown };

export class Wanted {
  private readonly answers = new Map<string, Promise<boolean>>();
  private stopped = false;

  constructor(private readonly askedFor: AskedFor | undefined, private readonly said: UserWords | undefined) {}

  work(connectorId: string, what: string): Promise<boolean> {
    const { askedFor, said, stopped } = this;
    if (stopped || !askedFor || !said) return Promise.resolve(false);
    const known = this.answers.get(connectorId);
    if (known) return known;
    const answer = askedFor.work(said, what).then((yes) => {
      console.log(`[connectors] ${connectorId} ${yes ? "was" : "was not"} asked for by the user`);
      return yes;
    }, () => false);
    this.answers.set(connectorId, answer);
    return answer;
  }

  stop(): void {
    this.stopped = true;
  }
}

const NOT_IN_THE_NAME = /^(?![\p{L}\p{N}])/u;

export function likelyPlace(lines: readonly string[], said: string, { app, opened, sent_already }: Pick<AboutToSend, "app" | "opened" | "sent_already">): string | undefined {
  const names = opened.map((what) => what.slice(what.indexOf(": ") + 2));
  const words = said.toLowerCase();
  return (
    lines.find((line) => names.some((name) => name.startsWith(line) && NOT_IN_THE_NAME.test(name.slice(line.length)))) ??
    (opened.length === 0 ? lines.find((line) => line === sent_already.at(-1)?.to) : undefined) ??
    lines.find((line) => line.length > 1 && words.includes(line.toLowerCase())) ??
    lines.find((line) => line !== app)
  );
}
