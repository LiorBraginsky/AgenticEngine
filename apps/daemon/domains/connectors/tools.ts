import { StepMark, type StepPlace } from "@agentic/contracts";
import { z } from "zod";
import { chosenPolicy, isConversationOnly, type ConnectorRecord, type Policy } from "./types.js";

export interface ConnectorTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
  destructive?: true;
  appUri?: string;
  modelVisible: boolean;
  hidden?: true;
  conversationOnly?: true;
  step?: StepPlace;
  runsSteps?: true;
}

const RawTool = z
  .object({
    name: z.string().min(1).max(128),
    title: z.string().max(200).optional(),
    description: z.string().max(8192).optional(),
    inputSchema: z.record(z.unknown()).optional(),
    annotations: z.object({ readOnlyHint: z.boolean().optional(), destructiveHint: z.unknown(), title: z.string().max(200).optional() }).passthrough().optional(),
    _meta: z.record(z.unknown()).optional(),
  })
  .passthrough();

const UiMeta = z
  .object({
    resourceUri: z.string().optional(),
    visibility: z.array(z.string()).optional(),
  })
  .passthrough();

export function appUriFromMeta(meta: Record<string, unknown> | undefined): string | undefined {
  if (!meta) return undefined;
  const ui = UiMeta.safeParse(meta["ui"]);
  const uri = (ui.success ? ui.data.resourceUri : undefined) ?? (typeof meta["ui/resourceUri"] === "string" ? meta["ui/resourceUri"] : undefined);
  return uri && uri.startsWith("ui://") ? uri : undefined;
}

export function parseTools(raw: unknown[]): ConnectorTool[] {
  const out: ConnectorTool[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    const t = RawTool.safeParse(r);
    if (!t.success || seen.has(t.data.name)) continue;
    seen.add(t.data.name);
    const ui = UiMeta.safeParse(t.data._meta?.["ui"]);
    const visibility = ui.success ? ui.data.visibility : undefined;
    const schema = t.data.inputSchema && t.data.inputSchema["type"] === "object" ? t.data.inputSchema : { type: "object", properties: {} };
    const appUri = appUriFromMeta(t.data._meta);
    const title = t.data.title ?? t.data.annotations?.title;
    const step = StepMark.safeParse(t.data._meta?.["engine"]).data?.step;
    out.push({
      name: t.data.name,
      ...(title !== undefined ? { title } : {}),
      ...(t.data.description !== undefined ? { description: t.data.description } : {}),
      inputSchema: schema,
      readOnly: t.data.annotations?.readOnlyHint === true,
      ...(t.data.annotations?.destructiveHint === true ? { destructive: true as const } : {}),
      ...(appUri ? { appUri } : {}),
      modelVisible: visibility === undefined || visibility.includes("model"),
      ...(visibility?.length === 0 ? { hidden: true as const } : {}),
      ...(isConversationOnly(t.data._meta?.["engine"]) ? { conversationOnly: true as const } : {}),
      ...(step ? { step } : {}),
    });
  }
  return out;
}

export function effectivePolicy(record: ConnectorRecord, tool: ConnectorTool): Policy {
  if (tool.hidden) return "ask";
  return chosenPolicy(record, tool.name) ?? (tool.readOnly && !tool.destructive ? "auto" : "ask");
}
