/**
 * remember-record.ts — what one turn's remember calls did to facts, for the RAM log behind a
 * remembered line's Undo (never stored).
 *
 * Decided only from what the memory action port reported, never from text. The port names no
 * outcome, so: a call whose fact id is the id its `replaces_ordinal` maps to this turn replaced
 * that fact; a call whose fact id existed before it (a fact shown this turn, or one an earlier
 * call of the turn returned) made nothing; any other fact id is a fact the call created. Only a
 * created fact may be offered for Undo: an Undo of a replace would delete a fact older than the turn.
 */
import type { MemoryActionResult, RememberedFact } from "../memory/index.js";

export class RememberRecord {
  /** Facts a remember call of this turn created, in call order. */
  readonly made: RememberedFact[] = [];
  /** Ids of facts a remember call of this turn replaced. */
  readonly replaced: string[] = [];
  private readonly known: Set<string>;

  constructor(private readonly ordinalMap: ReadonlyMap<number, string>) {
    this.known = new Set(ordinalMap.values());
  }

  /** Notes one tool call and what the port returned for it; returns the id of a fact it created. */
  note(tool: string, input: unknown, result: MemoryActionResult): string | undefined {
    if (tool !== "memory_remember" || !result.ok || result.action === "search" || result.factId === undefined) return undefined;
    const args = (input ?? {}) as Record<string, unknown>;
    const ordinal = args["replaces_ordinal"];
    const target = typeof ordinal === "number" ? this.ordinalMap.get(ordinal) : undefined;
    if (result.factId === target) {
      if (!this.replaced.includes(target)) this.replaced.push(target);
      return undefined;
    }
    if (this.known.has(result.factId)) return undefined;
    this.known.add(result.factId);
    if (typeof args["fact"] !== "string") return undefined;
    this.made.push({ factId: result.factId, text: args["fact"] });
    return result.factId;
  }
}
