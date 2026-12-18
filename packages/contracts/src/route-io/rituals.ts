/**
 * What the rituals and commitments routes take and answer (client side). The reply schemas are
 * exactly what the overlay's rituals client checks today; the daemon keeps its own declarations.
 */
import { z } from "zod";

export const RitualSchema = z.object({
  id: z.string(),
  name: z.string(),
  purpose: z.string(),
  times: z.array(z.string()),
  days: z.array(z.number()),
  enabled: z.boolean(),
});
export const RitualRunSchema = z.object({ id: z.string(), ritualId: z.string(), scheduledFor: z.number(), ritualName: z.string() });
export const CommitmentSchema = z.object({
  id: z.string(),
  text: z.string(),
  dueAt: z.number().nullable(),
  status: z.enum(["open", "done", "dropped"]),
  prepStatus: z.enum(["none", "queued", "running", "ready", "failed"]),
  prepResult: z.string().nullable(),
  prepSeen: z.boolean(),
});
export const RitualsViewSchema = z.object({
  rituals: z.array(RitualSchema),
  due: z.array(RitualRunSchema),
  commitments: z.array(CommitmentSchema),
  active: RitualRunSchema.nullable(),
});
export type RitualsView = z.infer<typeof RitualsViewSchema>;
export type RitualView = z.infer<typeof RitualSchema>;
export type CommitmentView = z.infer<typeof CommitmentSchema>;

/** POST /rituals/runs/:id/start: the opening the overlay submits on the fresh thread. */
export const RitualStartReply = z.object({ ok: z.literal(true), opening: z.string().min(1).max(200) });

/** Request bodies (what the overlay sends; the daemon re-validates). */
export interface RitualStartRequest { threadId: string }
export interface RitualUpdateRequest { enabled: boolean }
export interface CommitmentUpdateRequest { status?: "open" | "done" | "dropped"; seen?: true }
/** The body of a POST that carries no fields (skip, delete). */
export type EmptyRequest = Record<string, never>;
/** POST /rituals (no overlay caller today). */
export interface RitualCreateRequest { name: string; purpose?: string; times: string[]; days?: number[]; enabled?: boolean }
