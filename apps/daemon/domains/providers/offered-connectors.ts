import { CONNECTOR_SHARE, type ConnectorTurn, fittingTools, hiddenToolNames } from "../connectors/index.js";
import { contextBudget, LOCAL_BUDGET_CHARS, type ModelRef, type ModelToolDef } from "../models/index.js";
import type { HistoryCut } from "./history-cut.js";
import type { SessionMessage } from "./provider.js";

const MAX_CONNECTOR_TOOLS = 100;
const EARLIER_MESSAGES = 2;

type Offer = { def: ModelToolDef };
type Why = "refused" | "too long";

export class ConnectorOffers {
  private refused: string | undefined;

  constructor(private readonly ref: ModelRef) {}

  open(turn: ConnectorTurn | undefined, said: string, conversation: readonly SessionMessage[]): OfferedConnectors {
    const all = (turn?.tools ?? []).map((def) => ({ def }));
    const earlier = conversation.filter((m) => m.role === "user").slice(-EARLIER_MESSAGES).map((m) => m.content);
    const used = new Set(conversation.flatMap((m) => m.actions ?? []).map((a) => a.tool));
    const allFit = JSON.stringify(turn?.tools ?? []).length <= LOCAL_BUDGET_CHARS;
    const room = allFit ? Infinity : contextBudget(this.ref) / CONNECTOR_SHARE;
    const fitting = this.choose(all, [said, ...earlier].join("\n"), used, room, (name) => turn?.describe(name)?.wholeWork === true);
    const hidden = all.filter(({ def }) => !fitting.includes(def)).map(({ def }) => def.name);
    const names = [...new Set(all.flatMap(({ def }) => turn?.describe(def.name)?.connectorName ?? []))];
    const print = JSON.stringify(all);
    return new OfferedConnectors(fitting, hidden, names.join(", "), this.refused === print, () => {
      this.refused = print;
    });
  }

  private choose(all: readonly Offer[], text: string, used: ReadonlySet<string>, room: number, needsAll: (name: string) => boolean): ModelToolDef[] {
    const chosen = fittingTools(all, text, used, room, MAX_CONNECTOR_TOOLS);
    const together = all.filter(({ def }) => needsAll(def.name));
    if (!chosen.some((t) => together.includes(t)) || together.every((t) => chosen.includes(t))) return chosen.map((t) => t.def);
    const left = Math.max(0, room - JSON.stringify(together).length);
    const others = fittingTools(all.filter((t) => !together.includes(t)), text, used, left, MAX_CONNECTOR_TOOLS - together.length);
    return all.filter((t) => together.includes(t) || others.includes(t)).map((t) => t.def);
  }
}

export class OfferedConnectors {
  private leftOut: Why | undefined;

  constructor(
    private readonly fitting: readonly ModelToolDef[],
    private readonly hidden: readonly string[],
    private readonly names: string,
    private readonly refusedBefore: boolean,
    private readonly rememberRefusal: () => void,
  ) {}

  get tools(): readonly ModelToolDef[] {
    return this.refusedBefore || this.leftOut !== undefined ? [] : this.fitting;
  }

  get chars(): number {
    return this.tools.length === 0 ? 0 : JSON.stringify(this.tools).length;
  }

  leaveOut(why: Why): boolean {
    if (this.tools.length === 0) return false;
    this.leftOut = why;
    return true;
  }

  accepted(): void {
    if (this.leftOut === "refused") this.rememberRefusal();
  }

  promptSection(): string {
    if (this.leftOut === "too long") {
      return `You have no tools of these connectors in this turn: ${this.names}. Together with this message they were too long for the model. If the request needs one, tell the user so, and that a shorter message can help.`;
    }
    if (this.refusedBefore || this.leftOut === "refused") {
      return `You have no tools of these connectors now: ${this.names}. The model's service did not accept them. If a request needs one, tell the user so, and that turning a connector or single tools off in Settings → Connectors can help.`;
    }
    return this.hidden.length === 0 ? "" : `${hiddenToolNames(this.hidden)} If you need one, tell the user its name: it can appear when the user writes that name.`;
  }

  notice(): string {
    if (this.leftOut === undefined) return "";
    const without = `\n\nI answered without these connectors: ${this.names}.`;
    return this.leftOut === "refused"
      ? `${without} The model didn't accept their tools. Turning one of them off in Settings → Connectors can help.`
      : `${without} Together with your message they were too long for the model. A shorter message can help.`;
  }
}

export function makeShorter(history: HistoryCut, offered: OfferedConnectors | undefined, turnChars: number, restChars: number): boolean {
  const withoutConnectors = (): boolean => offered?.leaveOut("too long") ?? false;
  if (offered !== undefined && offered.chars > history.chars && withoutConnectors()) return true;
  return history.shrink(turnChars, restChars) || withoutConnectors() || history.drop();
}
