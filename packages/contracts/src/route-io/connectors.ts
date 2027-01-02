import { z } from "zod";

export const Policy = z.enum(["auto", "ask", "off"]);
export type Policy = z.infer<typeof Policy>;

export const ConnectorToolView = z.object({
  name: z.string(),
  title: z.string().optional(),
  description: z.string().optional(),
  policy: Policy,
  read_only: z.boolean(),
  has_app: z.boolean(),
});
export type ConnectorToolView = z.infer<typeof ConnectorToolView>;

export const TransportView = z.discriminatedUnion("type", [
  z.object({ type: z.literal("stdio"), command: z.string(), args: z.array(z.string()) }),
  z.object({ type: z.literal("http"), url: z.string() }),
]);
export type TransportView = z.infer<typeof TransportView>;

export const ConnectorStatus = z.enum(["disabled", "idle", "connecting", "ready", "error", "needs_auth"]);
export type ConnectorStatus = z.infer<typeof ConnectorStatus>;

export const ConnectorLogo = z.object({
  path: z.string().regex(/^[MmZzLlHhVvCcSsQqTtAaEe0-9 ,.+-]{1,8000}$/),
  color: z.string().regex(/^#[0-9a-f]{6}$/).optional(),
  line: z.literal(true).optional(),
});
export type ConnectorLogo = z.infer<typeof ConnectorLogo>;

export const ConnectorOrigin = z.object({
  id: z.string(),
  description: z.string(),
  logo: ConnectorLogo.optional(),
  place: z.string().optional(),
});
export type ConnectorOrigin = z.infer<typeof ConnectorOrigin>;

export const ConnectorView = z.object({
  id: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  source: z.enum(["manual", "claude-desktop"]),
  status: ConnectorStatus,
  error: z.string().optional(),
  error_kind: z.string().max(64).optional(),
  checked_at: z.number().optional(),
  transport: TransportView,
  tools: z.array(ConnectorToolView),
  default_tools: z.array(z.string()).optional(),
  origin: ConnectorOrigin.optional(),
});
export type ConnectorView = z.infer<typeof ConnectorView>;

export const ImportCandidate = z.object({
  name: z.string(),
  id: z.string(),
  transport: TransportView,
  secret_keys: z.array(z.string()),
  exists: z.boolean(),
});
export type ImportCandidate = z.infer<typeof ImportCandidate>;

export const CatalogEntryView = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  short: z.string().optional(),
  says: z.array(z.string()).optional(),
  logo: ConnectorLogo.optional(),
  category: z.string(),
  transport: TransportView,
  params: z.array(z.object({ name: z.string(), label: z.string(), kind: z.literal("directory"), help: z.string().optional() })),
  auth: z.discriminatedUnion("type", [
    z.object({ type: z.literal("none") }),
    z.object({ type: z.literal("oauth") }),
    z.object({
      type: z.literal("api-key"),
      secrets: z.array(z.object({ name: z.string(), label: z.string(), optional: z.boolean(), help_url: z.string().optional() })),
    }),
  ]),
  docs_url: z.string(),
  added_id: z.string().nullable(),
});
export type CatalogEntryView = z.infer<typeof CatalogEntryView>;
export const CatalogReply = z.object({ catalog: z.array(CatalogEntryView) });

export const ConnectorListReply = z.object({ connectors: z.array(ConnectorView) });
export const ConnectorReply = z.object({ connector: ConnectorView });
export const ImportPreviewReply = z.object({ candidates: z.array(ImportCandidate) });
export const ImportReply = z.object({ imported: z.array(z.string()), skipped: z.array(z.string()) });
export const OAuthStartReply = z.object({ authorization_url: z.string() });
export const AppCallReply = z.object({ result: z.unknown() });
export const ConnectorErrorBody = z.object({ error: z.string(), message: z.string().optional() });

export type NewConnector =
  | { name: string; transport: { type: "stdio"; command: string; args?: string[] } }
  | { name: string; transport: { type: "http"; url: string } };
export interface ConnectorPatch { enabled?: boolean; tools?: Record<string, Policy>; default_tools?: string[] }
export interface AppCallRequest { connector_id: string; tool_name: string; arguments: Record<string, unknown> }
export interface CatalogAddRequest { params?: Record<string, string>; secrets?: Record<string, string> }
export type ImportRequest = { confirm: false } | { confirm: true; names: string[] };
export interface OpenLinkRequest { url: string }

export const APP_CALL_TIMEOUT_MS = 50_000;
export const OAUTH_START_TIMEOUT_MS = 25_000;
export const CATALOG_ADD_TIMEOUT_MS = 30_000;
export const CHECK_TIMEOUT_MS = 25_000;
export const CONNECTORS_TIMEOUT_MS = 8000;
