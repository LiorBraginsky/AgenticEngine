import { z } from "zod";

export const TRIGGER_KINDS = ["ritual", "reminder", "handoff", "task"] as const;
export type TriggerKind = (typeof TRIGGER_KINDS)[number];

export const ProactiveActionSchema = z.union([
  z.object({ kind: z.literal("start_ritual"), runId: z.string().min(1).max(200) }),
  z.object({ kind: z.literal("open_commitments") }),
  z.object({ kind: z.literal("open_task"), taskId: z.string().uuid() }),
]);
export type ProactiveAction = z.infer<typeof ProactiveActionSchema>;

const LABEL_MAX = 120;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
function cutLabel(s: string): string {
  if (s.length <= LABEL_MAX) return s;
  let out = "";
  for (const { segment } of graphemes.segment(s)) {
    if (out.length + segment.length > LABEL_MAX - 1) break;
    out += segment;
  }
  if (out === "") for (const cp of s) {
    if (out.length + cp.length > LABEL_MAX - 1) break;
    out += cp;
  }
  return `${out}…`;
}

export const ProactiveOfferSchema = z.object({
  trigger: z.object({
    kind: z.enum(TRIGGER_KINDS),
    id: z.string().min(1).max(180),
    label: z.string().max(1000).transform(cutLabel),
    muteKey: z.string().min(1).max(180).optional(),
  }),
  text: z.string().max(4000),
  action: ProactiveActionSchema.optional(),
});
export type ProactiveOffer = z.infer<typeof ProactiveOfferSchema>;

export interface Delivery {
  delivered: "spoken" | "card" | "dropped" | "queued";
  reason: string;
}

export interface ProactivityPort {
  offer(offer: ProactiveOffer): Promise<Delivery>;
}
