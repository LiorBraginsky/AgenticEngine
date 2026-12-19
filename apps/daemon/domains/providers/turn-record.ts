/**
 * turn-record.ts — what one brain turn did, from the real calls only: each tool's name and
 * outcome (for the model's record of its earlier turns, action-record.ts) with the app's own label
 * for the line under the reply (memory action-records), and the facts its remember calls made or
 * replaced (remember-record.ts).
 *
 * A label is the app's words, never the model's or a tool's: a kind, a place (Memory, Engine, or
 * a connector's display name from its metadata) and a fixed summary. Memory tools have their own;
 * a connector tool's says only what its server declared ("Used a read-only tool" when the
 * read-only hint is true, else "Used a tool"), never what the call did, and its name is never
 * read for it. Arguments, results and page text are never looked at here, and no link is taken
 * for a connector call (the app has no trusted URL field for one today). A remember carries a fact id only when its call CREATED that fact.
 *
 * Pure module: no I/O.
 */
import { ENGINE_PLACE, MEMORY_PLACE, type MemoryActionResult, type SessionMessage, type TurnAction, type TurnActionLabel } from "../memory/index.js";
import { toolOutcome } from "./action-record.js";
import { RememberRecord } from "./remember-record.js";


/** What the connector plane says about a declared tool (ConnectorTurn.describe). */
export interface ConnectorToolInfo {
  describe(name: string): { connectorName: string; toolName: string; readOnly: boolean } | undefined;
}

const TOOL_SUMMARY = "Used a tool";
/** What a connector's server DECLARED about its tool, never a claim about what the call did. */
export const READ_ONLY_SUMMARY = "Used a read-only tool";

/**
 * A connector tool's summary. Decided only by the server's read-only hint: the tool's name (also
 * the server's words) never changes it, and the app does not guess from a name what a remote tool
 * did.
 */
export function connectorSummary(readOnly: boolean): string {
  return readOnly ? READ_ONLY_SUMMARY : TOOL_SUMMARY;
}

const MEMORY_LABELS: Record<string, TurnActionLabel> = {
  memory_remember: { kind: "remembered", place: MEMORY_PLACE, summary: "Remembered a fact" },
  memory_forget: { kind: "forgot", place: MEMORY_PLACE, summary: "Forgot a fact" },
  memory_search: { kind: "tool", place: MEMORY_PLACE, summary: "Searched memory" },
};

/** One turn's record. */
export class TurnRecord {
  private readonly actions: TurnAction[] = [];
  private readonly remembers: RememberRecord;
  /** Memory calls by call id: their label (null: not shown, a refused duplicate changed nothing). */
  private readonly memory = new Map<string, TurnActionLabel | null>();

  constructor(ordinalMap: ReadonlyMap<number, string>, private readonly connectors?: ConnectorToolInfo) {
    this.remembers = new RememberRecord(ordinalMap);
  }

  /** A memory-plane call and what the port returned for it. */
  noteMemory(callId: string, tool: string, input: unknown, result: MemoryActionResult): void {
    const made = this.remembers.note(tool, input, result);
    if (!result.ok && result.code === "duplicate") return void this.memory.set(callId, null);
    const base = MEMORY_LABELS[tool] ?? { kind: "tool", place: ENGINE_PLACE, summary: TOOL_SUMMARY };
    this.memory.set(callId, made === undefined ? base : { ...base, factId: made });
  }

  /** One round's tool results, in the model's call order. */
  noteResults(results: readonly { callId: string; name: string; content: string }[]): void {
    for (const r of results) {
      const label = this.label(r.callId, r.name);
      this.actions.push({ tool: r.name, outcome: toolOutcome(r.content), ...(label ? { label } : {}) });
    }
  }

  private label(callId: string, name: string): TurnActionLabel | undefined {
    const mem = this.memory.get(callId);
    if (mem !== undefined) return mem ?? undefined;
    const c = this.connectors?.describe(name);
    if (c) return { kind: "connector", place: c.connectorName, summary: connectorSummary(c.readOnly) };
    return { kind: "tool", place: ENGINE_PLACE, summary: TOOL_SUMMARY };
  }

  /** The reply's fields: the tools it ran, and the facts its remember calls made or replaced. */
  fields(): Pick<SessionMessage, "actions" | "remembered" | "replaced"> {
    return {
      ...(this.actions.length > 0 ? { actions: this.actions } : {}),
      ...(this.remembers.made.length > 0 ? { remembered: this.remembers.made } : {}),
      ...(this.remembers.replaced.length > 0 ? { replaced: this.remembers.replaced } : {}),
    };
  }
}
