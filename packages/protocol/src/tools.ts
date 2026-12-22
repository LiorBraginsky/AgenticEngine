import { z } from "zod";
import { ColorPickerPrimitive, ColorSwatch, TextPrimitive } from "./primitives.js";

export const ShowColorPickerArgs = z.object({
  picker: ColorPickerPrimitive,
});
export type ShowColorPickerArgs = z.infer<typeof ShowColorPickerArgs>;

export const ShowColorPickerResult = z.object({
  picked: ColorSwatch,
});
export type ShowColorPickerResult = z.infer<typeof ShowColorPickerResult>;

export const ShowTextArgs = z.object({
  text: TextPrimitive,
});
export type ShowTextArgs = z.infer<typeof ShowTextArgs>;

export const APP_HTML_MAX_CHARS = 512 * 1024;
export const HTTPS_ORIGIN_RE = /^https:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?$/;
export const HttpsOrigin = z.string().regex(HTTPS_ORIGIN_RE);
export const CONNECTOR_ID_RE = /^[a-z0-9-]{1,24}$/;
const maxUnits = (max: number) => (ctx: z.core.ParsePayload<string>): void => {
  if (ctx.value.length > max) {
    ctx.issues.push({ code: "too_big", origin: "string", maximum: max, inclusive: true, input: ctx.value, continue: true });
  }
};
export const AppPayload = z.object({
  connector_id: z.string().regex(CONNECTOR_ID_RE),
  tool_name: z.string().min(1).check(maxUnits(128)),
  title: z.string().check(maxUnits(200)),
  html: z.string().min(1).check(maxUnits(APP_HTML_MAX_CHARS)),
  csp: z.object({
    connect_domains: z.array(HttpsOrigin).max(32),
    resource_domains: z.array(HttpsOrigin).max(32),
  }),
  tool_input: z.record(z.string(), z.unknown()),
  tool_result: z.unknown().optional(),
});
export type AppPayload = z.infer<typeof AppPayload>;

export const ShowAppArgs = z.object({
  app: AppPayload,
});
export type ShowAppArgs = z.infer<typeof ShowAppArgs>;

export const ToolCallPayload = z.discriminatedUnion("tool", [
  z.object({ tool: z.literal("show_color_picker"), args: ShowColorPickerArgs }),
  z.object({ tool: z.literal("show_text"), args: ShowTextArgs }),
  z.object({ tool: z.literal("show_app"), args: ShowAppArgs }),
]);
export type ToolCallPayload = z.infer<typeof ToolCallPayload>;

export const ToolResultPayload = z.discriminatedUnion("tool", [
  z.object({ tool: z.literal("show_color_picker"), result: ShowColorPickerResult }),
]);
export type ToolResultPayload = z.infer<typeof ToolResultPayload>;

export const KNOWN_TOOLS = ["show_color_picker", "show_text", "show_app"] as const;
export type KnownToolName = (typeof KNOWN_TOOLS)[number];

export function classifyTool(
  tool: unknown,
): { known: true; name: KnownToolName } | { known: false } {
  if (typeof tool === "string" && (KNOWN_TOOLS as readonly string[]).includes(tool)) {
    return { known: true, name: tool as KnownToolName };
  }
  return { known: false };
}

export const TOOL_INTERACTION = {
  show_color_picker: "interactive",
  show_text: "display-only",
  show_app: "display-only",
} as const satisfies Record<KnownToolName, "interactive" | "display-only">;

export type ToolInteraction = (typeof TOOL_INTERACTION)[KnownToolName];

export function toolInteraction(tool: string): ToolInteraction | undefined {
  return (TOOL_INTERACTION as Record<string, ToolInteraction>)[tool];
}
