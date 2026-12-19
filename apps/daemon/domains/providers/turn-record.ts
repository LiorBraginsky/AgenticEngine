/**
 * turn-record.ts — what one brain turn did, from the real calls only: each tool's name and
 * outcome (for the model's record of its earlier turns, action-record.ts) with the app's own label
 * for the line under the reply (memory action-records), and the facts its remember calls made or
 * replaced (remember-record.ts).
 *
 * A label is the app's words, never the model's or a tool's: a kind, a place (Memory, Engine, or
 * a connector's display name from its metadata) and a generic verb chosen from the tool's
 * declared name and read-only hint by the small table below. Arguments, results and page text
 * are never looked at here, and no link is taken for a connector call (the app has no trusted URL
 * field for one today). A remember carries a fact id only when its call CREATED that fact.
 *
 * Pure module: no I/O.
 */
import { MEMORY_PLACE, type MemoryActionResult, type SessionMessage, type TurnAction, type TurnActionLabel } from "../memory/index.js";
import { toolOutcome } from "./action-record.js";
import { RememberRecord } from "./remember-record.js";

/** Engine's own tools (and a call to no declared tool) show under this place. */
export const ENGINE_PLACE = "Engine";

/** What the connector plane says about a declared tool (ConnectorTurn.describe). */
export interface ConnectorToolInfo {
  describe(name: string): { connectorName: string; toolName: string; readOnly: boolean } | undefined;
}

/**
 * The app-owned verb table. A tool's name and its read-only hint both come from a remote server,
 * so neither alone proves a read: a tool is shown as a read only when its hint says read-only AND
 * no write word appears anywhere in its name. Otherwise a write word makes it a change, and
 * anything else is the neutral "Used a tool".
 */
const SEARCH_WORDS: ReadonlySet<string> = new Set(["search", "find", "query", "lookup", "lookups"]);
const WRITE_WORDS: readonly string[] = [
  "add", "append", "apply", "approve", "archive", "assign", "buy", "cancel", "charge", "clear", "close", "comment", "commit",
  "copy", "create", "decline", "delete", "deploy", "destroy", "disable", "edit", "enable", "exec", "execute", "forward",
  "grant", "import", "insert", "install", "invite", "invoke", "kill", "lock", "merge", "modify", "move", "mutate", "notify",
  "patch", "pay", "post", "publish", "purchase", "purge", "push", "put", "refund", "reject", "remove", "rename", "replace",
  "reply", "reset", "restore", "revoke", "run", "save", "schedule", "sell", "send", "set", "share", "start", "stop", "submit",
  "transfer", "trash", "trigger", "unlink", "unlock", "update", "upload", "upsert", "withdraw", "write",
];
/**
 * How a write word may stand in a word of the name: inflected ("sets", "added", "updating"), and a
 * longer one also at the start of a joined word ("sendmail", "deleteall"). A short one (and "post")
 * never inside another word ("settings", "address", "postgres").
 */
const ENDINGS: readonly string[] = ["", "s", "es", "d", "ed", "ing", "ning", "ting", "ping", "ped", "ted", "ment", "ments"];
const NO_JOIN: ReadonlySet<string> = new Set(["post"]);
const TOOL_SUMMARY = "Used a tool";
/** The app's phrase for a read that is not a search. */
export const READ_SUMMARY = "Looked something up";

function isWriteWord(word: string): boolean {
  return WRITE_WORDS.some(
    (w) =>
      (w.length >= 4 && !NO_JOIN.has(w) && word.startsWith(w)) ||
      ENDINGS.some((e) => word === w + e || (w.endsWith("e") && word === w.slice(0, -1) + e)),
  );
}

/** A generic verb summary for a tool, from its declared name and read-only hint only. */
export function toolSummary(declaredName: string, readOnly: boolean): string {
  const words = declaredName.split(/[^A-Za-z]+|(?<=[a-z])(?=[A-Z])/).map((w) => w.toLowerCase()).filter((w) => w !== "");
  const writes = words.some(isWriteWord);
  if (readOnly && !writes) return words.some((w) => SEARCH_WORDS.has(w)) ? "Searched" : READ_SUMMARY;
  return writes ? "Made a change" : TOOL_SUMMARY;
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
    if (c) return { kind: "connector", place: c.connectorName, summary: toolSummary(c.toolName, c.readOnly) };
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
