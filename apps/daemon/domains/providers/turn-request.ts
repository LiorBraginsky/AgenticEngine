import type { ModelMessage, ModelRequest, ModelResult, ModelToolDef } from "../models/index.js";
import { inTurns } from "./in-turns.js";
import type { HistoryBudget, HistoryCut } from "./history-cut.js";
import { makeShorter, type OfferedConnectors } from "./offered-connectors.js";
import type { SessionMessage } from "./provider.js";
import { stepsToAct } from "./empty-claim.js";
import { isWordless, stepsToAskAgain, stepsToCheckAction, type ModelAnswer } from "./wordless.js";

interface TurnParts {
  systemText: string;
  fixedSystemChars: number;
  lastingSystemChars: number;
  conversation: readonly SessionMessage[];
  asked: SessionMessage;
  offered: OfferedConnectors;
  memoryTools: readonly ModelToolDef[];
  engineTools: readonly ModelToolDef[];
}

export class TurnRequest {
  rounds = 0;
  readonly steps: ModelMessage[] = [];
  private readonly history: HistoryCut;
  askedAgain = false;
  private claim: string | undefined;
  private firstReply: ModelAnswer | undefined;

  constructor(private readonly parts: TurnParts, budget: HistoryBudget) {
    this.history = budget.open(parts.conversation, this.restChars());
  }

  toModel(mayAskForTools: boolean): ModelRequest {
    const { tools } = this;
    const { fixedSystemChars, lastingSystemChars } = this.parts;
    return {
      system: this.system,
      cacheSystem: true,
      fixedSystemChars,
      lastingSystemChars,
      cacheMessages: true,
      messages: [...inTurns([...this.history.messages, this.parts.asked]), ...this.steps],
      ...(tools.length > 0 ? { tools } : {}),
      ...(tools.length > 0 && !mayAskForTools ? { toolChoice: "none" as const } : {}),
      maxTokens: tools.length > 0 ? 1024 : 512,
    };
  }

  private get system(): string {
    return [this.parts.systemText, this.parts.offered.promptSection()].filter((x) => x.length > 0).join("\n\n");
  }

  get tools(): ModelToolDef[] {
    return [...this.parts.memoryTools, ...this.parts.offered.tools, ...this.parts.engineTools];
  }

  sendLess(why: "too_long" | "bad_request"): boolean {
    const offered = this.rounds === 0 ? this.parts.offered : undefined;
    if (why === "bad_request") return offered?.leaveOut("refused") ?? false;
    return makeShorter(this.history, offered, this.turnChars(), this.restChars());
  }

  accepted(): void {
    this.history.accepted(this.restChars());
    this.parts.offered.accepted();
  }

  askAgain(res: ModelAnswer, approvedRan: boolean, notDone: string | undefined): boolean {
    this.firstReply = undefined;
    const unchecked = notDone !== undefined && res.stopReason === "end" && res.toolCalls.length === 0;
    if (this.askedAgain || !(unchecked || isWordless(res))) return false;
    this.askedAgain = true;
    this.firstReply = res;
    this.steps.push(...(unchecked && !isWordless(res) ? stepsToCheckAction(res, notDone) : stepsToAskAgain(res, approvedRan || this.steps.some((m) => m.role === "tool"))));
    return true;
  }

  get mayAskToAct(): boolean {
    return this.claim === undefined;
  }

  get unrunClaim(): string | undefined {
    return this.called.length === 0 ? this.claim : undefined;
  }

  askToAct(res: ModelAnswer): void {
    this.claim = res.text;
    this.steps.push(...stepsToAct(res));
  }

  firstReplyInsteadOf(second: ModelResult, heardPart: boolean): ModelAnswer | undefined {
    const first = this.firstReply;
    if (first === undefined || (second.ok && (isWordless(first) || !isWordless(second)))) return undefined;
    return heardPart && isWordless(first) ? { ...first, text: "" } : first;
  }

  get called(): string[] {
    return this.steps.flatMap((m) => (m.role === "assistant" ? (m.toolCalls ?? []).map((c) => c.name) : []));
  }

  private turnChars(): number {
    return this.parts.asked.content.length + JSON.stringify(this.steps).length;
  }

  private restChars(): number {
    return this.system.length + JSON.stringify(this.tools).length + this.turnChars();
  }
}
