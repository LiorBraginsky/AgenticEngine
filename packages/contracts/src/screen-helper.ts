import { z } from "zod";

export const ScreenRect = z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() });
export type ScreenRect = z.infer<typeof ScreenRect>;

export const WORKING_AT = "notifications/engine/working_at";
export const WorkPlace = z.object({ rect: ScreenRect.nullable() });
export type WorkPlace = z.infer<typeof WorkPlace>["rect"];

export const ScreenNode = z.object({
  n: z.number().int().nonnegative(),
  parent: z.number().int().nonnegative().nullable(),
  role: z.string(),
  label: z.string().default(""),
  value: z.string().default(""),
  rect: ScreenRect,
  marks: z.array(z.string()).default([]),
});
export type ScreenNode = z.infer<typeof ScreenNode>;

export const ScreenSeen = z.object({
  id: z.number().int(),
  ok: z.literal(true),
  window: z.object({ app: z.string(), title: z.string(), rect: ScreenRect }),
  nodes: z.array(ScreenNode),
  partial: z.boolean(),
  blind: z.boolean(),
});
export type ScreenSeen = z.infer<typeof ScreenSeen>;

export const ScreenProblem = z.enum(["no_permission", "no_window", "closed", "stale", "bad_request"]);
export type ScreenProblem = z.infer<typeof ScreenProblem>;

export const ScreenAnswer = z.union([
  ScreenSeen,
  z.object({ id: z.number().int(), ok: z.literal(true), shown: z.number().int() }),
  z.object({ id: z.number().int(), ok: z.literal(false), error: ScreenProblem }),
]);
export type ScreenAnswer = z.infer<typeof ScreenAnswer>;

export const ScreenLeft = z.object({ left: z.number().int() });
export type ScreenLeft = z.infer<typeof ScreenLeft>;

export const SCREEN_GLOWS = ["off", "on", "bright"] as const;
export type ScreenGlow = (typeof SCREEN_GLOWS)[number];

const PaintColor = z.tuple([z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0).max(1)]).nullable();
export const ScreenPaint = z.object({ light: PaintColor, dark: PaintColor });
export type ScreenPaint = z.infer<typeof ScreenPaint>;

export const ScreenAsk = z.discriminatedUnion("do", [
  z.object({ do: z.literal("look"), id: z.number().int(), ahead: z.boolean(), engine: z.boolean() }),
  z.object({ do: z.literal("glow"), id: z.number().int(), glow: z.enum(SCREEN_GLOWS) }),
  z.object({ do: z.literal("paint"), id: z.number().int(), ...ScreenPaint.shape }),
  z.object({ do: z.literal("frame"), id: z.number().int(), look: z.number().int(), blocks: z.array(z.array(z.number().int())) }),
  z.object({ do: z.literal("work_frame"), id: z.number().int(), rect: ScreenRect.nullable() }),
  z.object({ do: z.literal("clear"), id: z.number().int() }),
]);
export type ScreenAsk = z.infer<typeof ScreenAsk>;
