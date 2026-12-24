import { z } from "zod";

export const MODEL_ACTIVITIES = ["conversation", "task", "memory", "ritual"] as const;
export type ModelActivity = (typeof MODEL_ACTIVITIES)[number];

export const MODEL_BILLINGS = ["metered", "plan", "local"] as const;
export type ModelBilling = (typeof MODEL_BILLINGS)[number];

const Count = z.number().int().nonnegative();
const Known = Count.nullable();

export const UsageRow = z.object({
  provider: z.string(),
  model: z.string(),
  endpoint: z.string().nullable(),
  activity: z.enum(MODEL_ACTIVITIES),
  billing: z.enum(MODEL_BILLINGS),
  calls: Count,
  tokens: z.object({ input: Known, output: Known, cacheRead: Known, cacheWrite: Known, unknownCalls: Count }),
  cost: z.object({ usd: z.number().nonnegative().nullable(), unknownCalls: Count }),
});
export type UsageRow = z.infer<typeof UsageRow>;

export interface UsageQuery { from?: string }

export const UsageReply = z.object({ since: z.number().nullable(), rows: z.array(UsageRow) });
export type UsageReply = z.infer<typeof UsageReply>;
