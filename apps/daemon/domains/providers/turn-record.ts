import { CHANGED_SUMMARY, ENGINE_PLACE, MEMORY_PLACE, type MemoryActionResult, type SessionMessage, type TurnAction, type TurnActionLabel } from "../memory/index.js";
import { ENGINE_DID, stepsTold } from "../connectors/index.js";
import type { PendingApproval } from "../connectors/index.js";
import { toolOutcome } from "./action-record.js";
import { RememberRecord } from "./remember-record.js";

export interface ConnectorToolInfo {
  describe(name: string): { connectorName: string; toolName: string; readOnly: boolean; runsSteps?: boolean; did?: string } | undefined;
  didOf?(connectorId: string, toolName: string): string | undefined;
}

const TOOL_SUMMARY = "Used a tool";
export const READ_ONLY_SUMMARY = "Used a read-only tool";

export function connectorSummary(readOnly: boolean): string {
  return readOnly ? READ_ONLY_SUMMARY : TOOL_SUMMARY;
}

const MEMORY_LABELS: Record<string, TurnActionLabel> = {
  memory_remember: { kind: "remembered", place: MEMORY_PLACE, summary: "Remembered a fact" },
  memory_forget: { kind: "forgot", place: MEMORY_PLACE, summary: "Forgot a fact" },
  memory_search: { kind: "tool", place: MEMORY_PLACE, summary: "Searched memory" },
};

export class TurnRecord {
  private readonly actions: TurnAction[] = [];
  private readonly unquoted: TurnAction[] = [];
  private readonly needQuote = new Set<string>();
  private readonly remembers: RememberRecord;
  private readonly memory = new Map<string, TurnActionLabel | null>();

  constructor(ordinalMap: ReadonlyMap<number, string>, private readonly connectors?: ConnectorToolInfo) {
    this.remembers = new RememberRecord(ordinalMap);
  }

  noteMemory(callId: string, tool: string, input: unknown, result: MemoryActionResult): void {
    const made = this.remembers.note(tool, input, result);
    if (!result.ok && result.code === "switched_off") return void this.memory.set(callId, null);
    const known = !result.ok && result.code === "duplicate";
    if (known || (result.ok && result.action !== "forget" && result.action !== "search")) delete this.unquoted.shift()?.label;
    if (known) return void this.memory.set(callId, null);
    if (!result.ok && result.code === "needs_quote") this.needQuote.add(callId);
    const base = MEMORY_LABELS[tool] ?? { kind: "tool", place: ENGINE_PLACE, summary: TOOL_SUMMARY };
    const changed = made === undefined ? this.remembers.target(tool, input, result) : undefined;
    if (changed !== undefined) return void this.memory.set(callId, { ...base, summary: CHANGED_SUMMARY, factId: changed });
    this.memory.set(callId, made === undefined ? base : { ...base, factId: made });
  }

  noteApproved({ kind, connectorId, connectorName, toolName }: Pick<PendingApproval, "kind" | "connectorId" | "connectorName" | "toolName">, ran: boolean): void {
    const label: TurnActionLabel =
      kind === "turn_on"
        ? { kind: "tool", place: ENGINE_PLACE, summary: `Turned on ${connectorName}` }
        : { kind: "connector", place: connectorName, summary: this.connectors?.didOf?.(connectorId, toolName) ?? TOOL_SUMMARY };
    this.actions.push({ tool: toolName, outcome: ran ? "done" : "failed", label });
  }

  noteResults(results: readonly { callId: string; name: string; content: string; summary?: string }[]): void {
    for (const r of results) {
      const steps = this.connectors?.describe(r.name)?.runsSteps ? stepsTold(r.content) : [];
      for (const { tool, outcome } of steps) {
        const label = this.label(r.callId, tool);
        this.actions.push({ tool, outcome: outcome === "done" || outcome === "needs_approval" ? outcome : "failed", ...(label ? { label } : {}) });
      }
      if (steps.length > 0) continue;
      const label = this.label(r.callId, r.name, r.summary);
      const action: TurnAction = { tool: r.name, outcome: toolOutcome(r.content), ...(label ? { label } : {}) };
      this.actions.push(action);
      if (this.needQuote.has(r.callId)) this.unquoted.push(action);
    }
  }

  private label(callId: string, name: string, summary = ENGINE_DID.get(name) ?? TOOL_SUMMARY): TurnActionLabel | undefined {
    const mem = this.memory.get(callId);
    if (mem !== undefined) return mem ?? undefined;
    const c = this.connectors?.describe(name);
    if (c) return { kind: "connector", place: c.connectorName, summary: c.did ?? connectorSummary(c.readOnly) };
    return { kind: "tool", place: ENGINE_PLACE, summary };
  }

  fields(): Pick<SessionMessage, "actions" | "remembered" | "replaced"> {
    return {
      ...(this.actions.length > 0 ? { actions: this.actions } : {}),
      ...(this.remembers.made.length > 0 ? { remembered: this.remembers.made } : {}),
      ...(this.remembers.replaced.length > 0 ? { replaced: this.remembers.replaced } : {}),
    };
  }
}
