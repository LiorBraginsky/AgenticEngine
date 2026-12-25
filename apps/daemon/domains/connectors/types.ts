import type { ConnectorToolView, ConnectorView as ConnectorViewReply } from "@agentic/contracts";
import { CONNECTOR_ID_RE } from "@agentic/protocol";
import { z } from "zod4";
import { maxUnits, zod3Record } from "./zod3-compat.js";

export { CONNECTOR_ID_RE };

export const Policy = z.enum(["auto", "ask", "off"]);
export type Policy = z.infer<typeof Policy>;

export const SecretRef = z.object({ $secret: z.string().min(1).check(maxUnits(256)) }).strict();
export type SecretRef = z.infer<typeof SecretRef>;

const SecretOrString = z.union([SecretRef, z.string()]);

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

const ConversationOnly = z.object({ conversationOnly: z.literal(true) }).passthrough();
export const isConversationOnly = (engineMeta: unknown): boolean => ConversationOnly.safeParse(engineMeta).success;

export function chosenPolicy(record: ConnectorRecord, toolName: string): Policy | undefined {
  return Object.hasOwn(record.tools, toolName) ? record.tools[toolName] : undefined;
}

export const ConnectorsFile = z.object({
  version: z.literal(1),
  connectors: z.array(ConnectorRecord),
});
export type ConnectorsFile = z.infer<typeof ConnectorsFile>;

export const NON_SECRET_ENV = new Set(["PATH", "NODE_ENV", "LOG_LEVEL", "HOME"]);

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
export type ConnectorChange = PatchConnectorBody & { default_tools?: string[] | undefined };

export type ConnectorStatus = "disabled" | "idle" | "connecting" | "ready" | "error" | "needs_auth";

export type ConnectorErrorKind = "not_installed" | "missing_secret" | "auth" | "key_rejected" | "timeout" | "network" | "closed" | "server";

export type { ConnectorToolView };

export interface ConnectorView extends Omit<ConnectorViewReply, "error_kind"> {
  error_kind?: ConnectorErrorKind;
}
