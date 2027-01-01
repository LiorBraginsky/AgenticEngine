import { z } from "zod";

export const InPlan = z.union([z.literal(true), z.literal("last")]);
export type InPlan = z.infer<typeof InPlan>;

const StepPlace = z.enum(["any", "last"]);
export type StepPlace = z.infer<typeof StepPlace>;

export const StepMark = z.object({ step: StepPlace });

export const StepDone = z.object({
  isError: z.literal(false),
  _meta: z.object({ engine: z.object({ same_page: z.boolean(), went_out: z.boolean().optional() }) }),
});
