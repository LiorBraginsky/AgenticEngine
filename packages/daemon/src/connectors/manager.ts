/**
 * ConnectorManager — the MCP client side (Phase 3a spec D2).
 *
 * - stdio: spawned with an argument array (the SDK uses cross-spawn with shell:false), env =
 *   minimal base (PATH, HOME, TMPDIR, LANG) + the connector's resolved env. stderr is drained
 *   and only echoed when AGENTIC_CONNECTOR_DEBUG=1.
 * - http: https:// any host, or http:// loopback IP literals (parseBaseUrl, same rule as S2).
 *   Streamable HTTP first; on 404/405 at initialize, legacy SSE.
 * - Lazy: a connector connects on first use; the tool list is cached and refreshed on
 *   notifications/tools/list_changed. Connect timeout 15 s, call timeout 30 s.
 * - A failing connector is marked `error` (short reason) and skipped; it never fails a turn.
 * - Children are killed on disable, remove and daemon stop (closeAll()).
 */
import {
  Client,
  SSEClientTransport,
  SdkHttpError,
  StreamableHTTPClientTransport,
  UnauthorizedError,
  auth,
  type Transport,
} from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { z } from "zod";
import { parseBaseUrl } from "../models/config.js";
import { ConnectorOAuthProvider, OAUTH_CALLBACK_PATH, PendingOAuthFlows, backgroundAuthProvider } from "./oauth.js";
import type { ConnectorToolPort, ConnectorToolSet } from "./connector-plane.js";
import type { ConnectorStore } from "./store.js";
import type { ConnectorRecord, ConnectorStatus, ConnectorToolView, ConnectorView, Policy } from "./types.js";

export const CONNECT_TIMEOUT_MS = 15_000;
export const CALL_TIMEOUT_MS = 30_000;
/** A connector that failed is not retried for this long (so a dead server does not slow every turn). */
export const RETRY_BACKOFF_MS = 30_000;

const BASE_ENV_KEYS = ["PATH", "HOME", "TMPDIR", "LANG"] as const;

/** One tool as the Engine sees it (parsed from the server's tools/list; untrusted input). */
export interface ConnectorTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
  /** `ui://` resource of the tool's MCP App, if it declares one. */
  appUri?: string;
  /** False when the tool is declared app-only (`_meta.ui.visibility` without "model"). */
  modelVisible: boolean;
}

const RawTool = z
  .object({
    name: z.string().min(1).max(128),
    title: z.string().max(200).optional(),
    description: z.string().max(8192).optional(),
    inputSchema: z.record(z.unknown()).optional(),
    annotations: z.object({ readOnlyHint: z.boolean().optional(), title: z.string().max(200).optional() }).passthrough().optional(),
    _meta: z.record(z.unknown()).optional(),
  })
  .passthrough();

const UiMeta = z
  .object({
    resourceUri: z.string().optional(),
    visibility: z.array(z.string()).optional(),
  })
  .passthrough();

/** `_meta.ui.resourceUri`, or the legacy flat key `_meta["ui/resourceUri"]`. */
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
    out.push({
      name: t.data.name,
      ...(title !== undefined ? { title } : {}),
      ...(t.data.description !== undefined ? { description: t.data.description } : {}),
      inputSchema: schema,
      readOnly: t.data.annotations?.readOnlyHint === true,
      ...(appUri ? { appUri } : {}),
      modelVisible: visibility === undefined || visibility.includes("model"),
    });
  }
  return out;
}

/** D5: `auto` when the server marks the tool read-only, else `ask`; the user's override wins. */
export function effectivePolicy(record: ConnectorRecord, tool: ConnectorTool): Policy {
  return record.tools[tool.name] ?? (tool.readOnly ? "auto" : "ask");
}

interface Runtime {
  status: Exclude<ConnectorStatus, "disabled">;
  error?: string;
  client?: Client;
  transport?: Transport;
  tools?: ConnectorTool[];
  connecting?: Promise<boolean>;
  failedAt?: number;
}

export interface ConnectorManagerOpts {
  store: ConnectorStore;
  /** Bound daemon port, read lazily (port 0 resolves after Bun.serve). */
  port: () => number;
  connectTimeoutMs?: number;
  callTimeoutMs?: number;
  now?: () => number;
  /** HTTP seam for tests. */
  fetch?: typeof globalThis.fetch;
}

/** One-line, ≤ 200-char reason for logs and refusals (never a stack). */
export function shortReason(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.replace(/\s+/g, " ").slice(0, 200) || "connection failed";
}

function isAuthError(err: unknown): boolean {
  if (err instanceof UnauthorizedError) return true;
  return err instanceof SdkHttpError && err.status === 401;
}

async function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms / 1000}s`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export class ConnectorManager implements ConnectorToolPort {
  private readonly store: ConnectorStore;
  private readonly runtimes = new Map<string, Runtime>();
  private readonly connectTimeout: number;
  private readonly callTimeout: number;
  private readonly now: () => number;
  private readonly fetchFn: typeof globalThis.fetch | undefined;
  private readonly port: () => number;
  readonly pendingOAuth: PendingOAuthFlows;
  private closed = false;

  constructor(opts: ConnectorManagerOpts) {
    this.store = opts.store;
    this.port = opts.port;
    this.connectTimeout = opts.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
    this.callTimeout = opts.callTimeoutMs ?? CALL_TIMEOUT_MS;
    this.now = opts.now ?? Date.now;
    this.fetchFn = opts.fetch;
    this.pendingOAuth = new PendingOAuthFlows(this.now);
  }

  get redirectUrl(): string {
    return `http://127.0.0.1:${this.port()}${OAUTH_CALLBACK_PATH}`;
  }

  // ── Views ────────────────────────────────────────────────────────────────

  status(id: string): { status: ConnectorStatus; error?: string } {
    const rec = this.store.get(id);
    if (!rec || !rec.enabled) return { status: "disabled" };
    const rt = this.runtimes.get(id);
    if (!rt) return { status: "idle" };
    return rt.error ? { status: rt.status, error: rt.error } : { status: rt.status };
  }

  /** pid of a connected stdio child (diagnostics and tests); null otherwise. */
  childPid(id: string): number | null {
    const t = this.runtimes.get(id)?.transport;
    return t instanceof StdioClientTransport ? t.pid : null;
  }

  cachedTools(id: string): ConnectorTool[] | undefined {
    return this.runtimes.get(id)?.tools;
  }

  view(rec: ConnectorRecord): ConnectorView {
    const tools: ConnectorToolView[] = (this.cachedTools(rec.id) ?? []).map((t) => ({
      name: t.name,
      ...(t.title !== undefined ? { title: t.title } : {}),
      ...(t.description !== undefined ? { description: t.description } : {}),
      policy: effectivePolicy(rec, t),
      read_only: t.readOnly,
      has_app: t.appUri !== undefined,
    }));
    const t = rec.transport;
    return {
      id: rec.id,
      name: rec.name,
      enabled: rec.enabled,
      source: rec.source,
      ...this.status(rec.id),
      transport: t.type === "stdio" ? { type: "stdio", command: t.command, args: t.args } : { type: "http", url: t.url },
      tools,
    };
  }

  // ── Lifecycle ────────────────────────────────────────────────────────────

  /** Background connect (used after enable and on list); never throws. */
  kick(id: string): void {
    void this.ensureConnected(id);
  }

  /** Connect if needed. Resolves true when the connector is ready. Never throws. */
  async ensureConnected(id: string): Promise<boolean> {
    if (this.closed) return false;
    const rec = this.store.get(id);
    if (!rec || !rec.enabled) return false;
    let rt = this.runtimes.get(id);
    if (rt?.status === "ready" && rt.client) return true;
    if (rt?.connecting) return rt.connecting;
    if (rt?.failedAt !== undefined && this.now() - rt.failedAt < RETRY_BACKOFF_MS) return false;
    rt = { status: "connecting" };
    this.runtimes.set(id, rt);
    const mine = rt;
    mine.connecting = this.connect(rec, mine).finally(() => {
      delete mine.connecting;
    });
    return mine.connecting;
  }

  private async connect(rec: ConnectorRecord, rt: Runtime): Promise<boolean> {
    const fail = (status: "error" | "needs_auth", error: string): false => {
      rt.status = status;
      rt.error = error;
      rt.failedAt = this.now();
      delete rt.client;
      delete rt.transport;
      return false;
    };
    try {
      const connected = rec.transport.type === "stdio" ? await this.connectStdio(rec, rt) : await this.connectHttp(rec, rt);
      if (!connected) return false;
      const { client, transport } = connected;
      if (this.runtimes.get(rec.id) !== rt || this.closed) {
        await client.close().catch(() => {});
        return false;
      }
      const list = await client.listTools(undefined, { timeout: this.connectTimeout });
      rt.client = client;
      rt.transport = transport;
      rt.tools = parseTools(list.tools);
      rt.status = "ready";
      delete rt.error;
      delete rt.failedAt;
      client.onclose = () => {
        if (this.runtimes.get(rec.id) === rt && rt.client === client) {
          // No backoff: a closed connection may reconnect on the next turn.
          rt.status = "error";
          rt.error = "connection closed";
          delete rt.client;
          delete rt.transport;
        }
      };
      return true;
    } catch (err: unknown) {
      if (isAuthError(err)) {
        this.store.setOAuth(rec.id, true);
        return fail("needs_auth", "sign-in required");
      }
      console.error(`[connectors] ${rec.id} connect failed:`, shortReason(err));
      return fail("error", shortReason(err));
    }
  }

  private newClient(rt: Runtime): Client {
    return new Client(
      { name: "agentic-engine", version: "0.0.0" },
      {
        listChanged: {
          tools: {
            onChanged: (error, tools) => {
              if (!error && tools) rt.tools = parseTools(tools);
            },
          },
        },
      },
    );
  }

  private async connectStdio(rec: ConnectorRecord, rt: Runtime): Promise<{ client: Client; transport: Transport } | false> {
    if (rec.transport.type !== "stdio") return false;
    const resolved = this.store.resolveValues(rec.transport.env);
    if (!resolved.ok) {
      rt.status = "error";
      rt.error = `missing secret ${resolved.missing}`;
      rt.failedAt = this.now();
      return false;
    }
    const env: Record<string, string> = {};
    for (const k of BASE_ENV_KEYS) {
      const v = process.env[k];
      if (v !== undefined) env[k] = v;
    }
    Object.assign(env, resolved.values);
    const transport = new StdioClientTransport({
      command: rec.transport.command,
      args: rec.transport.args,
      env,
      ...(rec.transport.cwd ? { cwd: rec.transport.cwd } : {}),
      stderr: "pipe",
    });
    transport.stderr?.on("data", (chunk: Buffer | string) => {
      if (process.env["AGENTIC_CONNECTOR_DEBUG"] === "1") {
        console.error(`[connector:${rec.id}:stderr]`, String(chunk).slice(0, 2000));
      }
    });
    const client = this.newClient(rt);
    try {
      await withTimeout(client.connect(transport, { timeout: this.connectTimeout }), this.connectTimeout, "connect");
    } catch (err) {
      await transport.close().catch(() => {});
      throw err;
    }
    return { client, transport };
  }

  private async connectHttp(rec: ConnectorRecord, rt: Runtime): Promise<{ client: Client; transport: Transport } | false> {
    if (rec.transport.type !== "http") return false;
    const url = parseBaseUrl(rec.transport.url);
    if (!url.ok) throw new Error(`url ${url.detail}`);
    const headers = this.store.resolveValues(rec.transport.headers);
    if (!headers.ok) {
      rt.status = "error";
      rt.error = `missing secret ${headers.missing}`;
      rt.failedAt = this.now();
      return false;
    }
    const oauth = new ConnectorOAuthProvider(rec.id, this.store.secretStore, this.redirectUrl);
    const common = {
      authProvider: backgroundAuthProvider(oauth, this.fetchFn),
      requestInit: { headers: headers.values },
      ...(this.fetchFn ? { fetch: this.fetchFn } : {}),
    };
    const attempt = async (transport: Transport): Promise<Client> => {
      const client = this.newClient(rt);
      try {
        await withTimeout(client.connect(transport, { timeout: this.connectTimeout }), this.connectTimeout, "connect");
        return client;
      } catch (err) {
        await transport.close().catch(() => {});
        throw err;
      }
    };
    const target = new URL(url.value.url);
    try {
      const transport = new StreamableHTTPClientTransport(target, common);
      return { client: await attempt(transport), transport };
    } catch (err: unknown) {
      if (!(err instanceof SdkHttpError) || (err.status !== 404 && err.status !== 405)) throw err;
      const transport = new SSEClientTransport(target, common);
      return { client: await attempt(transport), transport };
    }
  }

  /** Close the connector's client (kills a stdio child). Safe to call when not connected. */
  async disconnect(id: string): Promise<void> {
    const rt = this.runtimes.get(id);
    this.runtimes.delete(id);
    if (!rt) return;
    const client = rt.client;
    delete rt.client;
    if (client) await client.close().catch(() => {});
    else if (rt.transport) await rt.transport.close().catch(() => {});
  }

  /** Daemon stop: close every client; no connector connects afterwards. */
  async closeAll(): Promise<void> {
    this.closed = true;
    const pending = [...this.runtimes.values()].map((rt) => rt.connecting).filter((p): p is Promise<boolean> => p !== undefined);
    await Promise.allSettled(pending);
    await Promise.allSettled([...this.runtimes.keys()].map((id) => this.disconnect(id)));
  }

  // ── Use ──────────────────────────────────────────────────────────────────

  /** Enabled connectors with their tools, connecting lazily; failing ones are skipped. */
  async enabledTools(): Promise<Array<{ record: ConnectorRecord; tools: ConnectorTool[] }>> {
    const enabled = this.store.list().filter((c) => c.enabled);
    const ready = await Promise.all(enabled.map((c) => this.ensureConnected(c.id)));
    return enabled.flatMap((record, i) => (ready[i] ? [{ record, tools: this.cachedTools(record.id) ?? [] }] : []));
  }

  hasEnabledConnectors(): boolean {
    return !this.closed && this.store.hasEnabled();
  }

  async listTools(): Promise<ConnectorToolSet[]> {
    const sets = await this.enabledTools();
    return sets.map(({ record, tools }) => ({
      connectorId: record.id,
      connectorName: record.name,
      tools: tools.map((t) => ({ ...t, policy: effectivePolicy(record, t) })),
    }));
  }

  /** Calls a tool. Throws on transport/protocol failure (callers map it to a typed result). */
  async callTool(id: string, name: string, args: Record<string, unknown>): Promise<unknown> {
    if (!(await this.ensureConnected(id))) throw new Error(this.status(id).error ?? "connector not available");
    const client = this.runtimes.get(id)?.client;
    if (!client) throw new Error("connector not available");
    return client.callTool({ name, arguments: args }, { timeout: this.callTimeout });
  }

  async readResource(id: string, uri: string): Promise<unknown> {
    if (!(await this.ensureConnected(id))) throw new Error(this.status(id).error ?? "connector not available");
    const client = this.runtimes.get(id)?.client;
    if (!client) throw new Error("connector not available");
    return client.readResource({ uri }, { timeout: this.callTimeout });
  }

  // ── OAuth (D2) ───────────────────────────────────────────────────────────

  async startOAuth(
    id: string,
  ): Promise<{ ok: true; authorization_url: string } | { ok: false; error: "not_found" | "not_oauth" | "already_authorized" | "failed" }> {
    const rec = this.store.get(id);
    if (!rec) return { ok: false, error: "not_found" };
    if (rec.transport.type !== "http") return { ok: false, error: "not_oauth" };
    const state = crypto.randomUUID();
    const provider = new ConnectorOAuthProvider(id, this.store.secretStore, this.redirectUrl, state);
    try {
      const result = await withTimeout(
        auth(provider, { serverUrl: rec.transport.url, ...(this.fetchFn ? { fetchFn: this.fetchFn } : {}) }),
        this.connectTimeout,
        "authorization discovery",
      );
      if (result === "AUTHORIZED") {
        await this.disconnect(id);
        return { ok: false, error: "already_authorized" };
      }
      const url = provider.authorizationUrl;
      if (!url || (url.protocol !== "https:" && !(url.protocol === "http:" && parseBaseUrl(url.origin).ok))) {
        return { ok: false, error: "failed" };
      }
      this.pendingOAuth.add(state, { connectorId: id, provider, serverUrl: rec.transport.url });
      return { ok: true, authorization_url: url.href };
    } catch (err: unknown) {
      console.error(`[connectors] ${id} oauth start failed:`, shortReason(err));
      return { ok: false, error: "failed" };
    }
  }

  /** Callback: one-time state → exchange the code; tokens land in the Keychain. */
  async finishOAuth(state: string, code: string, iss?: string): Promise<boolean> {
    const flow = this.pendingOAuth.take(state);
    if (!flow) return false;
    try {
      const result = await withTimeout(
        auth(flow.provider, {
          serverUrl: flow.serverUrl,
          authorizationCode: code,
          ...(iss ? { iss } : {}),
          ...(this.fetchFn ? { fetchFn: this.fetchFn } : {}),
        }),
        this.connectTimeout,
        "token exchange",
      );
      if (result !== "AUTHORIZED") return false;
      this.store.setOAuth(flow.connectorId, true);
      await this.disconnect(flow.connectorId); // reconnect with the new token on next use
      return true;
    } catch (err: unknown) {
      console.error(`[connectors] ${flow.connectorId} oauth callback failed:`, shortReason(err));
      return false;
    }
  }
}
