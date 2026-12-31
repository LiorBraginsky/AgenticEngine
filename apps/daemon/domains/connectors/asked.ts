import { visibleName } from "@agentic/contracts";
import type { NewApproval, SendPlace } from "./approvals.js";
import type { ConnectorTool } from "./manager.js";

export interface UserWords {
  now: string;
  before: string[];
  engine: string;
}

export interface Written {
  app: string;
  field: string;
  text: string;
  in_place_of_all_before?: true;
}

export interface Sent {
  to: string;
  wrote: Written[];
}

export interface AboutToSend extends Sent {
  app: string;
  window: string;
  page: string;
  press: string;
  does: "safe" | "sends";
  field_holds: string | null;
  opened: string[];
  sent_already: Sent[];
}

export interface AskedFor {
  work(said: UserWords, what: string): Promise<boolean>;
  sending(said: UserWords, what: AboutToSend): Promise<boolean>;
}

export type CardFor = { card: "final"; looked?: true } | { card: "send"; does: "safe" | "sends"; place: SendPlace | undefined };
export type Judged = { card?: never; does: "safe" } | { card?: never; does: "sends"; place: SendPlace | undefined; seen: string } | CardFor | { card?: never; does: "stops"; told: unknown };

export function finalCard(tool: ConnectorTool, judged: CardFor, input: Record<string, unknown>): Pick<NewApproval, "kind" | "card" | "place" | "sends"> {
  if (judged.card === "final") return { kind: "final", sends: !judged.looked, card: { ask: `${tool.title ?? tool.name}?`, note: "" } };
  const { place } = judged;
  const sends = judged.does === "sends";
  if (!place) return { kind: "send", sends, card: { ask: typeof input["text"] === "string" ? "Send this text?" : `Press “${visibleName(String(input["name"])).slice(0, 60)}”?`, note: "" } };
  return { kind: "send", sends, place, card: { ask: `Send to “${visibleName(place.line).slice(0, 60)}”?`, note: "" } };
}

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

const same = (a: Written, b: Written): boolean => a.app === b.app && a.field === b.field && a.text === b.text;
const OPENED_MAX = 10;
const DRAFT_KEPT_MS = 30 * 60_000;

export class Texts {
  private readonly drafts = new Map<string, { written: Written; at: number }[]>();
  private readonly sent = new Map<string, Sent[]>();
  private readonly opens = new Map<string, string[]>();

  constructor(private readonly now: () => number) {}

  wrote(key: string, written: Written): void {
    this.drafts.set(key, [...this.fresh(key).filter((d) => !same(d.written, written)), { written, at: this.now() }]);
  }

  opened(key: string, app: string, what: string): void {
    this.opens.set(key, [...(this.opens.get(key) ?? []), visibleName([app, what].filter((t) => t !== "").join(": ")).slice(0, 100)].slice(-OPENED_MAX));
  }

  lookedUp(key: string, app: string, field: string): void {
    this.drafts.set(key, this.fresh(key).filter(({ written }) => written.app !== app || written.field !== field));
  }

  wereSent(key: string, app: string, to: string): void {
    const { wrote, sent_already } = this.soFar(key, app);
    this.sent.set(key, [...sent_already, { to, wrote }]);
    this.opens.delete(key);
    this.drafts.set(key, this.fresh(key).filter(({ written }) => written.app !== app));
  }

  soFar(key: string, app: string, next?: Written): Pick<AboutToSend, "wrote" | "opened" | "sent_already"> {
    const wrote = this.fresh(key).flatMap(({ written }) => (written.app === app && !(next && same(written, next)) ? [written] : []));
    return { wrote: next ? [...wrote, next] : wrote, opened: this.opens.get(key) ?? [], sent_already: this.sent.get(key) ?? [] };
  }

  newRequest(threadId: string, afterNo: boolean): void {
    for (const kept of afterNo ? [this.opens] : [this.sent, this.opens]) for (const key of kept.keys()) if (key.startsWith(JSON.stringify([threadId]).slice(0, -1))) kept.delete(key);
  }

  private fresh(key: string): { written: Written; at: number }[] {
    return (this.drafts.get(key) ?? []).filter(({ at }) => this.now() - at < DRAFT_KEPT_MS);
  }
}
