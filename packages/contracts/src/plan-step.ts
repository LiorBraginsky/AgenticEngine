import { z } from "zod";

export const InPlan = z.union([z.literal(true), z.literal("last")]);
export type InPlan = z.infer<typeof InPlan>;

export const NextPress = z.object({ element: z.string().max(32), by_enter: z.boolean() });
export type NextPress = z.infer<typeof NextPress>;

const StepPlace = z.enum(["any", "last"]);
export type StepPlace = z.infer<typeof StepPlace>;

export const StepMark = z.object({ step: StepPlace });

export const StepDone = z.object({
  isError: z.literal(false),
  _meta: z.object({ engine: z.object({ same_page: z.boolean(), went_out: z.boolean().optional() }) }),
});

const InFront = z.object({ app: z.string().max(200), window: z.number().int() });

export const WentToWindow = z.object({
  isError: z.literal(false),
  _meta: z.object({ engine: z.object({ moved: z.object({ from: InFront, to: InFront.nullable() }) }) }),
});
