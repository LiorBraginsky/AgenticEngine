import type { InPlan } from "@agentic/contracts";
import { ShowAppArgs } from "@agentic/protocol";
import type { ModelToolDef } from "../models/index.js";
import { CALL_TIMEOUT_MS, shortReason, withTimeout, type ConnectorCallOpts, type ConnectorTool } from "./manager.js";
import { ENGINE_CONNECTOR_ID, qualifyToolName } from "./naming.js";
import type { Policy } from "./types.js";
import type { AnsweredApproval } from "./answers.js";
import type { ApprovalKind, NewApproval, PendingApproval, PendingApprovals } from "./approvals.js";
import { type AskedFor, Wanted, type Judged, type UserWords } from "./asked.js";
import { finalCard, WHY_ASKED, type CardFor, type WhyAsked } from "./final-card.js";
import { approvalCardApp, STOP_WORK_TOOL } from "./approval-card.js";
import type { CardWords } from "./catalog.js";
import { appFromResource, boundAppToolResult, howItWent, isPlainObject, resultText, wrapResultText } from "./results.js";
import { wrapAfterMove } from "./asked-in.js";
import { AT_ONCE, AT_WORK, NOT_ASKED, OVERTAKEN, READY_WINDOW, STOPPED, SPEAKING, STOP_WORK, TURN_ON_TOOL, WAITS, turnOnTool, TurnOnInput } from "./work-tools.js";
import type { AskedIn } from "./asked-in.js";
import { howItLeft, NOT_LOOKED_AT, REST_WAITS, runPlan, type StepWent } from "./plan.js";
import type { Since } from "./interruptions.js";
import { READ_WINDOW } from "./helper-tools.js";
import { WORK_BUDGET_MS, WORK_CALLS_MAX, type Work } from "./work.js";

const READY_WITHIN_MS = 2_000;
export const CONNECTOR_CALLS_MAX_PER_TURN = 8;
export const CONNECTOR_TURN_BUDGET_MS = 20_000;

export interface ConnectorToolSet {
  connectorId: string;
  connectorName: string;
  connectorInstance?: string;
  tools: Array<ConnectorTool & { policy: Policy }>;
  wholeWork?: CardWords | undefined;
  did?: Readonly<Record<string, string>> | undefined;
}

export type ApprovedCallOutcome =
  | { ok: true; result: unknown; wasInFront?: string }
  | { ok: false; error: string; message: string };

export type ApprovedCall = Pick<PendingApproval, "threadId" | "connectorId" | "connectorInstance" | "toolName" | "arguments" | "kind" | "place" | "sends"> & { seen?: string; inPlan?: InPlan | undefined; next?: NextSend | undefined; said?: UserWords | undefined };

export interface NextSend {
  toolName: string;
  arguments: Record<string, unknown>;
}

export interface ConnectorOffer extends CardWords {
  id: string;
  name: string;
  when: string;
}

export interface ApprovalGatePort {
  pending: PendingApprovals;
  work: Work;
  run(call: ApprovedCall, deadlineMs: number): Promise<ApprovedCallOutcome>;
  judge?(call: ApprovedCall, deadlineMs: number, said?: UserWords): Promise<Judged>;
  newRequest?(threadId: string, afterNo?: boolean): void;
  readonly askedFor?: AskedFor | undefined;
  offers?(): ConnectorOffer[];
  maySee?(): boolean;
  takeAnswered(threadId: string | undefined): AnsweredApproval | undefined;
}

export interface ConnectorToolPort {
  hasEnabledConnectors(): boolean;
  listTools(): Promise<ConnectorToolSet[]>;
  callTool(connectorId: string, toolName: string, args: Record<string, unknown>, opts?: ConnectorCallOpts): Promise<unknown>;
  readResource(connectorId: string, uri: string, opts?: ConnectorCallOpts): Promise<unknown>;
  readonly approvals?: ApprovalGatePort;
}

interface Entry {
  connectorId: string;
  connectorName: string;
  connectorInstance: string | undefined;
  tool: ConnectorTool & { policy: Policy };
  wholeWork: CardWords | undefined;
  did: string | undefined;
}

export interface ReadyWindow {
  text: string;
  asked: Promise<boolean>;
}

interface Step {
  inPlan: InPlan;
  next: NextSend | undefined;
  went: Omit<StepWent, "answer">;
}

type Cleared = Exclude<Judged, CardFor | { does: "stops" }>;

export function askRefusal(toolName: string): string {
  return `the user has not allowed ${toolName} yet; ask them to allow it in Settings → Connectors`;
}

const HOW_TO_ALLOW: Record<ApprovalKind | "once", string> = {
  once: "Tell the user in one short sentence what you want to do and that they can press Allow or say yes.",
  work: "The card asks once for the whole piece of work. Tell the user in one short sentence that you need their permission to do it, and that they can press Allow or say yes.",
  send: "Tell the user in one short sentence what will be sent and to whom, and that they can press Allow or say yes.",
  final: "It cannot be taken back, so only the button on the card allows it. Tell the user in one short sentence what will happen and that they need to press Allow.",
  turn_on: "Only the button on the card turns it on. Tell the user in one short sentence that they need to press Turn on, and that you will then do what they asked.",
};

export function approvalPendingResult(toolName: string, kind?: ApprovalKind, why?: WhyAsked): string {
  return JSON.stringify({
    ok: false,
    status: "needs_approval",
    note: `${toolName} did NOT run: it needs the user's approval, and an approval card is shown to them now. ${HOW_TO_ALLOW[kind ?? "once"]}${why ? ` Why it asks: ${WHY_ASKED[why]} Say this too in a few words, and never give another reason.` : ""} Do not call this tool again for this request.`,
  });
}

export function refusal(message: string): string {
  return JSON.stringify({ ok: false, error: message });
}

function notRun(e: Entry, code: string, message: string): string {
  console.log(`[connectors] ${e.connectorId}/${e.tool.name} not run: ${code}`);
  return refusal(message);
}

const cutShort = (e: Entry, since: Since | undefined): string => (since?.ended() ? notRun(e, "stopped", STOPPED) : notRun(e, "overtaken", OVERTAKEN));

export interface ConnectorTurnOpts {
  budgetMs?: number;
  budget?: ConnectorTurnBudget;
  threadId?: string;
  now?: () => number;
  reservedToolNames?: Iterable<string>;
  goesOn?: boolean;
  asked?: boolean;
  said?: UserWords | undefined;
}

const MAY_BE_DONE = " It may have been done all the same: look before you do it again.";

export function budgetRefusal(connectorName: string): string {
  return `the ${connectorName} connector timed out (this turn's time for connectors is used up); tell the user it timed out and answer with what you have`;
}

export class ConnectorTurnBudget {
  private readonly start: number;
  constructor(
    private ms: number = CONNECTOR_TURN_BUDGET_MS,
    private readonly now: () => number = Date.now,
  ) {
    this.start = now();
  }
  extendTo(ms: number): void {
    this.ms = Math.max(this.ms, ms);
  }
  remaining(): number {
    return this.ms - (this.now() - this.start);
  }
}

export class ConnectorTurn {
  readonly tools: ModelToolDef[];
  private readonly entries: Map<string, Entry>;
  private calls = 0;
  private lastApp: { entry: Entry; input: Record<string, unknown>; result: unknown } | undefined;
  private approval: PendingApproval | undefined;
  private readonly offers: readonly ConnectorOffer[];
  private readonly stoppable: boolean;
  private since: Since | undefined;
  private mayRead: boolean;
  private working: boolean;
  private inLine: Promise<unknown> = Promise.resolve();
  private works: boolean;
  private begun: boolean;
  private started = false;
  private finished: string | undefined;
  private readonly askedIn: AskedIn | undefined;
  private readonly said: UserWords | undefined;
  private readonly wanted: Wanted;

  private constructor(
    private readonly port: ConnectorToolPort,
    sets: ConnectorToolSet[],
    private readonly budget: ConnectorTurnBudget,
    private readonly threadId: string | undefined,
    { reservedToolNames = [], goesOn = false, asked = true, said }: ConnectorTurnOpts,
  ) {
    this.said = said;
    this.wanted = new Wanted(port.approvals?.askedFor, said);
    this.mayRead = asked;
    this.entries = new Map();
    this.tools = [];
    const taken = new Set<string>(reservedToolNames);
    for (const set of sets) {
      for (const tool of set.tools) {
        if (tool.policy === "off" || !tool.modelVisible) continue;
        const q = qualifyToolName(set.connectorId, tool.name, taken);
        this.entries.set(q, { connectorId: set.connectorId, connectorName: set.connectorName, connectorInstance: set.connectorInstance, tool, wholeWork: set.wholeWork, did: set.did?.[tool.name] });
        const what = tool.description ?? tool.title ?? tool.name;
        this.tools.push({ name: q, description: `[${set.connectorName}] ${set.wholeWork ? AT_ONCE : ""}${what}`.slice(0, 2048), inputSchema: tool.inputSchema });
      }
    }
    const gate = port.approvals;
    this.offers = (gate?.offers?.() ?? []).filter(() => !taken.has(TURN_ON_TOOL));
    if (this.offers.length > 0) this.tools.push(turnOnTool(this.offers));
    this.since = gate?.work.mark();
    this.stoppable = gate?.work.active === true && !taken.has(STOP_WORK_TOOL);
    if (this.stoppable) this.tools.push(STOP_WORK);
    this.works = goesOn || sets.some((s) => gate?.work.covers(threadId, s.connectorId, s.connectorInstance));
    this.working = goesOn && sets.some((s) => gate?.work.covers(threadId, s.connectorId, s.connectorInstance));
    if (this.works) budget.extendTo(WORK_BUDGET_MS);
    this.begun = goesOn;
    this.askedIn = threadId === undefined ? undefined : gate?.work.askedIn(threadId, !goesOn);
  }

  static async open(port: ConnectorToolPort, opts: ConnectorTurnOpts = {}): Promise<ConnectorTurn> {
    const budget = opts.budget ?? new ConnectorTurnBudget(opts.budgetMs ?? CONNECTOR_TURN_BUDGET_MS, opts.now ?? Date.now);
    if (!port.hasEnabledConnectors()) return new ConnectorTurn(port, [], budget, opts.threadId, opts);
    try {
      return new ConnectorTurn(port, await port.listTools(), budget, opts.threadId, opts);
    } catch (err: unknown) {
      console.error("[connectors] listing tools failed:", err instanceof Error ? err.message : String(err));
      return new ConnectorTurn(port, [], budget, opts.threadId, opts);
    }
  }

  get remainingMs(): number {
    return this.budget.remaining();
  }

  handles(name: string): boolean {
    return this.entries.has(name) || (name === TURN_ON_TOOL && this.offers.length > 0) || (name === STOP_WORK_TOOL && this.stoppable);
  }

  onlyReads(name: string): boolean {
    const tool = this.entries.get(name)?.tool;
    return tool !== undefined && tool.readOnly && !tool.destructive && tool.policy === "auto";
  }

  get maxCalls(): number {
    return this.works ? WORK_CALLS_MAX : CONNECTOR_CALLS_MAX_PER_TURN;
  }

  get overtaken(): boolean {
    return this.works && this.since?.saidMore() === true;
  }

  describe(name: string): { connectorName: string; toolName: string; readOnly: boolean; wholeWork: boolean; runsSteps: boolean; did?: string } | undefined {
    const e = this.entries.get(name);
    return e === undefined ? undefined : { connectorName: e.connectorName, toolName: e.tool.name, readOnly: e.tool.readOnly, wholeWork: e.wholeWork !== undefined, runsSteps: e.tool.runsSteps === true, ...(e.did === undefined ? {} : { did: e.did }) };
  }

  didOf(connectorId: string, toolName: string): string | undefined {
    return [...this.entries.values()].find((e) => e.connectorId === connectorId && e.tool.name === toolName)?.did;
  }

  get atWork(): boolean {
    return this.working;
  }

  takeMaySayWhere(): boolean {
    return this.askedIn?.takeMaySayWhere() === true;
  }

  get lastWords(): string | undefined {
    return this.overtaken || this.approval ? undefined : this.finished;
  }

  get callsUsed(): number {
    return this.calls;
  }

  sawOutsideText(): void {
    this.mayRead = false;
  }

  async readyWindow(): Promise<ReadyWindow | undefined> {
    const gate = this.port.approvals;
    const work = gate?.work;
    const e = [...this.entries.values()].find(({ tool, wholeWork }) => wholeWork !== undefined && tool.name === READ_WINDOW && tool.readOnly && tool.policy === "auto");
    if (!e?.wholeWork || !gate?.maySee?.() || !this.said || !this.mayRead || !work?.covers(this.threadId, e.connectorId, e.connectorInstance)) return undefined;
    const asked = this.wanted.work(e.connectorId, e.wholeWork.ask);
    const started = performance.now();
    try {
      const result = await withTimeout(this.port.callTool(e.connectorId, e.tool.name, {}, { timeoutMs: READY_WITHIN_MS }), READY_WITHIN_MS, "window read ahead");
      const flat = resultText(result);
      console.log(`[connectors] ${e.connectorId}/${e.tool.name} with the request: ${howItWent(result, flat.isError)} ${Math.round(performance.now() - started)} ms`);
      return flat.isError || this.overtaken || !gate.maySee() ? undefined : { text: `${wrapResultText(e.connectorName, flat)}\n${READY_WINDOW}`, asked };
    } catch (err: unknown) {
      console.error(`[connectors] ${e.connectorId}/${e.tool.name} with the request failed:`, shortReason(err));
      return undefined;
    }
  }

  dispatch(name: string, input: unknown): Promise<string> {
    this.finished = undefined;
    const asked = this.port.approvals?.work.mark();
    if (this.entries.get(name)?.wholeWork === undefined) return this.act(name, input, asked);
    const done = this.inLine.then(() => this.act(name, input, asked));
    this.inLine = done.catch(() => undefined);
    return done;
  }

  private async act(name: string, input: unknown, asked: Since | undefined, step?: Step): Promise<string> {
    if (name === TURN_ON_TOOL) return this.offerToTurnOn(input);
    if (name === STOP_WORK_TOOL && this.stoppable) return this.stopWork();
    const e = this.entries.get(name);
    if (!e) return refusal("unknown tool");
    return e.tool.runsSteps ? this.doSteps(e, input, asked) : this.decide(e, input, asked, step);
  }

  private async decide(e: Entry, input: unknown, asked: Since | undefined, step?: Step): Promise<string> {
    if (this.overtaken) return cutShort(e, this.since);
    if (asked?.ended()) return notRun(e, "stopped", STOPPED);
    const gate = this.port.approvals;
    const whole = e.wholeWork !== undefined;
    let lookAsked = false;
    if (whole && !this.begun && this.threadId !== undefined) gate?.newRequest?.(this.threadId);
    this.begun ||= whole;
    if (e.wholeWork && !this.covers(e)) {
      const wanted = this.wanted.work(e.connectorId, e.wholeWork.ask);
      if (!e.tool.readOnly || !this.mayRead) {
        const wasAsked = await wanted;
        if (this.since?.saidMore()) return cutShort(e, this.since);
        if (asked?.ended()) return notRun(e, "stopped", STOPPED);
        if (wasAsked) this.budget.extendTo(WORK_BUDGET_MS);
        if (wasAsked && e.tool.readOnly) lookAsked = true;
        else if (wasAsked) this.startWork(e);
      }
    }
    const allowed = whole && !e.tool.destructive && this.covers(e);
    let cleared: Cleared | undefined;
    if (!allowed && (e.tool.policy === "ask" || (whole && e.tool.destructive))) {
      const since = gate?.work.mark();
      const judged = await this.judged(e, input, step?.inPlan);
      if (since?.saidMore()) return cutShort(e, since);
      if (step && since?.beganToSpeak()) return notRun(e, "speaking", REST_WAITS);
      if (judged.card) return this.askApproval(e, input, judged);
      if (judged.does === "stops") return this.notLookedAt(e, judged.told);
      if (since?.beganToSpeak()) return notRun(e, "speaking", SPEAKING);
      cleared = judged;
    }
    if (whole && !e.tool.readOnly && this.approval) return notRun(e, "waits", WAITS);
    if (whole && !e.tool.readOnly && this.threadId !== undefined) gate?.pending.dropFinal(this.threadId);
    if (whole && !allowed && !cleared && !lookAsked && !this.mayRead) return notRun(e, "not_asked", NOT_ASKED);
    if (e.tool.policy === "off") return notRun(e, "off", "this tool is turned off");
    if (!isPlainObject(input)) return notRun(e, "bad_arguments", "arguments must be a JSON object");
    if (this.calls >= this.maxCalls) {
      return notRun(e, "call_limit", `connector call limit reached for this turn (${this.maxCalls}); answer with what you have`);
    }
    const ms = Math.min(CALL_TIMEOUT_MS, this.budget.remaining());
    if (ms <= 0) return notRun(e, "no_time", budgetRefusal(e.connectorName));
    return this.call(e, input, ms, cleared, step);
  }

  private async call(e: Entry, input: Record<string, unknown>, ms: number, cleared: Cleared | undefined, step: Step | undefined): Promise<string> {
    const gate = this.port.approvals;
    const whole = e.wholeWork !== undefined;
    this.calls++;
    if (step) step.went.unknown = true;
    this.working ||= whole;
    const started = performance.now();
    const took = (how: string): void => console.log(`[connectors] ${e.connectorId}/${e.tool.name} ${how} ${Math.round(performance.now() - started)} ms`);
    let result: unknown;
    let wasInFront: string | undefined;
    try {
      if (whole && gate) {
        const call = { threadId: this.threadId, connectorId: e.connectorId, connectorInstance: e.connectorInstance, toolName: e.tool.name, arguments: input, inPlan: step?.inPlan, next: step?.next, said: this.covers(e) ? this.said : undefined, ...(cleared?.does === "sends" ? { sends: true, seen: cleared.seen, ...(cleared.place ? { place: cleared.place } : {}) } : {}) };
        const done = await withTimeout(gate.run(call, ms), ms, "connector call");
        if (!done.ok) {
          took(`failed ${done.error}`);
          return refusal(`the ${e.connectorName} connector failed: ${done.message}.${MAY_BE_DONE}`);
        }
        result = done.result;
        wasInFront = done.wasInFront;
      } else {
        result = await withTimeout(this.port.callTool(e.connectorId, e.tool.name, input, { timeoutMs: ms }), ms, "connector call");
      }
    } catch (err: unknown) {
      took("failed call_error");
      if (this.budget.remaining() <= 0) {
        console.error(`[connectors] ${e.connectorId}/${e.tool.name} call ran out of the turn's time budget`);
        return refusal(`${budgetRefusal(e.connectorName)}${whole ? `.${MAY_BE_DONE}` : ""}`);
      }
      const reason = shortReason(err);
      console.error(`[connectors] ${e.connectorId}/${e.tool.name} call failed:`, reason);
      return refusal(`the ${e.connectorName} connector failed: ${reason}${whole ? `.${MAY_BE_DONE}` : ""}`);
    }
    if (!whole) this.mayRead = false;
    const left = howItLeft(result);
    if (step) step.went = { ...left, wentOut: left.wentOut && cleared?.does === "sends", unknown: false };
    const flat = resultText(result);
    took(howItWent(result, flat.isError, whole));
    if (e.tool.appUri && !flat.isError) this.lastApp = { entry: e, input, result };
    return wasInFront === undefined ? wrapResultText(e.connectorName, flat, whole ? AT_WORK : undefined) : wrapAfterMove(e.connectorName, flat, wasInFront);
  }

  private async doSteps(e: Entry, input: unknown, asked: Since | undefined): Promise<string> {
    const own = [...this.entries].filter(([, { connectorId }]) => connectorId === e.connectorId);
    const known = new Map(own.flatMap(([name, { tool }]) => [[name, { name, tool }] as const, [tool.name, { name, tool }] as const]));
    const since = this.port.approvals?.work.mark();
    const act = async (name: string, args: Record<string, unknown>, inPlan: InPlan, last?: { name: string; args: Record<string, unknown> }) => {
      const tool = last && known.get(last.name)?.tool;
      const next = tool?.destructive ? { toolName: tool.name, arguments: last!.args } : undefined;
      const step: Step = { inPlan, next, went: { goesOn: false, wentOut: false, unknown: false } };
      const answer = await this.act(name, args, asked, step);
      return { answer, ...step.went };
    };
    const plan = await runPlan(input, { known, act, speechBegan: () => since?.beganToSpeak() === true });
    this.finished = "say" in plan ? plan.say : undefined;
    if ("refused" in plan) return notRun(e, "bad_plan", plan.refused);
    console.log(`[connectors] ${e.connectorId}/${e.tool.name} ${plan.done} of ${plan.of} steps`);
    return plan.answer;
  }

  private notLookedAt(e: Entry, told: unknown): string {
    const flat = told === undefined ? undefined : resultText(told);
    if (!flat?.isError) return notRun(e, "not_looked_at", NOT_LOOKED_AT);
    console.log(`[connectors] ${e.connectorId}/${e.tool.name} not run: ${howItWent(told, true, true)}`);
    return wrapResultText(e.connectorName, flat, AT_WORK);
  }

  private async judged(e: Entry, input: unknown, inPlan?: InPlan): Promise<Judged> {
    const gate = this.port.approvals;
    const ms = Math.min(CALL_TIMEOUT_MS, this.budget.remaining());
    if (inPlan && ms <= 0) return { does: "stops", told: undefined };
    if (e.wholeWork === undefined || !e.tool.destructive || !isPlainObject(input) || !gate?.judge || this.approval || (!this.mayRead && !this.covers(e)) || ms <= 0) return { card: "final" };
    try {
      return await withTimeout(gate.judge({ threadId: this.threadId, connectorId: e.connectorId, connectorInstance: e.connectorInstance, toolName: e.tool.name, arguments: input, inPlan }, ms, this.covers(e) ? this.said : undefined), ms, "look before a card");
    } catch (err: unknown) {
      console.error(`[connectors] ${e.connectorId}/${e.tool.name} was not looked at:`, shortReason(err));
      return inPlan ? { does: "stops", told: undefined } : { card: "final" };
    }
  }

  private askApproval(e: Entry, input: unknown, judged: CardFor): string {
    if (!isPlainObject(input)) return this.port.approvals ? refusal("arguments must be a JSON object") : refusal(askRefusal(e.tool.name));
    const { connectorId, connectorName, connectorInstance, tool, wholeWork } = e;
    const kind = wholeWork === undefined ? {} : tool.destructive ? finalCard(tool, judged, input) : { kind: "work" as const, card: wholeWork };
    return this.ask({ connectorId, connectorName, connectorInstance, toolName: tool.name, arguments: input, ...kind }, judged.card === "send" ? judged.why : undefined);
  }

  private covers(e: Entry): boolean {
    const work = this.port.approvals?.work;
    return work?.covers(this.threadId, e.connectorId, e.connectorInstance) === true && (this.started || work.allowedOnACard(this.threadId, e.connectorId, e.connectorInstance));
  }

  private startWork(e: Entry): void {
    const work = this.port.approvals?.work;
    if (this.threadId !== undefined && !work?.covers(this.threadId, e.connectorId, e.connectorInstance)) work?.allow(this.threadId, e.connectorId, e.connectorInstance, true);
    this.started = true;
    this.works = true;
  }

  private stopWork(): string {
    const work = this.port.approvals?.work;
    work?.end();
    this.since = work?.mark();
    this.wanted.stop();
    return JSON.stringify({ ok: true, note: "The permission has ended. Say so in a few words." });
  }

  private offerToTurnOn(input: unknown): string {
    const asked = TurnOnInput.safeParse(input);
    const offer = asked.success ? this.offers.find((o) => o.id === asked.data.connector) : undefined;
    if (!offer) return refusal("there is nothing with this id to turn on");
    const { id, name, ask, note } = offer;
    return this.ask({ connectorId: ENGINE_CONNECTOR_ID, connectorName: name, toolName: id, arguments: {}, kind: "turn_on", card: { ask, note } });
  }

  private ask(asked: Omit<NewApproval, "threadId">, why?: WhyAsked): string {
    const gate = this.port.approvals;
    if (!gate) return refusal(askRefusal(asked.toolName));
    if (this.approval) {
      return refusal("only one action can wait for approval per turn; ask the user about the first one, then try this again");
    }
    this.approval = gate.pending.create({ threadId: this.threadId, ...asked });
    return approvalPendingResult(asked.toolName, asked.kind, why);
  }

  get pendingApproval(): PendingApproval | undefined {
    return this.approval;
  }

  settleApproval(emitted: ShowAppArgs | undefined): void {
    const a = this.approval;
    if (!a || !this.port.approvals) return;
    const shown = emitted?.app.connector_id === ENGINE_CONNECTOR_ID && emitted.app.tool_input["approval_id"] === a.id;
    if (shown) this.port.approvals.pending.markShown(a.id);
    else this.port.approvals.pending.discard(a.id);
  }

  abandon(): void {
    if (this.approval) this.port.approvals?.pending.discard(this.approval.id);
  }

  async showApp(): Promise<ShowAppArgs | undefined> {
    if (this.approval) return approvalCardApp(this.approval);
    const a = this.lastApp;
    if (!a || !a.entry.tool.appUri) return undefined;
    const ms = Math.min(CALL_TIMEOUT_MS, this.budget.remaining());
    if (ms <= 0) {
      console.error("[connectors] show_app skipped: the turn's connector time budget is spent");
      return undefined;
    }
    try {
      const read = await withTimeout(this.port.readResource(a.entry.connectorId, a.entry.tool.appUri, { timeoutMs: ms }), ms, "reading the app");
      const app = appFromResource(a.entry.tool.appUri, read);
      if (!app) return undefined;
      const args = {
        app: {
          connector_id: a.entry.connectorId,
          tool_name: a.entry.tool.name,
          title: (a.entry.tool.title ?? a.entry.tool.name).slice(0, 200),
          html: app.html,
          csp: { connect_domains: app.connect, resource_domains: app.resource },
          tool_input: a.input,
          tool_result: boundAppToolResult(a.result),
        },
      };
      const check = ShowAppArgs.safeParse(args);
      if (!check.success) {
        console.error("[connectors] show_app args rejected:", check.error.issues[0]?.message ?? "invalid");
        return undefined;
      }
      return check.data;
    } catch (err: unknown) {
      console.error("[connectors] reading the app resource failed:", err instanceof Error ? err.message : String(err));
      return undefined;
    }
  }
}
