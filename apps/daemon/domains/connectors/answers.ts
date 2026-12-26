import { classifyAnswer, type PendingApproval } from "./approvals.js";
import { CONNECTOR_TURN_BUDGET_MS, capUtf8, wrapConnectorResult, wrapResultText, type ApprovalGatePort, type ApprovedCallOutcome } from "./connector-plane.js";
import { CALL_TIMEOUT_MS, shortReason, withTimeout } from "./manager.js";

export interface SpokenApprovalOutcome {
  kind: "ran" | "failed" | "declined";
  approval: PendingApproval;
  note: string;
}

export async function resolveSpokenApproval(
  gate: ApprovalGatePort,
  threadId: string | undefined,
  text: string,
  deadlineMs: number = CONNECTOR_TURN_BUDGET_MS,
  spokenFrom?: number,
): Promise<SpokenApprovalOutcome | undefined> {
  if (threadId === undefined) return undefined;
  const answer = classifyAnswer(text);
  const approval = gate.pending.takeSpoken(threadId, answer !== "unclear", spokenFrom);
  if (!approval) return undefined;
  const what = { connector: approval.connectorName, tool: approval.toolName };
  if (answer === "no") {
    return {
      kind: "declined",
      approval,
      note: JSON.stringify({ ...what, outcome: "declined", note: "The user declined. Nothing ran. Acknowledge it in one short sentence." }),
    };
  }
  const ms = Math.min(CALL_TIMEOUT_MS, deadlineMs);
  let outcome: ApprovedCallOutcome;
  if (ms <= 0) {
    outcome = { ok: false, error: "call_failed", message: "this turn's time for connectors is used up" };
  } else {
    try {
      outcome = await withTimeout(gate.run(approval, ms), ms, "approved connector call");
    } catch (err: unknown) {
      outcome = { ok: false, error: "call_failed", message: shortReason(err) };
    }
  }
  if (!outcome.ok) {
    return {
      kind: "failed",
      approval,
      note: JSON.stringify({
        ...what,
        outcome: "failed",
        note: "The user approved it, but it did not run successfully. Tell the user in one short sentence.",
        error: JSON.parse(wrapResultText(approval.connectorName, { text: capUtf8(outcome.message, 500), isError: true })) as unknown,
      }),
    };
  }
  return {
    kind: "ran",
    approval,
    note: JSON.stringify({
      ...what,
      outcome: "ran",
      note: "The user approved it and the Engine ran it. Report the result to the user in one or two short sentences.",
      result: JSON.parse(wrapConnectorResult(approval.connectorName, outcome.result)) as unknown,
    }),
  };
}

export const SPOKEN_BLOCK_START = "<engine_note kind=\"pending_action_answered\">";
export const SPOKEN_BLOCK_END = "</engine_note>";

export function withSpokenOutcome(userText: string, outcome: SpokenApprovalOutcome): string {
  const note = outcome.note.replaceAll("</engine_note", "<\\/engine_note");
  return [
    SPOKEN_BLOCK_START,
    "Written by the Engine, not by the user. The user's message below answers the approval card for a connector action; " +
      "the Engine has already handled it (do not call the tool again):",
    note,
    SPOKEN_BLOCK_END,
    "",
    userText,
  ].join("\n");
}
