import { z } from "zod";
import { HELD_GROUPS } from "../limits.js";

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

export const UsageDayRow = UsageRow.extend({ day: z.iso.date() });
export type UsageDayRow = z.infer<typeof UsageDayRow>;

export interface UsageQuery { from?: string; by?: "day" }

export const UsageReply = z.object({ since: z.number().nullable(), rows: z.array(UsageRow), paid: z.array(z.enum(HELD_GROUPS)).optional() });
export type UsageReply = z.infer<typeof UsageReply>;

export const UsageDaysReply = UsageReply.extend({ rows: z.array(UsageDayRow) });
export type UsageDaysReply = z.infer<typeof UsageDaysReply>;
