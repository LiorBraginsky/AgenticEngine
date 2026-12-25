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
import { parseBaseUrl } from "../models/index.js";
import { ConnectorOAuthProvider, OAUTH_CALLBACK_PATH, PendingOAuthFlows, backgroundAuth, type RunningRefreshes } from "./oauth.js";
import { RemoteCalls, markFailed, markRefused, type Connection, type ReadyClient } from "./remote-calls.js";
import { oauthAccount } from "./secrets.js";
import { stdioEnv } from "./stdio-env.js";
import { background, CUT_MARK, hostEnv, KEY_BLOCK_BEGIN, KEY_BLOCK_END, MAX_LINE_CHARS, readAhead, redact } from "@agentic/kernel";
import { PendingApprovals, type PendingApproval } from "./approvals.js";
import type { ApprovalGatePort, ConnectorToolPort, ConnectorToolSet } from "./connector-plane.js";
import type { ConnectorStore } from "./store.js";
import { chosenPolicy, isConversationOnly, type ConnectorErrorKind, type ConnectorRecord, type ConnectorStatus, type ConnectorToolView, type ConnectorView, type Policy } from "./types.js";

const CONNECT_TIMEOUT_MS = 15_000;
export const CALL_TIMEOUT_MS = 30_000;
export const RETRY_BACKOFF_MS = 30_000;
export const TOOLS_DEADLINE_MS = 1_500;
export const APP_CALL_DEADLINE_MS = 45_000;
export const OAUTH_START_DEADLINE_MS = CONNECT_TIMEOUT_MS;

export interface ConnectorTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
  destructive?: true;
  appUri?: string;
  modelVisible: boolean;
  conversationOnly?: true;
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
    out.push({
      name: t.data.name,
      ...(title !== undefined ? { title } : {}),
      ...(t.data.description !== undefined ? { description: t.data.description } : {}),
      inputSchema: schema,
      readOnly: t.data.annotations?.readOnlyHint === true,
      ...(t.data.annotations?.destructiveHint === true ? { destructive: true as const } : {}),
      ...(appUri ? { appUri } : {}),
      modelVisible: visibility === undefined || visibility.includes("model"),
      ...(isConversationOnly(t.data._meta?.["engine"]) ? { conversationOnly: true as const } : {}),
    });
  }
  return out;
}

export function effectivePolicy(record: ConnectorRecord, tool: ConnectorTool): Policy {
  return chosenPolicy(record, tool.name) ?? (tool.readOnly && !tool.destructive ? "auto" : "ask");
}

export interface ConnectorCallOpts {
  timeoutMs?: number;
  signal?: AbortSignal;
}

export type CheckedCall =
  | { ok: true; result: unknown }
  | { ok: false; error: "not_found" | "not_allowed" | "call_failed" | "expired"; message: string };

interface Runtime extends Connection {
  tools?: ConnectorTool[];
  connecting?: Promise<boolean>;
}

export interface ConnectorManagerOpts {
  store: ConnectorStore;
  port: () => number;
  connectTimeoutMs?: number;
  callTimeoutMs?: number;
  toolsDeadlineMs?: number;
  now?: () => number;
  fetch?: typeof globalThis.fetch;
}

export function shortReason(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const text = redact(msg, 16_384, (r) => redact(r.replace(/\s+/g, " "), Infinity))
    .slice(0, 200)
    .trim();
  return text && text !== CUT_MARK.trim() ? text : "connection failed";
}

const STDERR_LINE_MAX = 2000;
const KEY_BLOCK_MAX_LINES = 400;

function lastMatch(text: string, re: RegExp): number {
  let last = -1;
  for (const m of text.matchAll(new RegExp(re.source, "g"))) last = m.index;
  return last;
}

export function stderrLines(log: (line: string) => void): { push(chunk: string | Uint8Array): void; flush(): void } {
  let buf = "";
  const utf8 = new TextDecoder();
  let skipLine = false;
  let keyBlockLines = 0;
  const opensKeyBlock = (text: string): boolean => {
    const begin = lastMatch(text, KEY_BLOCK_BEGIN);
    return begin >= 0 && begin > lastMatch(text, KEY_BLOCK_END);
  };
  let hidden = 0;
  const emit = (line: string): void => {
    if (keyBlockLines > 0) {
      hidden++;
      if (!KEY_BLOCK_END.test(line)) keyBlockLines--;
      else keyBlockLines = opensKeyBlock(line) ? KEY_BLOCK_MAX_LINES : 0;
      if (keyBlockLines === 0) {
        log(`[${hidden} lines after a key block marker not logged]`);
        hidden = 0;
      }
      return;
    }
    if (opensKeyBlock(line)) keyBlockLines = KEY_BLOCK_MAX_LINES;
    if (line.trim()) log(redact(line).slice(0, STDERR_LINE_MAX));
  };
  return {
    push(bytesOrText) {
      let chunk = typeof bytesOrText === "string" ? bytesOrText : utf8.decode(bytesOrText, { stream: true });
      if (skipLine) {
        const nl = chunk.indexOf("\n");
        if (opensKeyBlock(nl < 0 ? chunk : chunk.slice(0, nl))) keyBlockLines = KEY_BLOCK_MAX_LINES;
        if (nl < 0) return;
        chunk = chunk.slice(nl + 1);
        skipLine = false;
      }
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        emit(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
      }
      if (buf.length > MAX_LINE_CHARS + readAhead()) {
        emit(buf);
        buf = "";
        skipLine = true;
      }
    },
    flush() {
      if (buf) emit(buf);
      buf = "";
      if (hidden > 0) {
        log(`[${hidden} lines after a key block marker not logged]`);
        hidden = 0;
        keyBlockLines = 0;
      }
    },
  };
}

export const CREDENTIAL_HEADER_RE = /^(proxy-)?authorization$|^cookie$|api-?key|token|secret|auth/i;

export function classifyConnectError(err: unknown): ConnectorErrorKind {
  if (isAuthError(err)) return "auth";
  const code = typeof err === "object" && err !== null && "code" in err ? String((err as { code: unknown }).code) : "";
  const msg = err instanceof Error ? err.message : String(err);
  if (/^missing secret /.test(msg)) return "missing_secret";
  if (code === "ENOENT" || /\bENOENT\b|executable not found|command not found|no such file or directory/i.test(msg)) return "not_installed";
  if (code === "ETIMEDOUT" || /timed? ?out/i.test(msg)) return "timeout";
  if (
    ["ECONNREFUSED", "ENOTFOUND", "ECONNRESET", "EAI_AGAIN", "ConnectionRefused", "FailedToOpenSocket"].includes(code) ||
    /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|fetch failed|unable to connect|failed to open socket|network/i.test(msg)
  ) {
    return "network";
  }
  if (/connection closed/i.test(msg)) return "closed";
  return "server";
}

export function oauthStartFailure(err: unknown): { ok: false; error: "unsupported" | "failed"; message: string } {
  const msg = err instanceof Error ? err.message : String(err);
  const name = err instanceof Error ? err.name : "";
  if (/^Incompatible auth server/.test(msg) || /registration/i.test(name) || /client registration/i.test(msg)) {
    return {
      ok: false,
      error: "unsupported",
      message: "This server does not let apps sign in by themselves. Add it with an access token (an Authorization header) instead.",
    };
  }
  const kind = classifyConnectError(err);
  const message =
    kind === "network"
      ? "Could not reach the server's sign-in service. Check your connection and try again."
      : kind === "timeout"
        ? "The server's sign-in service did not answer in time. Try again."
        : "This server's sign-in could not be started.";
  return { ok: false, error: "failed", message };
}

function isAuthError(err: unknown): boolean {
  if (err instanceof UnauthorizedError) return true;
  return err instanceof SdkHttpError && err.status === 401;
}

function hasOwnKey(rec: ConnectorRecord | undefined): boolean {
  return rec?.transport.type === "http" && Object.keys(rec.transport.headers).some((h) => CREDENTIAL_HEADER_RE.test(h));
}

export async function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} timed out after ${Math.round(ms / 100) / 10}s`)), Math.max(0, ms));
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
  private readonly toolsDeadline: number;
  private readonly now: () => number;
  private readonly fetchFn: typeof globalThis.fetch | undefined;
  private readonly port: () => number;
  private readonly refreshes: RunningRefreshes = new Map();
  private readonly calls = new RemoteCalls<Runtime>({
    ready: (id, opts) => this.readyClient(id, opts),
    current: (id) => this.runtimes.get(id),
    drop: (id) => void this.runtimes.delete(id),
    instanceOf: (id) => this.store.instanceOf(id),
    isRefusal: isAuthError,
    hasOwnKey: (id) => hasOwnKey(this.store.get(id)),
    confirmTimeoutMs: () => this.connectTimeout,
    now: () => this.now(),
  });
  readonly pendingOAuth: PendingOAuthFlows;
  readonly approvals: ApprovalGatePort;
  private closed = false;

  constructor(opts: ConnectorManagerOpts) {
    this.store = opts.store;
    this.port = opts.port;
    this.connectTimeout = opts.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
    this.callTimeout = opts.callTimeoutMs ?? CALL_TIMEOUT_MS;
    this.toolsDeadline = opts.toolsDeadlineMs ?? TOOLS_DEADLINE_MS;
    this.now = opts.now ?? Date.now;
    this.fetchFn = opts.fetch;
    this.pendingOAuth = new PendingOAuthFlows(this.now);
    this.approvals = {
      pending: new PendingApprovals(this.now),
      run: (a: PendingApproval, deadlineMs: number) =>
        this.callChecked(a.connectorId, a.toolName, a.arguments, { allowAsk: true, deadlineMs, instance: a.connectorInstance ?? null }),
    };
  }

  get redirectUrl(): string {
    return `http://127.0.0.1:${this.port()}${OAUTH_CALLBACK_PATH}`;
  }

  status(id: string): { status: ConnectorStatus; error?: string } {
    const rec = this.store.get(id);
    if (!rec || !rec.enabled) return { status: "disabled" };
    const rt = this.runtimes.get(id);
    if (!rt) return { status: "idle" };
    return rt.error ? { status: rt.status, error: rt.error } : { status: rt.status };
  }

  health(id: string): Pick<ConnectorView, "status" | "error" | "error_kind" | "checked_at"> {
    const s = this.status(id);
    const rt = s.status === "disabled" || s.status === "idle" ? undefined : this.runtimes.get(id);
    return {
      ...s,
      ...(rt?.error !== undefined && rt.errorKind !== undefined ? { error_kind: rt.errorKind } : {}),
      ...(rt?.checkedAt !== undefined ? { checked_at: rt.checkedAt } : {}),
    };
  }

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
      ...this.health(rec.id),
      transport: t.type === "stdio" ? { type: "stdio", command: t.command, args: t.args } : { type: "http", url: t.url },
      tools,
      default_tools: tools.filter((t) => chosenPolicy(rec, t.name) === undefined).map((t) => t.name),
    };
  }

  async check(id: string): Promise<boolean> {
    const rec = this.store.get(id);
    if (!rec || !rec.enabled || this.closed) return false;
    const rt = this.runtimes.get(id);
    if (rt?.status === "ready" && rt.client) {
      const client = rt.client;
      const list = await client.listTools(undefined, { timeout: this.connectTimeout }).catch(() => undefined);
      if (list && this.runtimes.get(id) === rt && rt.client === client) {
        rt.tools = parseTools(list.tools);
        rt.checkedAt = this.now();
        return true;
      }
    }
    await this.disconnect(id, { keepOAuthFlows: true });
    return this.ensureConnected(id);
  }

  kick(id: string): void {
    background(this.ensureConnected(id), "connectors");
  }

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
    const fail = (status: "error", error: string, kind: ConnectorErrorKind): false => markFailed(rt, this.now(), status, error, kind);
    const superseded = () => this.runtimes.get(rec.id) !== rt || this.closed || this.store.get(rec.id)?.enabled !== true;
    const dropIfMine = () => {
      if (this.runtimes.get(rec.id) === rt) this.runtimes.delete(rec.id);
    };
    try {
      const client = rec.transport.type === "stdio" ? await this.connectStdio(rec, rt) : await this.connectHttp(rec, rt);
      if (superseded()) {
        await client.close().catch(() => {});
        dropIfMine();
        return false;
      }
      const list = await client.listTools(undefined, { timeout: this.connectTimeout });
      if (superseded()) {
        await client.close().catch(() => {});
        dropIfMine();
        return false;
      }
      rt.client = client;
      rt.tools = parseTools(list.tools);
      rt.status = "ready";
      delete rt.error;
      delete rt.errorKind;
      delete rt.failedAt;
      rt.checkedAt = this.now();
      client.onclose = () => {
        if (this.runtimes.get(rec.id) === rt && rt.client === client) {
          fail("error", "connection closed", "closed");
        }
      };
      return true;
    } catch (err: unknown) {
      await rt.transport?.close().catch(() => {});
      if (superseded()) {
        fail("error", "connection closed", "closed");
        dropIfMine();
        return false;
      }
      if (isAuthError(err)) {
        if (!hasOwnKey(rec)) this.store.setOAuth(rec.id, true);
        return markRefused(rt, this.now(), hasOwnKey(rec), err);
      }
      const reason = shortReason(err);
      console.error(`[connectors] ${rec.id} connect failed:`, reason);
      return fail("error", reason, classifyConnectError(err));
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

  private async connectClient(rt: Runtime, transport: Transport): Promise<Client> {
    rt.transport = transport;
    const client = this.newClient(rt);
    try {
      await withTimeout(client.connect(transport, { timeout: this.connectTimeout }), this.connectTimeout, "connect");
      return client;
    } catch (err) {
      await transport.close().catch(() => {});
      throw err;
    }
  }

  private async connectStdio(rec: ConnectorRecord, rt: Runtime): Promise<Client> {
    if (rec.transport.type !== "stdio") throw new Error("not a stdio connector");
    const resolved = this.store.resolveValues(rec.transport.env);
    if (!resolved.ok) throw new Error(`missing secret ${resolved.missing}`);
    const env = { ...stdioEnv(rec.transport), ...resolved.values };
    const transport = new StdioClientTransport({
      command: rec.transport.command,
      args: rec.transport.args,
      env,
      ...(rec.transport.cwd ? { cwd: rec.transport.cwd } : {}),
      stderr: "pipe",
    });
    const debug = hostEnv()["AGENTIC_CONNECTOR_DEBUG"] === "1";
    const lines = stderrLines((line) => console.error(`[connector:${rec.id}:stderr]`, line));
    transport.stderr?.on("data", (chunk: Buffer | string) => {
      if (debug) lines.push(chunk);
    });
    transport.stderr?.on("end", () => {
      if (debug) lines.flush();
    });
    return this.connectClient(rt, transport);
  }

  private async connectHttp(rec: ConnectorRecord, rt: Runtime): Promise<Client> {
    if (rec.transport.type !== "http") throw new Error("not an http connector");
    const url = parseBaseUrl(rec.transport.url);
    if (!url.ok) throw new Error(`url ${url.detail}`);
    const headers = this.store.resolveValues(rec.transport.headers);
    if (!headers.ok) throw new Error(`missing secret ${headers.missing}`);
    const oauth = new ConnectorOAuthProvider(rec.id, this.store.secretStore, this.redirectUrl);
    const common = {
      ...backgroundAuth(oauth, this.refreshes, this.connectTimeout, this.fetchFn),
      requestInit: { headers: headers.values },
    };
    const target = new URL(url.value.url);
    try {
      return await this.connectClient(rt, new StreamableHTTPClientTransport(target, common));
    } catch (err: unknown) {
      if (!(err instanceof SdkHttpError) || (err.status !== 404 && err.status !== 405)) throw err;
      if (this.runtimes.get(rec.id) !== rt || this.closed || this.store.get(rec.id)?.enabled !== true) throw err;
      return this.connectClient(rt, new SSEClientTransport(target, common));
    }
  }

  async disconnect(id: string, opts: { keepOAuthFlows?: boolean } = {}): Promise<void> {
    if (!opts.keepOAuthFlows) this.pendingOAuth.dropFor(id);
    const rt = this.runtimes.get(id);
    this.runtimes.delete(id);
    if (!rt) return;
    const client = rt.client;
    delete rt.client;
    if (client) await client.close().catch(() => {});
    else if (rt.transport) await rt.transport.close().catch(() => {});
  }

  async closeAll(): Promise<void> {
    this.closed = true;
    const pending = [...this.runtimes.values()].map((rt) => rt.connecting).filter((p): p is Promise<boolean> => p !== undefined);
    await Promise.allSettled([...this.runtimes.keys()].map((id) => this.disconnect(id)));
    await Promise.allSettled(pending);
  }

  async enabledTools(): Promise<Array<{ record: ConnectorRecord; tools: ConnectorTool[] }>> {
    const enabled = this.store.list().filter((c) => c.enabled);
    const all = Promise.all(enabled.map((c) => this.ensureConnected(c.id)));
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([all, new Promise<void>((resolve) => { timer = setTimeout(resolve, this.toolsDeadline); })]);
    } finally {
      clearTimeout(timer);
    }
    return enabled.flatMap((record) => {
      const rt = this.runtimes.get(record.id);
      return rt?.status === "ready" && rt.client ? [{ record, tools: rt.tools ?? [] }] : [];
    });
  }

  hasEnabledConnectors(): boolean {
    return !this.closed && this.store.hasEnabled();
  }

  async listTools(): Promise<ConnectorToolSet[]> {
    const sets = await this.enabledTools();
    return sets.map(({ record, tools }) => ({
      connectorId: record.id,
      connectorName: record.name,
      connectorInstance: this.store.instanceOf(record.id),
      tools: tools.map((t) => ({ ...t, policy: effectivePolicy(record, t) })),
    }));
  }

  async readyWithin(id: string, ms: number): Promise<boolean> {
    if (ms <= 0) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.ensureConnected(id),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), ms);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  allowAlways(a: PendingApproval): boolean {
    const rec = this.store.get(a.connectorId);
    if (!rec || a.connectorInstance === undefined || this.store.instanceOf(rec.id) !== a.connectorInstance) return false;
    return this.allowTool(rec, a.toolName);
  }

  allowTool(rec: ConnectorRecord, toolName: string): boolean {
    if (chosenPolicy(rec, toolName) === "off") return false;
    try {
      this.store.update(rec.id, { tools: { [toolName]: "auto" } });
    } catch (err: unknown) {
      console.error("[connectors] could not save Always allow:", err instanceof Error ? err.message : String(err));
      return false;
    }
    console.log(`[connectors] always allowed on the card: ${rec.id}/${toolName}`);
    return true;
  }

  async callChecked(
    connectorId: string,
    toolName: string,
    args: Record<string, unknown>,
    opts: { allowAsk: boolean; deadlineMs: number; instance?: string | null },
  ): Promise<CheckedCall> {
    const rec = this.store.get(connectorId);
    if (!rec) return { ok: false, error: "not_found", message: "the connector was removed" };
    if (opts.instance !== undefined && (opts.instance === null || this.store.instanceOf(rec.id) !== opts.instance)) {
      return { ok: false, error: "expired", message: "the connector was removed and added again since this was asked; ask again" };
    }
    if (!rec.enabled) return { ok: false, error: "not_allowed", message: "this connector is turned off in Settings → Connectors" };
    const start = this.now();
    if (!(await this.readyWithin(rec.id, opts.deadlineMs))) {
      return { ok: false, error: "call_failed", message: this.status(rec.id).error ?? "the connector did not connect in time" };
    }
    const tool = this.cachedTools(rec.id)?.find((t) => t.name === toolName);
    if (!tool) return { ok: false, error: "not_found", message: "the connector no longer has this tool" };
    const policy = effectivePolicy(rec, tool);
    if (policy === "off" || (policy === "ask" && !opts.allowAsk)) {
      return {
        ok: false,
        error: "not_allowed",
        message: policy === "off"
            ? "this tool is turned off in Settings → Connectors"
            : `the user has not allowed ${tool.name} yet; ask them to allow it in Settings → Connectors`,
      };
    }
    try {
      const result = await this.callTool(rec.id, tool.name, args, { timeoutMs: opts.deadlineMs - (this.now() - start) });
      return { ok: true, result };
    } catch (e: unknown) {
      const reason = shortReason(e);
      console.error(`[connectors] ${rec.id}/${tool.name} checked call failed:`, reason);
      return { ok: false, error: "call_failed", message: reason };
    }
  }

  async callTool(id: string, name: string, args: Record<string, unknown>, opts: ConnectorCallOpts = {}): Promise<unknown> {
    const send = ({ client, timeout }: ReadyClient<Runtime>) => client.callTool({ name, arguments: args }, { timeout, ...(opts.signal ? { signal: opts.signal } : {}) });
    return this.calls.request(id, opts, send, (rt) => {
      const tool = rt.tools?.find((t) => t.name === name);
      const rec = this.store.get(id);
      return { key: JSON.stringify(tool), policy: tool && rec ? effectivePolicy(rec, tool) : "off" };
    });
  }

  async readResource(id: string, uri: string, opts: ConnectorCallOpts = {}): Promise<unknown> {
    return this.calls.request(id, opts, ({ client, timeout }) => client.readResource({ uri }, { timeout }));
  }

  private async readyClient(id: string, opts: ConnectorCallOpts): Promise<ReadyClient<Runtime>> {
    const start = this.now();
    const total = opts.timeoutMs;
    if (total === undefined) {
      if (!(await this.ensureConnected(id))) throw new Error(this.status(id).error ?? "connector not available");
    } else if (!(await this.readyWithin(id, total))) {
      const s = this.status(id);
      throw new Error(s.status === "connecting" || total <= 0 ? `connect timed out after ${Math.round(total / 100) / 10}s` : (s.error ?? "connector not available"));
    }
    const rt = this.runtimes.get(id);
    const client = rt?.client;
    if (!client) throw new Error("connector not available");
    const left = total === undefined ? this.callTimeout : Math.min(this.callTimeout, total - (this.now() - start));
    if (left <= 0) throw new Error("call timed out: no time left");
    return { rt, client, timeout: left };
  }

  async startOAuth(
    id: string,
  ): Promise<
    | { ok: true; authorization_url: string }
    | { ok: false; error: "not_found" | "not_oauth" | "already_authorized" | "unsupported" | "failed"; message?: string }
  > {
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
      return oauthStartFailure(err);
    }
  }

  cancelOAuth(state: string): void {
    this.pendingOAuth.take(state);
  }

  async finishOAuth(state: string, code: string, iss?: string): Promise<boolean> {
    const flow = this.pendingOAuth.take(state);
    if (!flow) return false;
    const stillOurs = (): boolean => {
      const rec = this.store.get(flow.connectorId);
      return rec !== undefined && rec.transport.type === "http" && rec.transport.url === flow.serverUrl;
    };
    if (!stillOurs()) return false;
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
      if (!stillOurs()) {
        await this.store.secretStore.delete(oauthAccount(flow.connectorId));
        return false;
      }
      this.store.setOAuth(flow.connectorId, true);
      await this.disconnect(flow.connectorId);
      return true;
    } catch (err: unknown) {
      console.error(`[connectors] ${flow.connectorId} oauth callback failed:`, shortReason(err));
      return false;
    }
  }
}
