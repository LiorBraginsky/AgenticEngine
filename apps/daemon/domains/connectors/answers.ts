import { needsButton, type PendingApproval } from "./approvals.js";
import { CONNECTOR_TURN_BUDGET_MS, type ApprovalGatePort, type ApprovedCallOutcome } from "./connector-plane.js";
import { capUtf8, resultText, wrapConnectorResult, wrapResultText } from "./results.js";
import { wrapAfterMove } from "./asked-in.js";
import { CALL_TIMEOUT_MS, shortReason, withTimeout } from "./manager.js";

export type YesOrNo = "yes" | "no" | "unclear";
export type Understand = (words: string, action: string) => Promise<YesOrNo>;

export interface AnsweredApproval {
  kind: "ran" | "failed" | "declined";
  approval: PendingApproval;
  note: string;
  toolFailed?: true;
}

export interface OpenApproval {
  kind: "open";
  approval: PendingApproval;
  note: string;
}

const whatOf = (a: PendingApproval) => ({ connector: a.connectorName, tool: a.kind === "turn_on" ? "turn on" : a.toolName });
const askOf = (a: PendingApproval): string => a.card?.ask ?? `Allow ${a.connectorName} to do this: ${a.toolName}?`;
const GO_ON = "If the user's request needs more steps, go on with them now with your tools and do not ask whether to continue.";

export function answerOf(approval: PendingApproval, outcome: ApprovedCallOutcome): AnsweredApproval {
  const what = whatOf(approval);
  if (!outcome.ok) {
    return {
      kind: "failed",
      approval,
      note: JSON.stringify({
        ...what,
        outcome: "failed",
        note: `The user approved it, but it did not run successfully. If the error says that no answer came in time, it may have been done all the same: check that before you do it again. ${GO_ON} If there is nothing else to try, tell the user in one short sentence.`,
        error: JSON.parse(wrapResultText(approval.connectorName, { text: capUtf8(outcome.message, 500), isError: true })) as unknown,
      }),
    };
  }
  return {
    kind: "ran",
    approval,
    ...(approval.kind !== "turn_on" && resultText(outcome.result).isError ? { toolFailed: true as const } : {}),
    note: JSON.stringify({
      ...what,
      ...(approval.kind === "turn_on" ? {} : { arguments: approval.arguments }),
      outcome: "ran",
      note: `The user approved it and the Engine ran it. Do not repeat it. ${GO_ON} When everything is done, say so in a few words.`,
      result: JSON.parse(outcome.wasInFront === undefined ? wrapConnectorResult(approval.connectorName, outcome.result) : wrapAfterMove(approval.connectorName, resultText(outcome.result), outcome.wasInFront)) as unknown,
    }),
  };
}

export async function resolveSpokenApproval(
  gate: ApprovalGatePort,
  threadId: string | undefined,
  text: string,
  understand: Understand,
  deadlineMs: number = CONNECTOR_TURN_BUDGET_MS,
  spokenFrom?: number,
  running?: (on: boolean) => void,
): Promise<AnsweredApproval | OpenApproval | undefined> {
  const shown = threadId === undefined ? undefined : gate.pending.openToWords(threadId, spokenFrom);
  if (!shown) return undefined;
  const what = whatOf(shown);
  const since = gate.work.mark();
  const understood = await understand(text, askOf(shown));
  const words = since.ended() ? "no" : understood;
  if (words === "unclear" || (words === "yes" && needsButton(shown))) {
    const why = words === "yes"
      ? "The user said yes, but this one is allowed only with the button on the card, which is still open. Nothing ran. Say in one short sentence that they need to press the button."
      : "A card that asks for this is still open and nothing ran. If the user's message was meant as an answer to it, ask again in one short sentence, and call the tool again so that they can answer. If it is about something else, just answer it.";
    return { kind: "open", approval: shown, note: JSON.stringify({ ...what, outcome: "waiting", note: why }) };
  }
  const approval = gate.pending.take(shown.id);
  if (!approval) return undefined;
  if (words === "no") {
    if (threadId !== undefined) gate.newRequest?.(threadId, true);
    return {
      kind: "declined",
      approval,
      note: JSON.stringify({ ...what, outcome: "declined", note: "The user declined. Nothing ran. Acknowledge it in one short sentence." }),
    };
  }
  const ms = Math.min(CALL_TIMEOUT_MS, deadlineMs);
  if (ms <= 0) return answerOf(approval, { ok: false, error: "call_failed", message: "this turn's time for connectors is used up" });
  running?.(true);
  try {
    return answerOf(approval, await withTimeout(gate.run(approval, ms), ms, "approved connector call"));
  } catch (err: unknown) {
    return answerOf(approval, { ok: false, error: "call_failed", message: shortReason(err) });
  } finally {
    running?.(false);
  }
}

export const SPOKEN_BLOCK_START = "<engine_note kind=\"pending_action_answered\">";
export const SPOKEN_BLOCK_END = "</engine_note>";

const block = (intro: string, { note }: { note: string }): string =>
  [SPOKEN_BLOCK_START, `Written by the Engine, not by the user. ${intro}`, note.replaceAll("</engine_note", "<\\/engine_note"), SPOKEN_BLOCK_END].join("\n");

export const withSpokenOutcome = (userText: string, answer: AnsweredApproval | OpenApproval): string =>
  `${block("The user's message below came while a card asked them to allow a connector action. What happened to it:", answer)}\n\n${userText}`;

export const goOnAfter = (answer: AnsweredApproval): string =>
  block("The user answered the card with its button just now and wrote nothing. Go on with their last request, and speak the language of their last message. What happened:", answer);

export async function answerNow(
  gate: ApprovalGatePort,
  threadId: string | undefined,
  words: { said: string } | "card" | "none",
  understand: Understand,
  deadlineMs: number,
  spokenFrom?: number,
  running?: (on: boolean) => void,
): Promise<AnsweredApproval | OpenApproval | undefined> {
  if (words === "card") return gate.takeAnswered(threadId);
  if (words !== "none") return resolveSpokenApproval(gate, threadId, words.said, understand, deadlineMs, spokenFrom, running);
  const answer = await resolveSpokenApproval(gate, threadId, "", understand, deadlineMs, spokenFrom, running);
  return answer?.kind === "open" ? undefined : answer;
}
