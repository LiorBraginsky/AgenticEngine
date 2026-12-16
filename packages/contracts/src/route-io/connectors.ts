/**
 * What the connectors routes take and answer (client side). The reply schemas are exactly what
 * the overlay's connectors client checks today; the daemon keeps its own declarations.
 */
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

export const ConnectorView = z.object({
  id: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  source: z.enum(["manual", "claude-desktop"]),
  status: ConnectorStatus,
  error: z.string().optional(),
  /** Why it failed (daemon ConnectorErrorKind). Unknown future kinds are kept as text, shown generically. */
  error_kind: z.string().max(64).optional(),
  /** When the daemon last finished a connect attempt (ms since epoch). */
  checked_at: z.number().optional(),
  transport: TransportView,
  tools: z.array(ConnectorToolView),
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

/** One curated catalog entry (GET /connectors/catalog). Secret VALUES never travel back. */
export const CatalogEntryView = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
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
/** The body of a refusal (4xx / 502) from a connectors route. */
export const ConnectorErrorBody = z.object({ error: z.string(), message: z.string().optional() });

/** Request bodies (what the overlay sends; the daemon re-validates). */
export type NewConnector =
  | { name: string; transport: { type: "stdio"; command: string; args?: string[] } }
  | { name: string; transport: { type: "http"; url: string } };
export interface ConnectorPatch { enabled?: boolean; tools?: Record<string, Policy> }
export interface AppCallRequest { connector_id: string; tool_name: string; arguments: Record<string, unknown> }
/** Values the user typed for a catalog entry: placeholder params and secrets, by name. */
export interface CatalogAddRequest { params?: Record<string, string>; secrets?: Record<string, string> }
/** POST /connectors/import/claude-desktop: a preview (`confirm: false`) or the import of `names`. */
export type ImportRequest = { confirm: false } | { confirm: true; names: string[] };
export interface OpenLinkRequest { url: string }

/**
 * Client timeouts for the slow routes must EXCEED the daemon's worst case for that route, or the
 * overlay reports "unreachable" for a call that is still running and then succeeds.
 *  - apps/call: the daemon bounds connect + call by APP_CALL_DEADLINE_MS = 45 s
 *    (apps/daemon/domains/connectors/manager.ts; connect 15 s + call 30 s) → 50 s here.
 *  - oauth/start: authorization discovery is bounded by OAUTH_START_DEADLINE_MS = 15 s
 *    (the connect timeout) → 25 s here.
 *  - :id/check: the daemon replies within CHECK_DEADLINE_MS = 20 s (a slower connect keeps
 *    going and the reply says "connecting") → 25 s here.
 *  - catalog/:id/add: writes each API key to the macOS Keychain, which may show a system prompt
 *    the user has to answer → 30 s here (not the quick-route default).
 * The route timeout wins over the client's default for the quick routes (CONNECTORS_TIMEOUT_MS).
 */
export const APP_CALL_TIMEOUT_MS = 50_000;
export const OAUTH_START_TIMEOUT_MS = 25_000;
export const CATALOG_ADD_TIMEOUT_MS = 30_000;
/** POST /connectors/:id/check: the daemon answers within CHECK_DEADLINE_MS = 20 s → 25 s here. */
export const CHECK_TIMEOUT_MS = 25_000;
/** The quick connectors routes. */
export const CONNECTORS_TIMEOUT_MS = 8000;
