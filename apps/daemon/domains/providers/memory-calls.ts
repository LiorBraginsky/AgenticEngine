import { SEARCH_FAILED, type MemoryActionPort, type MemoryActionResult, type MemoryActionTurnContext } from "../memory/index.js";
import type { EngineToolTurn } from "./engine-tools.js";
import { personWords } from "./person-words.js";

export function inPersonWords(input: unknown, turn: EngineToolTurn): unknown {
  if (!turn.untrustedSeen && turn.outsideBefore === false && turn.said) return input;
  const { quote, ...rest } = (input ?? {}) as Record<string, unknown>;
  const theirs = typeof quote === "string" ? personWords(turn.said ?? "", quote) : undefined;
  return theirs === undefined ? undefined : { ...rest, fact: theirs };
}

export function dispatchTool(
  name: string,
  input: unknown,
  port: MemoryActionPort,
  ctx: MemoryActionTurnContext,
): MemoryActionResult {
  const i = (input ?? {}) as Record<string, unknown>;
  try {
    if (name === "memory_forget") {
      if (typeof i["ordinal"] !== "number" || !Number.isInteger(i["ordinal"])) {
        return { ok: false, code: "not_in_view", message: "I couldn't tell which listed item to forget — give me its number." };
      }
      if (typeof i["expected_text"] !== "string") {
        return { ok: false, code: "stale_target", message: "I need the exact current text of that fact to safely forget it." };
      }
      const reason = typeof i["reason"] === "string" ? i["reason"] : undefined;
      return port.forget(ctx, { ordinal: i["ordinal"], expected_text: i["expected_text"], reason });
    }
    if (name === "memory_remember") {
      if (typeof i["fact"] !== "string") {
        return { ok: false, code: "rejected_by_scan", message: "I couldn't read the note text to remember." };
      }
      if (i["replaces_ordinal"] !== undefined && (typeof i["replaces_ordinal"] !== "number" || !Number.isInteger(i["replaces_ordinal"]))) {
        return { ok: false, code: "not_in_view", message: "I couldn't tell which listed item to replace." };
      }
      if (i["expected_text"] !== undefined && typeof i["expected_text"] !== "string") {
        return { ok: false, code: "stale_target", message: "I need the exact current text of the fact I'm replacing." };
      }
      return port.remember(ctx, {
        fact: i["fact"],
        replaces_ordinal: i["replaces_ordinal"] as number | undefined,
        expected_text: i["expected_text"] as string | undefined,
      });
    }
    return { ok: false, code: "not_in_view", message: "Unknown memory tool." };
  } catch (err) {
    console.error(
      "[llm-agent-provider] memory tool threw (should not happen):",
      err instanceof Error ? err.message : err,
    );
    const code = name === "memory_remember" ? "rejected_by_scan" : "stale_target";
    return { ok: false, code, message: "That memory action couldn't be completed." };
  }
}

export async function dispatchSearch(input: unknown, port: MemoryActionPort, ctx: MemoryActionTurnContext): Promise<MemoryActionResult> {
  const i = (input ?? {}) as Record<string, unknown>;
  const query = typeof i["query"] === "string" ? i["query"] : undefined;
  const asked = i["when"] === undefined || i["when"] === null ? "" : String(i["when"]).trim();
  const when = asked === "" ? undefined : asked;
  if (query === undefined && when === undefined) return { ok: false, code: "nothing_to_search", message: "Give `query`, `when` or both." };
  const scope = i["scope"] === "facts" || i["scope"] === "archive" || i["scope"] === "all" ? i["scope"] : "all";
  try {
    return await port.search(ctx, { scope, ...(query !== undefined ? { query } : {}), ...(when !== undefined ? { when } : {}) });
  } catch (err) {
    console.error(
      "[llm-agent-provider] memory tool threw (should not happen):",
      err instanceof Error ? err.message : err,
    );
    return SEARCH_FAILED;
  }
}

export function actionInputText(name: string, input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>;
  const src = name === "memory_remember" ? i["fact"] : i["expected_text"];
  return typeof src === "string" ? src : "";
}

export function searchDebugFields(input: unknown): { scope: string; query: string } {
  const i = (input ?? {}) as Record<string, unknown>;
  const scope = i["scope"] === "facts" || i["scope"] === "archive" || i["scope"] === "all" ? i["scope"] : "all";
  return { scope, query: typeof i["query"] === "string" ? i["query"] : "" };
}
