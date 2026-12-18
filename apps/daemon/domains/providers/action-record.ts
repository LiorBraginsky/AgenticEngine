/**
 * action-record.ts — tells the model which tools it ran in earlier turns of this conversation.
 *
 * The conversation history holds only the words of each turn, so a model asked "did you save
 * it?" saw no trace of its own memory_remember call and said it had done nothing. Each reply
 * now carries the tools it ran (name and outcome only, SessionMessage.actions), and this module
 * renders them as one system-prompt section, like the remembered facts (memory-block.ts): a
 * plain-text list works with every model and provider, and nothing is added to the messages,
 * so a model never learns to write such a record into its own reply.
 *
 * Pure module: no I/O.
 */
import type { SessionMessage, TurnAction, TurnActionOutcome } from "./provider.js";

export const ACTION_SECTION_HEADING = "What you did earlier in this conversation" as const;

const ACTION_SECTION_NOTE =
  "(Recorded by the app, not written by you: these tool calls really ran, with the outcome shown. " +
  "When the user asks what you did, answer from this record: never deny an action marked done, " +
  "and never claim an action that is not here or did not succeed. Never quote this list in your reply.)";

/** Replies listed at most (the most recent ones). */
const MAX_REPLIES = 20;
/** How much of a reply names it in the list. */
const SNIPPET_CHARS = 60;

/**
 * How a tool call ended, from the tool_result the model got. Every tool plane answers with a
 * JSON object carrying `ok` (memory: serializeToolResult; connectors: refusal/wrapResultText,
 * approvalPendingResult; engine tools); a waiting approval is `status: "needs_approval"`.
 * A result that is not such an object ran and answered in its own words: "done".
 */
export function toolOutcome(content: string): TurnActionOutcome {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return "done";
  }
  if (typeof parsed !== "object" || parsed === null || !("ok" in parsed)) return "done";
  if ("status" in parsed && parsed.status === "needs_approval") return "needs_approval";
  return parsed.ok === true ? "done" : "failed";
}

const OUTCOME_TEXT: Record<TurnActionOutcome, string> = {
  done: "done",
  failed: "failed, nothing changed",
  needs_approval: "waited for the user's approval, did not run",
};

/** The section for the replies of `conversation` that ran tools, or "" when none did. */
export function renderActionSection(conversation: readonly SessionMessage[]): string {
  const lines = conversation
    .filter((m): m is SessionMessage & { actions: readonly TurnAction[] } => m.role === "assistant" && (m.actions?.length ?? 0) > 0)
    .slice(-MAX_REPLIES)
    .map((m) => `- Your reply "${snippet(m.content)}": ${m.actions.map((a) => `${oneLine(a.tool)} (${OUTCOME_TEXT[a.outcome]})`).join(", ")}`);
  if (lines.length === 0) return "";
  return `## ${ACTION_SECTION_HEADING}\n${ACTION_SECTION_NOTE}\n${lines.join("\n")}`;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function snippet(text: string): string {
  const flat = oneLine(text);
  return flat.length > SNIPPET_CHARS ? `${flat.slice(0, SNIPPET_CHARS)}…` : flat;
}
