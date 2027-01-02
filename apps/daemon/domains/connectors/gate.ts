import { basename } from "node:path";
import { type NextPress, SecondLookAsked, type PressLook, type SeenPlace } from "@agentic/contracts";
import { PendingApprovals, type PendingApproval } from "./approvals.js";
import type { AskedFor, Judged, UserWords } from "./asked.js";
import { answerOf, type AnsweredApproval } from "./answers.js";
import { entryOf, type CatalogEntry } from "./catalog.js";
import { type ApprovalGatePort, type ApprovedCall, type ApprovedCallOutcome, type ConnectorOffer } from "./connector-plane.js";
import { PRESS_FINAL, PRESS_SAME_PLACE } from "./helper-tools.js";
import { howItWent } from "./results.js";
import type { ConnectorManager } from "./manager.js";
import { Offers, type EngineSwitch } from "./offers.js";
import { SendCheck, type WhatItDoes } from "./send-check.js";
import type { ConnectorStore } from "./store.js";
import { Work } from "./work.js";

const ANSWER_KEPT_MS = 60_000;
const CHECKED_PRESS_NEEDS_MS = 9_000;
const WINDOW_CHANGED = "Nothing was sent. The window changed after it was looked at, or the user began to speak: call read_window, and send again only if it is still the right place and text.";
const RENAMED_PROGRAMS: ReadonlyMap<string, string> = new Map([
  ["mac-control", "Engine Control"],
  ["agentic-daemon", "Engine Core"],
]);

function fileOf(command: string): string {
  const file = basename(command);
  return RENAMED_PROGRAMS.get(file) ?? file;
}

function nextPress(next: ApprovedCall["next"]): NextPress | undefined {
  const element = next?.arguments["element"];
  return typeof element === "string" ? { element, by_enter: typeof next?.arguments["text"] === "string" } : undefined;
}

export interface ConnectorGateOpts {
  store: ConnectorStore;
  connectors: Pick<ConnectorManager, "callChecked" | "readyWithin">;
  catalog: readonly CatalogEntry[];
  now: () => number;
}

export class ConnectorGate implements ApprovalGatePort {
  readonly pending: PendingApprovals;
  readonly work: Work;
  switches: () => EngineSwitch[] = () => [];
  maySee: () => boolean = () => false;
  canBeTakenBack: ((look: PressLook) => Promise<boolean>) | undefined;
  whatItDoes: WhatItDoes | undefined;
  askedFor: AskedFor | undefined;
  private readonly sendCheck: SendCheck;
  private readonly offered: Offers;
  private readonly answered = new Map<string, { answer: AnsweredApproval; at: number }>();

  constructor(private readonly o: ConnectorGateOpts) {
    this.pending = new PendingApprovals(o.now);
    this.work = new Work(o.now);
    this.sendCheck = new SendCheck({ connectors: o.connectors, work: this.work, now: o.now });
    this.offered = new Offers({ store: o.store, connectors: o.connectors, catalog: o.catalog, work: this.work, switches: () => this.switches() });
    this.work.onStop = () => this.pending.dropSends();
    this.followMovedPrograms();
  }

  private followMovedPrograms(): void {
    for (const { name, transport } of this.o.catalog) {
      if (transport.type !== "stdio" || transport.display === undefined) continue;
      for (const { id, name: known, transport: old } of this.o.store.list()) {
        if (known === name && old.type === "stdio" && old.command !== transport.command && fileOf(old.command) === fileOf(transport.command)) this.o.store.moveProgram(id, transport.command);
      }
    }
  }

  async run(call: ApprovedCall, deadlineMs: number): Promise<ApprovedCallOutcome> {
    if (call.kind === "turn_on") return this.offered.turnOn(call, deadlineMs);
    const until = this.o.now() + deadlineMs;
    const moved = call.seen !== undefined && (await this.sendCheck.hasMoved(call, deadlineMs));
    const ran: ApprovedCallOutcome = moved ? { ok: true, result: { content: [{ type: "text", text: WINDOW_CHANGED }], isError: true, _meta: { engine: { code: "window_changed" } } } } : await this.foreseeing(call, () => this.act(call, until - this.o.now()));
    const isOwn = this.isWholeWork(call.connectorId);
    const wasInFront = ran.ok && isOwn && call.threadId !== undefined ? this.work.askedIn(call.threadId).after(ran.result) : undefined;
    const done = wasInFront === undefined ? ran : { ...ran, wasInFront };
    this.sendCheck.ran(call, done);
    if (call.kind !== undefined) console.log(`[connectors] ${call.connectorId}/${call.toolName} allowed on a card: ${done.ok ? howItWent(done.result, undefined, isOwn) : `failed ${done.error}`}`);
    return done;
  }

  async judge(call: ApprovedCall, deadlineMs: number, said?: UserWords): Promise<Judged> {
    const { whatItDoes, askedFor } = this;
    if (!whatItDoes || !this.isWholeWork(call.connectorId)) return { card: "final" };
    return this.sendCheck.judge(call, deadlineMs, { whatItDoes, askedFor, said });
  }

  foresaw(connectorId: string, seen: SeenPlace): void {
    this.sendCheck.foresaw(connectorId, seen);
  }

  private async foreseeing(call: ApprovedCall, act: () => Promise<ApprovedCallOutcome>): Promise<ApprovedCallOutcome> {
    const { whatItDoes, askedFor } = this;
    if (!call.next || !call.said || !whatItDoes || !this.isWholeWork(call.connectorId)) return act();
    this.sendCheck.expects(call, call.next, { whatItDoes, askedFor, said: call.said });
    try {
      return await act();
    } finally {
      this.sendCheck.expectsNothing();
    }
  }

  private act(call: ApprovedCall, deadlineMs: number): Promise<ApprovedCallOutcome> {
    if (call.kind === "work" && call.threadId !== undefined) this.work.allow(call.threadId, call.connectorId, call.connectorInstance);
    const until = this.o.now() + deadlineMs;
    const send = (toolName: string): Promise<ApprovedCallOutcome> =>
      this.o.connectors.callChecked(call.connectorId, toolName, call.arguments, { allowAsk: true, deadlineMs: until - this.o.now(), instance: call.connectorInstance ?? null, inPlan: call.inPlan, next: nextPress(call.next) });
    const { place } = call;
    if (place) call = { ...call, toolName: PRESS_SAME_PLACE, arguments: { ...call.arguments, place: place.id } };
    return this.work.during(call.threadId, call.connectorId, async () => {
      const since = this.work.mark();
      const first = await send(call.toolName);
      const asked = first.ok && this.isWholeWork(call.connectorId) ? SecondLookAsked.safeParse(first.result).data?._meta.engine : undefined;
      if (!asked) return first;
      const startedAt = this.o.now();
      const said = call.said;
      const judged = said && this.judge({ ...call, toolName: PRESS_FINAL }, until - this.o.now(), said).catch(() => undefined);
      const safe = (await this.canBeTakenBack?.(asked.look)) === true;
      console.log(`[connectors] ${call.connectorId}/${call.toolName} second look: ${safe ? "can be taken back" : said ? "is judged" : "asks the person"} ${this.o.now() - startedAt} ms`);
      const found = safe ? undefined : await judged;
      const isHarmless = found !== undefined && !found.card && found.does === "safe";
      const mayGoOn = !since.saidMore() && !((call.inPlan || isHarmless) && since.beganToSpeak()) && until - this.o.now() >= CHECKED_PRESS_NEEDS_MS;
      if (!mayGoOn || !(safe || isHarmless)) return first;
      return send(safe ? asked.then : PRESS_FINAL);
    });
  }

  private isWholeWork(connectorId: string): boolean {
    const record = this.o.store.get(connectorId);
    return record !== undefined && entryOf(record, this.o.catalog)?.whole_work !== undefined;
  }

  newRequest(threadId: string, afterNo = false): void {
    this.sendCheck.newRequest(threadId, afterNo);
  }

  turnedOff(connectorId: string): void {
    if (!this.isWholeWork(connectorId)) return;
    this.pending.dropFor(connectorId);
    this.work.end(connectorId);
  }

  offers(): ConnectorOffer[] {
    return this.offered.list();
  }

  allowedOnCard(approval: PendingApproval, outcome: ApprovedCallOutcome): void {
    if (approval.threadId !== undefined) this.answered.set(approval.threadId, { answer: answerOf(approval, outcome), at: this.o.now() });
  }

  takeAnswered(threadId: string | undefined): AnsweredApproval | undefined {
    const found = threadId === undefined ? undefined : this.answered.get(threadId);
    if (threadId !== undefined) this.answered.delete(threadId);
    return found && this.o.now() - found.at < ANSWER_KEPT_MS ? found.answer : undefined;
  }
}
