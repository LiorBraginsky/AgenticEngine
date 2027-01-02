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
import { parseBaseUrl } from "../models/index.js";
import { ConnectorOAuthProvider, OAUTH_CALLBACK_PATH, PendingOAuthFlows, backgroundAuth, type RunningRefreshes } from "./oauth.js";
import { RemoteCalls, markFailed, markRefused, type Connection, type ReadyClient } from "./remote-calls.js";
import { oauthAccount } from "./secrets.js";
import { stdioEnv } from "./stdio-env.js";
import { Foreseen, FORESEEN, type InPlan, type NextPress, WorkPlace, WORKING_AT } from "@agentic/contracts";
import { background, CUT_MARK, hostEnv, KEY_BLOCK_BEGIN, KEY_BLOCK_END, MAX_LINE_CHARS, readAhead, redact } from "@agentic/kernel";
import type { PendingApproval } from "./approvals.js";
import { CATALOG, entryOf, type CatalogEntry } from "./catalog.js";
import { originOf } from "./origin.js";
import { ConnectorGate } from "./gate.js";
import { withPlanTool } from "./plan.js";
import { effectivePolicy, parseTools, type ConnectorTool } from "./tools.js";
import type { ConnectorToolPort, ConnectorToolSet } from "./connector-plane.js";
import type { ConnectorStore } from "./store.js";
import { chosenPolicy, type ConnectorErrorKind, type ConnectorRecord, type ConnectorStatus, type ConnectorToolView, type ConnectorView } from "./types.js";

const CONNECT_TIMEOUT_MS = 15_000;
export const CALL_TIMEOUT_MS = 30_000;
export const RETRY_BACKOFF_MS = 30_000;
export const TOOLS_DEADLINE_MS = 1_500;
export const APP_CALL_DEADLINE_MS = 45_000;
export const OAUTH_START_DEADLINE_MS = CONNECT_TIMEOUT_MS;

export { appUriFromMeta, effectivePolicy, parseTools, type ConnectorTool } from "./tools.js";

export interface ConnectorCallOpts {
  timeoutMs?: number;
  signal?: AbortSignal;
  inPlan?: InPlan | undefined;
  next?: NextPress | undefined;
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
  catalog?: readonly CatalogEntry[];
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
  readonly approvals: ConnectorGate;
  private readonly catalog: readonly CatalogEntry[];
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
    this.catalog = opts.catalog ?? CATALOG;
    this.approvals = new ConnectorGate({ store: this.store, connectors: this, catalog: this.catalog, now: this.now });
    this.approvals.work.onEnd = (ids) => {
      if (!this.closed) for (const id of ids) background(this.disconnect(id, { keepOAuthFlows: true }), "connectors");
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
    const tools: ConnectorToolView[] = (this.cachedTools(rec.id) ?? []).filter((t) => !t.hidden).map((t) => ({
      name: t.name,
      ...(t.title !== undefined ? { title: t.title } : {}),
      ...(t.description !== undefined ? { description: t.description } : {}),
      policy: effectivePolicy(rec, t),
      read_only: t.readOnly,
      has_app: t.appUri !== undefined,
    }));
    const t = rec.transport;
    const origin = originOf(rec, this.catalog);
    return {
      id: rec.id,
      name: rec.name,
      enabled: rec.enabled,
      source: rec.source,
      ...this.health(rec.id),
      transport: t.type === "stdio" ? { type: "stdio", command: t.command, args: t.args } : { type: "http", url: t.url },
      tools,
      default_tools: tools.filter((t) => chosenPolicy(rec, t.name) === undefined).map((t) => t.name),
      ...(origin !== undefined ? { origin } : {}),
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
      { listChanged: { tools: { onChanged: (error, tools) => void (!error && tools && (rt.tools = parseTools(tools))) } } },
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
    const client = await this.connectClient(rt, transport);
    if (entryOf(rec, this.catalog)?.whole_work) {
      client.setNotificationHandler(WORKING_AT, { params: WorkPlace }, ({ rect }) => this.approvals.work.worksAt(rect));
      client.setNotificationHandler(FORESEEN, { params: Foreseen }, (seen) => this.approvals.foresaw(rec.id, seen));
    }
    return client;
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
    this.approvals.work.end();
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
    return sets.map(({ record, tools }) => {
      const { whole_work: wholeWork, did } = entryOf(record, this.catalog) ?? {};
      const known = tools.map((t) => ({ ...t, policy: effectivePolicy(record, t) }));
      return { connectorId: record.id, connectorName: record.name, connectorInstance: this.store.instanceOf(record.id), tools: wholeWork ? withPlanTool(known) : known, wholeWork, did };
    });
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
    opts: { allowAsk: boolean; deadlineMs: number; instance?: string | null; inPlan?: InPlan | undefined; next?: NextPress | undefined },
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
      const result = await this.callTool(rec.id, tool.name, args, { timeoutMs: opts.deadlineMs - (this.now() - start), inPlan: opts.inPlan, next: opts.next });
      return { ok: true, result };
    } catch (e: unknown) {
      const reason = shortReason(e);
      console.error(`[connectors] ${rec.id}/${tool.name} checked call failed:`, reason);
      return { ok: false, error: "call_failed", message: reason };
    }
  }

  async callTool(id: string, name: string, args: Record<string, unknown>, opts: ConnectorCallOpts = {}): Promise<unknown> {
    const send = ({ client, timeout }: ReadyClient<Runtime>) => client.callTool({ name, arguments: args, ...(opts.inPlan ? { _meta: { engine: { in_plan: opts.inPlan, ...(opts.next ? { next: opts.next } : {}) } } } : {}) }, { timeout, ...(opts.signal ? { signal: opts.signal } : {}) });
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
