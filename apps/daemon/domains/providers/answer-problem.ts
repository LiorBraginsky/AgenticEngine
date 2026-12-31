import type { AnswerProblem } from "@agentic/contracts";
import type { ModelErrorKind } from "../models/index.js";

const PROBLEM_OF: Record<Exclude<ModelErrorKind, "unavailable">, AnswerProblem> = {
  auth: "key",
  no_credit: "credit",
  rate_limit: "busy",
  bad_request: "refused",
  too_long: "too_long",
};

export function problemOf(kind: ModelErrorKind, local: boolean | undefined): AnswerProblem {
  if (kind !== "unavailable") return PROBLEM_OF[kind];
  return local ? "local_unreachable" : "unreachable";
}
