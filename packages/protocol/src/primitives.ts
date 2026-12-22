import { z } from "zod";

export const ColorSwatch = z.object({
  label: z.string(),
  hex: z.string().regex(/^#[0-9a-fA-F]{6}$/),
});
export type ColorSwatch = z.infer<typeof ColorSwatch>;

export const ColorPickerPrimitive = z.object({
  primitive: z.literal("color-picker"),
  question: z.string(),
  palette: z.array(ColorSwatch).min(1),
});
export type ColorPickerPrimitive = z.infer<typeof ColorPickerPrimitive>;

export const TextPrimitive = z.object({
  primitive: z.literal("text"),
  content: z.string(),
});
export type TextPrimitive = z.infer<typeof TextPrimitive>;
