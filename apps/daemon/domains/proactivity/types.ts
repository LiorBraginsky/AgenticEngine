import { ProactiveAction } from "@agentic/contracts";
import { z } from "zod";

export const TRIGGER_KINDS = ["ritual", "reminder", "handoff", "task", "limit"] as const;
export type TriggerKind = (typeof TRIGGER_KINDS)[number];

const Action = z.custom<ProactiveAction>((v) => ProactiveAction.safeParse(v).success);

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
  action: Action.optional(),
});
export type ProactiveOffer = z.infer<typeof ProactiveOfferSchema>;

export interface Delivery {
  delivered: "spoken" | "card" | "dropped" | "queued";
  reason: string;
}

export interface CardWatch {
  seen(): void;
  gone(): void;
  wanted(): boolean;
}

export interface ProactivityPort {
  offer(offer: ProactiveOffer, watch?: CardWatch): Promise<Delivery>;
}
