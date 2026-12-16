/**
 * Connector types (Phase 3a spec D1, D5, D6). The on-disk schema and the HTTP views.
 * Everything read from disk or HTTP is parsed with these zod schemas before use.
 */
import { CONNECTOR_ID_RE } from "@agentic/protocol";
import { z } from "zod4";
import { maxUnits, zod3Record } from "./zod3-compat.js";

/** The wire contract's connector-id rule (show_app `connector_id`), re-exported for the daemon. */
export { CONNECTOR_ID_RE };

export const Policy = z.enum(["auto", "ask", "off"]);
export type Policy = z.infer<typeof Policy>;

/** Keychain account reference; the value lives under service "agentic-engine". */
export const SecretRef = z.object({ $secret: z.string().min(1).check(maxUnits(256)) }).strict();
export type SecretRef = z.infer<typeof SecretRef>;

const SecretOrString = z.union([SecretRef, z.string()]);

/** Env names and header names travel inside Keychain account names: keep them to safe characters. */
export const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
export const HEADER_NAME_RE = /^[A-Za-z0-9-]{1,128}$/;

export const StdioTransport = z.object({
  type: z.literal("stdio"),
  command: z.string().min(1).check(maxUnits(4096)),
  args: z.array(z.string().check(maxUnits(4096))).max(256),
  env: zod3Record(z.string().regex(ENV_NAME_RE), SecretOrString),
  cwd: z.string().check(maxUnits(4096)).optional(),
});

export const HttpTransport = z.object({
  type: z.literal("http"),
  url: z.string().min(1).check(maxUnits(4096)),
  headers: zod3Record(z.string().regex(HEADER_NAME_RE), SecretOrString),
  oauth: z.boolean().optional(),
});

export const ConnectorRecord = z.object({
  id: z.string().regex(CONNECTOR_ID_RE),
  name: z.string().min(1).check(maxUnits(100)),
  enabled: z.boolean(),
  source: z.enum(["manual", "claude-desktop"]),
  transport: z.discriminatedUnion("type", [StdioTransport, HttpTransport]),
  tools: zod3Record(z.string().min(1).check(maxUnits(128)), Policy),
});
export type ConnectorRecord = z.infer<typeof ConnectorRecord>;

export const ConnectorsFile = z.object({
  version: z.literal(1),
  connectors: z.array(ConnectorRecord),
});
export type ConnectorsFile = z.infer<typeof ConnectorsFile>;

/** Env names that are not secrets and stay inline in connectors.json (D1). */
export const NON_SECRET_ENV = new Set(["PATH", "NODE_ENV", "LOG_LEVEL", "HOME"]);

// ── HTTP input bodies (D6) ────────────────────────────────────────────────

export const AddConnectorBody = z.object({
  name: z.string().trim().min(1).check(maxUnits(100)),
  transport: z.discriminatedUnion("type", [
    z.object({
      type: z.literal("stdio"),
      command: z.string().min(1).check(maxUnits(4096)),
      args: z.array(z.string().check(maxUnits(4096))).max(256).optional(),
      env: zod3Record(z.string().regex(ENV_NAME_RE), z.string().check(maxUnits(16384))).optional(),
    }),
    z.object({
      type: z.literal("http"),
      url: z.string().min(1).check(maxUnits(4096)),
      headers: zod3Record(z.string().regex(HEADER_NAME_RE), z.string().check(maxUnits(16384))).optional(),
    }),
  ]),
});
export type AddConnectorBody = z.infer<typeof AddConnectorBody>;

export const PatchConnectorBody = z.object({
  enabled: z.boolean().optional(),
  tools: zod3Record(z.string().min(1).check(maxUnits(128)), Policy).optional(),
});
export type PatchConnectorBody = z.infer<typeof PatchConnectorBody>;

// ── Views (contract) ──────────────────────────────────────────────────────

export type ConnectorStatus = "disabled" | "idle" | "connecting" | "ready" | "error" | "needs_auth";

/**
 * Why a connector is in `error` / `needs_auth`, so the Settings panel can say what to do:
 *   not_installed  the command could not be started (npx / uvx / the binary is not on PATH)
 *   missing_secret a key or token the connector needs is not in the Keychain
 *   auth           the server wants a sign-in (or the saved one was rejected)
 *   key_rejected   the server refused the key or token the user gave (a header such as Authorization)
 *   timeout        no answer within the connect timeout
 *   network        the server could not be reached (DNS, refused, offline)
 *   closed         the server stopped (crashed or exited) after connecting
 *   server         anything else the server or protocol reported
 */
export type ConnectorErrorKind = "not_installed" | "missing_secret" | "auth" | "key_rejected" | "timeout" | "network" | "closed" | "server";

export interface ConnectorToolView {
  name: string;
  title?: string;
  description?: string;
  policy: Policy;
  read_only: boolean;
  has_app: boolean;
}

export interface ConnectorView {
  id: string;
  name: string;
  enabled: boolean;
  source: "manual" | "claude-desktop";
  status: ConnectorStatus;
  error?: string;
  error_kind?: ConnectorErrorKind;
  /** When the last connect attempt finished (ms since epoch), success or failure. */
  checked_at?: number;
  transport: { type: "stdio"; command: string; args: string[] } | { type: "http"; url: string };
  tools: ConnectorToolView[];
}
