/**
 * Test-only copy of the connector schemas as they were on zod 3, before types.ts moved to zod 4
 * (types.ts at 1f0fefb, doc comments and the view types dropped). It is the parity oracle for
 * types-zod4-parity.test.ts: never edit it to make that test pass.
 */
import { CONNECTOR_ID_RE } from "@agentic/protocol";
import { z } from "zod";

export { CONNECTOR_ID_RE };

export const Policy = z.enum(["auto", "ask", "off"]);
export type Policy = z.infer<typeof Policy>;

export const SecretRef = z.object({ $secret: z.string().min(1).max(256) }).strict();
export type SecretRef = z.infer<typeof SecretRef>;

const SecretOrString = z.union([SecretRef, z.string()]);

export const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
export const HEADER_NAME_RE = /^[A-Za-z0-9-]{1,128}$/;

export const StdioTransport = z.object({
  type: z.literal("stdio"),
  command: z.string().min(1).max(4096),
  args: z.array(z.string().max(4096)).max(256),
  env: z.record(z.string().regex(ENV_NAME_RE), SecretOrString),
  cwd: z.string().max(4096).optional(),
});

export const HttpTransport = z.object({
  type: z.literal("http"),
  url: z.string().min(1).max(4096),
  headers: z.record(z.string().regex(HEADER_NAME_RE), SecretOrString),
  oauth: z.boolean().optional(),
});

export const ConnectorRecord = z.object({
  id: z.string().regex(CONNECTOR_ID_RE),
  name: z.string().min(1).max(100),
  enabled: z.boolean(),
  source: z.enum(["manual", "claude-desktop"]),
  transport: z.discriminatedUnion("type", [StdioTransport, HttpTransport]),
  tools: z.record(z.string().min(1).max(128), Policy),
});
export type ConnectorRecord = z.infer<typeof ConnectorRecord>;

export const ConnectorsFile = z.object({
  version: z.literal(1),
  connectors: z.array(ConnectorRecord),
});
export type ConnectorsFile = z.infer<typeof ConnectorsFile>;

export const NON_SECRET_ENV = new Set(["PATH", "NODE_ENV", "LOG_LEVEL", "HOME"]);

export const AddConnectorBody = z.object({
  name: z.string().trim().min(1).max(100),
  transport: z.discriminatedUnion("type", [
    z.object({
      type: z.literal("stdio"),
      command: z.string().min(1).max(4096),
      args: z.array(z.string().max(4096)).max(256).optional(),
      env: z.record(z.string().regex(ENV_NAME_RE), z.string().max(16384)).optional(),
    }),
    z.object({
      type: z.literal("http"),
      url: z.string().min(1).max(4096),
      headers: z.record(z.string().regex(HEADER_NAME_RE), z.string().max(16384)).optional(),
    }),
  ]),
});
export type AddConnectorBody = z.infer<typeof AddConnectorBody>;

export const PatchConnectorBody = z.object({
  enabled: z.boolean().optional(),
  tools: z.record(z.string().min(1).max(128), Policy).optional(),
});
export type PatchConnectorBody = z.infer<typeof PatchConnectorBody>;
