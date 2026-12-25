import { z } from "zod";

export const AnswerProblem = z.enum(["key", "credit", "busy", "unreachable", "local_unreachable", "refused", "too_long"]);
export type AnswerProblem = z.infer<typeof AnswerProblem>;
