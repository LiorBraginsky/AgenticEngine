import { basename } from "node:path";
import { z } from "zod";
import { LookedAtFinal, SecondLookAsked, type PressLook } from "@agentic/contracts";
import { PendingApprovals, type PendingApproval, type SendPlace } from "./approvals.js";
import { likelyPlace, Texts, type AskedFor, type Judged, type UserWords, type Written } from "./asked.js";
import { answerOf, type AnsweredApproval } from "./answers.js";
import { buildCatalogConnector, entryOf, type CatalogEntry } from "./catalog.js";
import { type ApprovalGatePort, type ApprovedCall, type ApprovedCallOutcome, type ConnectorOffer } from "./connector-plane.js";
import { howItWent, resultText } from "./results.js";
import type { ConnectorManager } from "./manager.js";
import type { ConnectorStore } from "./store.js";
import { Work } from "./work.js";

const ANSWER_KEPT_MS = 60_000;
const LOOK_FINAL = "look_final";
const PRESS_SAME_PLACE = "press_same_place";
const CHECKED_PRESS_NEEDS_MS = 9_000;

const LOOKS_UP = "press_enter";
const OPENS = new Set(["press", "press_final", "open_app", "switch_to"]);
const WINDOW_CHANGED = "Nothing was sent. The window changed after it was looked at, or the user began to speak: call read_window, and send again only if it is still the right place and text.";
const Where = z.object({ app: z.string().catch(""), name: z.string().catch(""), window: z.string().catch(""), text: z.string().catch(""), replace: z.boolean().catch(false) });
const whereIn = (call: ApprovedCall): z.infer<typeof Where> => Where.parse(call.arguments);
const writtenIn = (call: ApprovedCall): Written | undefined => {
  const { app, name, text, replace } = whereIn(call);
  return text === "" ? undefined : { app, field: name, text, ...(replace ? { in_place_of_all_before: true as const } : {}) };
};
type SeenPlace = LookedAtFinal["_meta"]["engine"];
const printOf = ({ look, lines, holds }: SeenPlace, place: SendPlace | undefined): string => JSON.stringify(place ? [place.id, lines.some(({ id }) => id === place.id), holds] : [look, lines, holds]);
const keyOf = (call: ApprovedCall): string => JSON.stringify([call.threadId ?? null, call.connectorId]);

export interface ConnectorGateOpts {
  store: ConnectorStore;
  connectors: Pick<ConnectorManager, "callChecked" | "readyWithin">;
  catalog: readonly CatalogEntry[];
  now: () => number;
}

export interface EngineSwitch extends ConnectorOffer {
  isOn: boolean;
  turnOn: () => boolean;
}

export class ConnectorGate implements ApprovalGatePort {
  readonly pending: PendingApprovals;
  readonly work: Work;
  switches: () => EngineSwitch[] = () => [];
  canBeTakenBack: ((look: PressLook) => Promise<boolean>) | undefined;
  whatItDoes: ((look: PressLook, lines: readonly string[]) => Promise<{ does: "safe" | "final" } | { does: "sends"; line?: string }>) | undefined;
  askedFor: AskedFor | undefined;
  private readonly texts: Texts;
  private readonly unsettled = new Set<string>();
  private readonly answered = new Map<string, { answer: AnsweredApproval; at: number }>();

  constructor(private readonly o: ConnectorGateOpts) {
    this.pending = new PendingApprovals(o.now);
    this.work = new Work(o.now);
    this.texts = new Texts(o.now);
    this.work.onStop = () => this.pending.dropSends();
    this.followMovedPrograms();
  }

  private followMovedPrograms(): void {
    for (const { name, transport } of this.o.catalog) {
      if (transport.type !== "stdio" || transport.display === undefined) continue;
      for (const { id, name: known, transport: old } of this.o.store.list()) {
        if (known === name && old.type === "stdio" && old.command !== transport.command && basename(old.command) === basename(transport.command)) this.o.store.moveProgram(id, transport.command);
      }
    }
  }

  async run(call: ApprovedCall, deadlineMs: number): Promise<ApprovedCallOutcome> {
    if (call.kind === "turn_on") return this.turnOn(call, deadlineMs);
    const until = this.o.now() + deadlineMs;
    const moved = call.seen !== undefined && !(await this.isAsSeen(call, deadlineMs));
    if (moved && !call.place) this.unsettled.add(keyOf(call));
    const done: ApprovedCallOutcome = moved ? { ok: true, result: { content: [{ type: "text", text: WINDOW_CHANGED }], isError: true, _meta: { engine: { code: "window_changed" } } } } : await this.act(call, until - this.o.now());
    const refused = done.ok ? resultText(done.result).isError : done.error !== "call_failed";
    const written = refused ? undefined : writtenIn(call);
    if (written) this.texts.wrote(keyOf(call), written);
    if (call.kind !== undefined) console.log(`[connectors] ${call.connectorId}/${call.toolName} allowed on a card: ${done.ok ? howItWent(done.result) : `failed ${done.error}`}`);
    const { app, name, window } = whereIn(call);
    if (call.toolName === LOOKS_UP && !refused) this.texts.lookedUp(keyOf(call), app, name);
    if (OPENS.has(call.toolName) && !call.sends && !refused) this.texts.opened(keyOf(call), app, name || window);
    if (call.sends && !refused) this.texts.wereSent(keyOf(call), app, call.place?.line ?? "");
    return done;
  }

  async judge(call: ApprovedCall, deadlineMs: number, said?: UserWords): Promise<Judged> {
    const { whatItDoes, work, askedFor } = this;
    if (!whatItDoes || !this.isWholeWork(call.connectorId)) return { card: "final" };
    return work.during(call.threadId, call.connectorId, async () => {
      const startedAt = this.o.now();
      const at = await this.look(call, deadlineMs);
      if ("refused" in at) return call.inPlan ? { does: "stops", told: at.refused } : { card: "final" };
      const lines = at.lines.map(({ text }) => text);
      const known = () => this.texts.soFar(keyOf(call), whereIn(call).app, writtenIn(call));
      const before = known();
      const { app, window, page, name } = at.look;
      const wanted = async (does: "safe" | "sends", to: string, { wrote, opened, sent_already }: typeof before): Promise<boolean> =>
        said !== undefined && (await askedFor?.sending(said, { app, window, page, press: name, does, to, field_holds: at.holds, wrote, opened, sent_already })) === true;
      const likely = said && likelyPlace(lines, said.now, { app, ...before });
      const early = likely === undefined ? undefined : wanted("sends", likely, before).catch(() => false);
      const told = await whatItDoes(at.look, lines);
      const named = told.does === "sends" ? at.lines.find(({ text }) => text === told.line) : undefined;
      const place: SendPlace | undefined = named && { id: named.id, line: named.text };
      const now = known();
      const { wrote, sent_already } = now;
      const texts = JSON.stringify(wrote.map(({ text }) => text));
      const again = place !== undefined && wrote.length > 0 && sent_already.some((sent) => sent.to === place.line && JSON.stringify(sent.wrote.map(({ text }) => text)) === texts);
      const foreseen = early !== undefined && told.does === "sends" && place?.line === likely && JSON.stringify(now) === JSON.stringify(before);
      const asked = async (does: "safe" | "sends"): Promise<boolean> => !again && (await (foreseen ? early : wanted(does, place?.line ?? "", now)));
      const cleared = told.does !== "final" && (place !== undefined || !this.unsettled.has(keyOf(call))) && said !== undefined && ((told.does === "safe" && wrote.length === 0) || (await asked(told.does)));
      console.log(`[connectors] ${call.connectorId}/${call.toolName} looked at: ${told.does}${place ? " in a chat" : ""}${foreseen ? ", as foreseen" : ""}, ${cleared ? "no card" : "asks the person"} ${this.o.now() - startedAt} ms`);
      if (told.does === "final") return { card: "final", looked: true };
      if (!cleared) return { card: "send", does: told.does, place };
      return told.does === "safe" ? { does: "safe" } : { does: "sends", place, seen: printOf(at, place) };
    });
  }

  private async isAsSeen(call: ApprovedCall, deadlineMs: number): Promise<boolean> {
    const { turn, heard } = this.work;
    const at = await this.look(call, deadlineMs);
    return !("refused" in at) && printOf(at, call.place) === call.seen && this.work.turn === turn && this.work.heard === heard;
  }

  private async look(call: ApprovedCall, deadlineMs: number): Promise<SeenPlace | { refused: unknown }> {
    const seen = await this.o.connectors.callChecked(call.connectorId, LOOK_FINAL, call.arguments, { allowAsk: true, deadlineMs, instance: call.connectorInstance ?? null, ...(call.inPlan ? { inPlan: true } : {}) });
    if (!seen.ok) return { refused: undefined };
    return LookedAtFinal.safeParse(seen.result).data?._meta.engine ?? { refused: seen.result };
  }

  private act(call: ApprovedCall, deadlineMs: number): Promise<ApprovedCallOutcome> {
    if (call.kind === "work" && call.threadId !== undefined) this.work.allow(call.threadId, call.connectorId, call.connectorInstance);
    const until = this.o.now() + deadlineMs;
    const send = (toolName: string): Promise<ApprovedCallOutcome> =>
      this.o.connectors.callChecked(call.connectorId, toolName, call.arguments, { allowAsk: true, deadlineMs: until - this.o.now(), instance: call.connectorInstance ?? null, inPlan: call.inPlan });
    const { place } = call;
    if (place) call = { ...call, toolName: PRESS_SAME_PLACE, arguments: { ...call.arguments, place: place.id } };
    return this.work.during(call.threadId, call.connectorId, async () => {
      const { turn, heard } = this.work;
      const first = await send(call.toolName);
      const asked = first.ok && this.isWholeWork(call.connectorId) ? SecondLookAsked.safeParse(first.result).data?._meta.engine : undefined;
      if (!asked) return first;
      const startedAt = this.o.now();
      const safe = (await this.canBeTakenBack?.(asked.look)) === true;
      console.log(`[connectors] ${call.connectorId}/${call.toolName} second look: ${safe ? "can be taken back" : "asks the person"} ${this.o.now() - startedAt} ms`);
      return safe && this.work.turn === turn && (!call.inPlan || this.work.heard === heard) && until - this.o.now() >= CHECKED_PRESS_NEEDS_MS ? send(asked.then) : first;
    });
  }

  private isWholeWork(connectorId: string): boolean {
    const record = this.o.store.get(connectorId);
    return record !== undefined && entryOf(record, this.o.catalog)?.whole_work !== undefined;
  }

  newRequest(threadId: string, afterNo = false): void {
    this.texts.newRequest(threadId, afterNo);
    if (!afterNo) this.unsettled.clear();
  }

  offers(): ConnectorOffer[] {
    const on = new Set(this.o.store.list().filter((r) => r.enabled).map((r) => r.name));
    const own = this.switches().filter((s) => !s.isOn).map(({ id, name, ask, note, when }) => ({ id, name, ask, note, when }));
    const known = this.o.catalog.flatMap(({ id, name, offer }) => (offer === undefined || on.has(name) ? [] : [{ id, name, ...offer }]));
    return [...own, ...known];
  }

  allowedOnCard(approval: PendingApproval, outcome: ApprovedCallOutcome): void {
    if (approval.threadId !== undefined) this.answered.set(approval.threadId, { answer: answerOf(approval, outcome), at: this.o.now() });
  }

  takeAnswered(threadId: string | undefined): AnsweredApproval | undefined {
    const found = threadId === undefined ? undefined : this.answered.get(threadId);
    if (threadId !== undefined) this.answered.delete(threadId);
    return found && this.o.now() - found.at < ANSWER_KEPT_MS ? found.answer : undefined;
  }

  private async turnOn(call: ApprovedCall, deadlineMs: number): Promise<ApprovedCallOutcome> {
    const own = this.switches().find((s) => s.id === call.toolName);
    if (own) return own.isOn || own.turnOn() ? { ok: true, result: { content: [{ type: "text", text: `${own.name} is on. Its tool can be used now.` }] } } : { ok: false, error: "call_failed", message: `${own.name} could not be turned on` };
    const { store, connectors } = this.o;
    const entry = this.o.catalog.find((e) => e.id === call.toolName && e.offer !== undefined);
    if (!entry) return { ok: false, error: "not_found", message: "this connector is not in the catalog" };
    const { ended } = this.work;
    const known = store.list().find((r) => r.name === entry.name);
    const id = known?.id ?? (await this.add(entry));
    if (id === undefined) return { ok: false, error: "call_failed", message: `${entry.name} could not be turned on` };
    store.update(id, { enabled: true });
    if (!(await connectors.readyWithin(id, deadlineMs))) {
      store.update(id, { enabled: known?.enabled ?? false });
      return { ok: false, error: "call_failed", message: `${entry.name} did not start, so it stays off` };
    }
    if (this.work.ended === ended && call.threadId !== undefined && entry.whole_work) this.work.allow(call.threadId, id, store.instanceOf(id));
    return { ok: true, result: { content: [{ type: "text", text: `${entry.name} is on. Its tools can be used now.` }] } };
  }

  private async add(entry: CatalogEntry): Promise<string | undefined> {
    const built = buildCatalogConnector(entry, {});
    const added = built.ok ? await this.o.store.add(built.body, "manual", true) : undefined;
    return added?.ok ? added.record.id : undefined;
  }
}
