import { z } from "zod";
import { ColorPickerPrimitive, ColorSwatch, TextPrimitive } from "./primitives.js";

/**
 * Tool args COMPOSE the primitive by a SINGLE reference (D2). No duplicated
 * question/palette fields — the primitive is the single source of truth.
 */
export const ShowColorPickerArgs = z.object({
  picker: ColorPickerPrimitive,
});
export type ShowColorPickerArgs = z.infer<typeof ShowColorPickerArgs>;

/**
 * Result carries ONLY the picked swatch. Cancellation is the `tool_cancel`
 * envelope — there is NO `| cancel` return variant (D4). One source of truth.
 */
export const ShowColorPickerResult = z.object({
  picked: ColorSwatch,
});
export type ShowColorPickerResult = z.infer<typeof ShowColorPickerResult>;

/**
 * Tool args for the display-only `text` primitive. COMPOSES TextPrimitive by
 * a SINGLE reference (mirrors ShowColorPickerArgs's `picker`). DISPLAY-ONLY:
 * there is intentionally NO ShowTextResult and NO show_text variant in
 * ToolResultPayload — show_text never returns (see TOOL_INTERACTION below).
 */
export const ShowTextArgs = z.object({
  text: TextPrimitive,
});
export type ShowTextArgs = z.infer<typeof ShowTextArgs>;

/**
 * An MCP App to show (ADR-0021; Phase 3a spec D4). DISPLAY-ONLY on the wire: the app's own
 * interactions go to the daemon's token-gated HTTP routes, never back as a tool_result.
 * `html` is the server's `ui://` resource (text/html;profile=mcp-app), rendered by the overlay
 * in a sandboxed iframe; `csp` lists the https origins the app declared it needs.
 */
export const APP_HTML_MAX_CHARS = 512 * 1024;
/** `https://host[:port]`, nothing else (no path, credentials or wildcard). Shared with the overlay CSP builder. */
export const HTTPS_ORIGIN_RE = /^https:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?$/;
export const HttpsOrigin = z.string().regex(HTTPS_ORIGIN_RE);
/** A connector id (daemon connectors.json `id`); shared with the daemon's HTTP routes. */
export const CONNECTOR_ID_RE = /^[a-z0-9-]{1,24}$/;
/**
 * At most `max` UTF-16 units, like `.length`. The contract was frozen on that count; zod 4's own
 * string `.max()` counts code points, which would let an emoji-heavy string through at up to twice
 * the limit. Same issue (`too_big`, origin string) as `.max()` raises.
 */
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
  // Optional, as on zod 3: zod 4 makes an `unknown` key required.
  tool_result: z.unknown().optional(),
});
export type AppPayload = z.infer<typeof AppPayload>;

export const ShowAppArgs = z.object({
  app: AppPayload,
});
export type ShowAppArgs = z.infer<typeof ShowAppArgs>;

/**
 * Tool registry — discriminated union on `tool`. Grows 1 → 2 additively.
 * Adding a tool = a NEW frozen-contract chunk (stop-the-line), never ad-hoc.
 */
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

/** The closed set of known tool names — for graceful unknown-tool handling. */
export const KNOWN_TOOLS = ["show_color_picker", "show_text", "show_app"] as const;
export type KnownToolName = (typeof KNOWN_TOOLS)[number];

/**
 * Graceful, NON-THROWING classification of a tool name. Unknown `tool`
 * (e.g. an LLM hallucination, gotcha #9) ⇒ { known: false }, NEVER a throw.
 */
export function classifyTool(
  tool: unknown,
): { known: true; name: KnownToolName } | { known: false } {
  if (typeof tool === "string" && (KNOWN_TOOLS as readonly string[]).includes(tool)) {
    return { known: true, name: tool as KnownToolName };
  }
  return { known: false };
}

/**
 * DISPLAY-ONLY vs INTERACTIVE discriminator (ADR-0009). The daemon reads this to
 * decide session phase at tool-call dispatch time — BEFORE it has any result:
 *   "interactive"  → emit tool_call, PARK awaiting_* until tool_result/tool_cancel
 *   "display-only" → emit tool_call, NO await, proceed straight to session_end
 * Keyed by tool NAME (a consumer branches without a payload instance). Future
 * display-only primitives (e.g. image) add exactly one row here — nothing else.
 * `satisfies Record<KnownToolName, ...>` makes this TOTAL: adding a tool to
 * KNOWN_TOOLS without classifying its interaction is a COMPILE error.
 *
 * Lineage: codifies ADR-0002 decision-point 3 ("returns a result" vs
 * "fire-and-forget"). Consistent with ToolResultPayload: display-only tools
 * have no result variant. This table — keyed by name, total — is the signal
 * the daemon should read.
 */
export const TOOL_INTERACTION = {
  show_color_picker: "interactive",
  show_text: "display-only",
  show_app: "display-only",
} as const satisfies Record<KnownToolName, "interactive" | "display-only">;

export type ToolInteraction = (typeof TOOL_INTERACTION)[KnownToolName];

/** Graceful lookup by tool name; unknown tool => undefined, never throws. */
export function toolInteraction(tool: string): ToolInteraction | undefined {
  return (TOOL_INTERACTION as Record<string, ToolInteraction>)[tool];
}
