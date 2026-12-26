import { LIMIT_ACTIONS, LIMIT_KEYS, type LimitKey, MAX_LIMIT_USD } from "@agentic/contracts";
import { z } from "zod";

const Usd = z.number().positive().max(MAX_LIMIT_USD).optional();
const Amounts = z.object({ total: Usd, task: Usd, conversation: Usd, memory: Usd } satisfies Record<LimitKey, typeof Usd>);
const Mark = z.object({ month: z.string().regex(/^\d{4}-\d{2}$/), usd: Amounts });

export const LimitFields = z.object({
  usd: Amounts.default({}),
  reached: z.enum(LIMIT_ACTIONS).optional(),
  goOn: Mark.optional().catch(undefined),
  told: Mark.optional().catch(undefined),
});

const Loose = z.object({ limits: z.object({ usd: z.record(z.string(), z.unknown()).catch({}) }).passthrough() });

export function dropBadLimits(file: unknown): unknown {
  if (typeof file !== "object" || file === null || !("limits" in file)) return file;
  const read = Loose.safeParse(file);
  if (!read.success) return { ...file, limits: undefined };
  const { usd, reached, ...rest } = read.data.limits;
  return { ...file, limits: { ...rest, ...(LIMIT_ACTIONS.some((a) => a === reached) ? { reached } : {}), usd: Object.fromEntries(LIMIT_KEYS.filter((k) => Usd.safeParse(usd[k]).success).map((k) => [k, usd[k]])) } };
}
