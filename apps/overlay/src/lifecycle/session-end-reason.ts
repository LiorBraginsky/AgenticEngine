import { AnswerProblem } from "@agentic/contracts";
import type { ModelsSection } from "../widgets/events.js";
import type { StatusVariant } from "../widgets/status.js";

export interface EndReasonStatus {
  variant: StatusVariant;
  message: string;
  ms: number;
  fixIn?: ModelsSection;
}

const PROBLEM_MS = 12_000;

const PROBLEMS: Readonly<Record<AnswerProblem, { message: string; fixIn?: ModelsSection }>> = {
  key: { message: "Your AI key or sign-in is missing or was refused. Check it in Settings.", fixIn: "quick-setup" },
  credit: { message: "Your AI account is out of credit or reached its spending limit. Add credit with your provider, or pick another model.", fixIn: "my-models" },
  busy: { message: "The AI is busy, or you reached its limit for now. Wait a little and try again." },
  unreachable: { message: "Can't reach the AI. Check your internet connection and try again." },
  local_unreachable: { message: "Your own AI model isn't answering. Check that its app or server is running.", fixIn: "my-models" },
  refused: { message: "The model didn't accept this request. Pick another model, or try again.", fixIn: "my-models" },
  too_long: { message: "This is too long for the model. Send a shorter message, or pick another model.", fixIn: "my-models" },
};

export function statusForEndReason(reason: string): EndReasonStatus | undefined {
  const problem = AnswerProblem.safeParse(reason);
  if (problem.success) return { variant: "error", ms: PROBLEM_MS, ...PROBLEMS[problem.data] };
  switch (reason) {
    case "error":
      return {
        variant: "error" satisfies StatusVariant,
        message: "Something went wrong. Try again.",
        ms: 2000,
      };
    case "timeout":
      return {
        variant: "timeout" satisfies StatusVariant,
        message: "No response — the model is taking too long. Try again.",
        ms: 2500,
      };
    default:
      return undefined;
  }
}
