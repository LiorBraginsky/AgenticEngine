import { visibleName } from "@agentic/contracts";

export interface Written {
  app: string;
  field: string;
  text: string;
  in_place_of_all_before?: true;
  in_place_of?: string;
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
