import { z } from "zod";

export const AnswerProblem = z.enum(["too_long"]);
export type AnswerProblem = z.infer<typeof AnswerProblem>;
