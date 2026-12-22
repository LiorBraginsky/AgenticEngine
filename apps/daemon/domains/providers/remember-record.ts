import type { MemoryActionResult, RememberedFact } from "../memory/index.js";

export class RememberRecord {
  readonly made: RememberedFact[] = [];
  readonly replaced: string[] = [];
  private readonly known: Set<string>;

  constructor(private readonly ordinalMap: ReadonlyMap<number, string>) {
    this.known = new Set(ordinalMap.values());
  }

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
