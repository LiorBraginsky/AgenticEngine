import type { SessionMessage, TurnAction, TurnActionOutcome } from "./provider.js";
import { MEMORY_SECTION_HEADING } from "./system-prompt.js";

export const ACTION_SECTION_HEADING = "What you did earlier in this conversation" as const;

const ACTION_SECTION_NOTE =
  "(Recorded by the app, not written by you: these tool calls really ran, with the outcome shown. " +
  "When the user asks what you did, answer from this record: never deny an action marked done, " +
  "and never claim an action that is not here or did not succeed. Never quote this list in your reply.)";

const MAX_REPLIES = 20;
const SNIPPET_CHARS = 60;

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

const CONNECTOR_FAILED = "failed, or no answer came: look before you do it again";

function outcomeText({ outcome, label }: TurnAction): string {
  return outcome === "failed" && label?.kind === "connector" ? CONNECTOR_FAILED : OUTCOME_TEXT[outcome];
}

export function renderActionSection(conversation: readonly SessionMessage[], shownFacts: ReadonlyMap<number, string> = new Map()): string {
  const lines = conversation
    .filter((m): m is SessionMessage & { actions: readonly TurnAction[] } => m.role === "assistant" && (m.actions?.length ?? 0) > 0)
    .slice(-MAX_REPLIES)
    .map((m) => `- Your reply "${snippet(m.content)}": ${m.actions.map((a) => `${oneLine(a.tool)} (${outcomeText(a)})`).join(", ")}${savedNote(m.savedFactIds, shownFacts)}`);
  if (lines.length === 0) return "";
  return `## ${ACTION_SECTION_HEADING}\n${ACTION_SECTION_NOTE}\n${lines.join("\n")}`;
}

function savedNote(savedFactIds: readonly string[] | undefined, shownFacts: ReadonlyMap<number, string>): string {
  const saved = new Set(savedFactIds);
  const ordinals = [...shownFacts].filter(([, id]) => saved.has(id)).map(([ordinal]) => ordinal);
  return ordinals.length === 0 ? "" : `, and what you saved then is fact ${ordinals.join(", ")} in "${MEMORY_SECTION_HEADING}"`;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function snippet(text: string): string {
  const flat = oneLine(text);
  return flat.length > SNIPPET_CHARS ? `${flat.slice(0, SNIPPET_CHARS)}…` : flat;
}
