import { z } from "zod";

const words = z.string().max(700);

export const PressLook = z.object({ app: words, window: words, page: words, role: words, name: words, around: z.array(words).max(100) });
export type PressLook = z.infer<typeof PressLook>;

const ChatLine = z.object({ id: z.string().regex(/^[0-9a-f]{16}$/), text: z.string().max(200) });

const SeenPlace = z.object({ look: PressLook, lines: z.array(ChatLine).max(20), holds: z.string().max(20_000).nullable() });
export type SeenPlace = z.infer<typeof SeenPlace>;

export const LookedAtFinal = z.object({
  isError: z.literal(false),
  _meta: z.object({ engine: SeenPlace }),
});

export const FORESEEN = "notifications/engine/foreseen";
export const Foreseen = SeenPlace;

export type LookedAtFinal = z.infer<typeof LookedAtFinal>;

export const SecondLookAsked = z.object({
  isError: z.literal(true),
  _meta: z.object({ engine: z.object({ code: z.literal("second_look"), look: PressLook, then: z.string().regex(/^[a-z][a-z_]{0,39}$/) }) }),
});
