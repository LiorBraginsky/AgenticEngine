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
 *   A connector that failed or whose connection closed is not retried for RETRY_BACKOFF_MS.
 * - A turn waits at most TOOLS_DEADLINE_MS for connectors to become ready; slower ones keep
 *   connecting in the background and are offered from a later turn.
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
import { oauthAccount } from "./secrets.js";
import { CUT_MARK, KEY_BLOCK_BEGIN, KEY_BLOCK_END, MAX_LINE_CHARS, readAhead, redact } from "../../src/log-guard.js";
import { PendingApprovals, type PendingApproval } from "./approvals.js";
import type { ApprovalGatePort, ConnectorToolPort, ConnectorToolSet } from "./connector-plane.js";
import type { ConnectorStore } from "./store.js";
import type { ConnectorErrorKind, ConnectorRecord, ConnectorStatus, ConnectorToolView, ConnectorView, Policy } from "./types.js";

export const CONNECT_TIMEOUT_MS = 15_000;
export const CALL_TIMEOUT_MS = 30_000;
/** A connector that failed is not retried for this long (so a dead server does not slow every turn). */
export const RETRY_BACKOFF_MS = 30_000;
/** How long a turn waits for enabled connectors to become ready before listing tools without them. */
export const TOOLS_DEADLINE_MS = 1_500;
/**
 * Worst case of POST /connectors/apps/call: connecting (when needed) and the call share this one
 * deadline. The overlay's client timeout for that route (APP_CALL_TIMEOUT_MS in
 * apps/overlay/src/connectors/connectors-api.ts) must stay above it.
 */
export const APP_CALL_DEADLINE_MS = 45_000;
/**
 * Worst case of POST /connectors/:id/oauth/start (authorization discovery, bounded by the connect
 * timeout). The overlay's OAUTH_START_TIMEOUT_MS must stay above it.
 */
export const OAUTH_START_DEADLINE_MS = CONNECT_TIMEOUT_MS;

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

/**
 * D5: `auto` when the server marks the tool read-only, else `ask`; the user's override wins.
 * Tool names come from the server: only OWN keys of the override map count, so a tool named
 * "constructor", "toString" or "__proto__" never picks up Object.prototype members.
 */
export function effectivePolicy(record: ConnectorRecord, tool: ConnectorTool): Policy {
  if (Object.hasOwn(record.tools, tool.name)) {
    const p = record.tools[tool.name];
    if (p !== undefined) return p;
  }
  return tool.readOnly ? "auto" : "ask";
}

/** Per-request options for callTool/readResource. */
export interface ConnectorCallOpts {
  /**
   * Total time for this request, connecting included (the turn's remaining budget, or the app
   * call route's deadline). The SDK request timeout is min(call timeout, what is left).
   */
  timeoutMs?: number;
}

/** Outcome of callChecked: the raw CallToolResult, or why nothing ran / the call failed. */
export type CheckedCall =
  | { ok: true; result: unknown }
  | { ok: false; error: "not_found" | "not_allowed" | "call_failed" | "expired"; message: string };

interface Runtime {
  status: Exclude<ConnectorStatus, "disabled">;
  error?: string;
  errorKind?: ConnectorErrorKind;
  /** When the last connect attempt finished (success or failure). */
  checkedAt?: number;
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
  /** Overall wait for connectors in enabledTools()/listTools() (default TOOLS_DEADLINE_MS). */
  toolsDeadlineMs?: number;
  now?: () => number;
  /** HTTP seam for tests. */
  fetch?: typeof globalThis.fetch;
}

/** One-line, ≤ 200-char reason for logs and refusals (never a stack). */
export function shortReason(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  // The text goes to the log, the model and the Settings panel. A server can answer with
  // megabytes: only the first 16 KB are read. Redacted as it came (a registered value can hold
  // line breaks), then again with whitespace collapsed (a value on the line after its name).
  // Both steps sit inside one checked cut: a value on the line after its name, half-read at the
  // 16 KB edge, would otherwise be too short for its rule once the line break is collapsed.
  const text = redact(msg, 16_384, (r) => redact(r.replace(/\s+/g, " "), Infinity))
    .slice(0, 200)
    .trim();
  return text && text !== CUT_MARK.trim() ? text : "connection failed";
}

const STDERR_LINE_MAX = 2000;
/** A 16384-bit key block has about 200 lines; past this the block is taken as never ending. */
const KEY_BLOCK_MAX_LINES = 400;

/**
 * Splits a child's stderr into whole lines before they are logged, so a secret cut in two by a
 * chunk boundary is still seen whole by `redact`. Each line is redacted, then cut to 2000 chars.
 */
/** Index of the last match of `re` in `text`, or -1. */
function lastMatch(text: string, re: RegExp): number {
  let last = -1;
  for (const m of text.matchAll(new RegExp(re.source, "g"))) last = m.index;
  return last;
}

export function stderrLines(log: (line: string) => void): { push(chunk: string | Uint8Array): void; flush(): void } {
  let buf = "";
  // One decoder for the stream: a character split across two chunks is still read whole.
  const utf8 = new TextDecoder();
  /** After an endless line was cut: everything up to the next line break is dropped. */
  let skipLine = false;
  /** Lines left to drop inside a private-key block whose BEGIN line was seen (bounded: a block that never ends). */
  let keyBlockLines = 0;
  /** True when `text` leaves a key block open: its last BEGIN marker comes after its last END marker. */
  const opensKeyBlock = (text: string): boolean => {
    const begin = lastMatch(text, KEY_BLOCK_BEGIN);
    return begin >= 0 && begin > lastMatch(text, KEY_BLOCK_END);
  };
  /** Lines dropped since the block opened: said in the log once it ends, so nothing vanishes silently. */
  let hidden = 0;
  const emit = (line: string): void => {
    if (keyBlockLines > 0) {
      // The body of a key block arrives as lines of its own: none of them is logged.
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
        // A key block may open in the part that is dropped: its body lines follow.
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
      // A server that never ends its line must not grow the buffer without bound: the line is
      // logged cut (see `redact`) and its remainder is not logged.
      // Flushed only once the text after the 64 KB cut is here too, so the cut can check itself.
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
        // The stream ended inside a hidden run: say so, the lines must not vanish without a trace.
        log(`[${hidden} lines after a key block marker not logged]`);
        hidden = 0;
        keyBlockLines = 0;
      }
    },
  };
}

/** Header names that carry a credential the user gave (Authorization, X-API-Key, X-Auth-Token, ...). */
export const CREDENTIAL_HEADER_RE = /^(proxy-)?authorization$|^cookie$|api-?key|token|secret|auth/i;

/**
 * Sorts a connect failure into a kind the Settings panel can explain. Reads only the error's
 * code and message (never logged in full); unknown shapes are "server".
 */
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

/**
 * Why oauth/start failed, in words for the Settings panel. "unsupported": the server's
 * authorization server cannot register this app by itself (no dynamic client registration, as
 * on GitHub, or the registration was refused): the user needs a token instead.
 */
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
  readonly pendingOAuth: PendingOAuthFlows;
  /** ADR-0022 §5: pending `ask` calls and how an approved one runs (re-checked at run time). */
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

  // ── Views ────────────────────────────────────────────────────────────────

  status(id: string): { status: ConnectorStatus; error?: string } {
    const rec = this.store.get(id);
    if (!rec || !rec.enabled) return { status: "disabled" };
    const rt = this.runtimes.get(id);
    if (!rt) return { status: "idle" };
    return rt.error ? { status: rt.status, error: rt.error } : { status: rt.status };
  }

  /** status() plus what the Settings panel shows: why it failed and when it was last checked. */
  health(id: string): Pick<ConnectorView, "status" | "error" | "error_kind" | "checked_at"> {
    const s = this.status(id);
    const rt = s.status === "disabled" || s.status === "idle" ? undefined : this.runtimes.get(id);
    return {
      ...s,
      ...(rt?.error !== undefined && rt.errorKind !== undefined ? { error_kind: rt.errorKind } : {}),
      ...(rt?.checkedAt !== undefined ? { checked_at: rt.checkedAt } : {}),
    };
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
      ...this.health(rec.id),
      transport: t.type === "stdio" ? { type: "stdio", command: t.command, args: t.args } : { type: "http", url: t.url },
      tools,
    };
  }

  // ── Lifecycle ────────────────────────────────────────────────────────────

  /**
   * "Check again" from Settings. A ready connector is asked for its tool list again (that is the
   * liveness probe, and it picks up tools added since): its connection and any calls in flight
   * live on. Otherwise (failing, or the probe failed) drop the connection and its failure backoff
   * and connect now. Resolves true when ready. Never throws; the outcome is in health(id).
   */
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
    // A sign-in the user is finishing in the browser stays valid across the reconnect.
    await this.disconnect(id, { keepOAuthFlows: true });
    return this.ensureConnected(id);
  }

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
    const fail = (status: "error" | "needs_auth", error: string, kind: ConnectorErrorKind): false => {
      rt.status = status;
      rt.error = error;
      rt.errorKind = kind;
      rt.failedAt = this.now();
      rt.checkedAt = this.now();
      delete rt.client;
      delete rt.transport;
      return false;
    };
    // Superseded: disconnected, stopping, or the record was removed/disabled meanwhile (DELETE
    // removes the record before it disconnects) — whatever this connect opened is closed.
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
          // Backoff like a failed connect, so a crash-looping server is not respawned every turn.
          fail("error", "connection closed", "closed");
        }
      };
      return true;
    } catch (err: unknown) {
      // A connect that fails after the handshake (e.g. tools/list) must not leave the child running.
      await rt.transport?.close().catch(() => {});
      if (superseded()) {
        // disconnected, stopping or removed: nothing to report
        fail("error", "connection closed", "closed");
        dropIfMine();
        return false;
      }
      if (isAuthError(err) && rec.transport.type === "http" && Object.keys(rec.transport.headers).some((h) => CREDENTIAL_HEADER_RE.test(h))) {
        // The user gave a credential header (a GitHub PAT, an X-API-Key): the server refused it.
        // Sign-in cannot fix that; a new key can.
        return fail("error", "the server refused the access token", "key_rejected");
      }
      if (isAuthError(err)) {
        this.store.setOAuth(rec.id, true);
        return fail("needs_auth", "sign-in required", "auth");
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

  /**
   * Connects a fresh client over `transport`. The transport is recorded on the runtime first, so
   * disconnect()/closeAll() can close an in-flight connect; on failure it is closed here.
   */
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
    // Off by default. With AGENTIC_CONNECTOR_DEBUG=1 the server's stderr goes to the log, whole
    // lines at a time and redacted (a server may print its own token or the env it was given).
    const debug = process.env["AGENTIC_CONNECTOR_DEBUG"] === "1";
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
      authProvider: backgroundAuthProvider(oauth, this.fetchFn),
      requestInit: { headers: headers.values },
      ...(this.fetchFn ? { fetch: this.fetchFn } : {}),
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

  /**
   * Close the connector's client (kills a stdio child) and drop its pending OAuth flows (a later
   * callback for them fails). Safe to call when not connected.
   */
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

  /**
   * Daemon stop: close every client AND every in-flight connect's transport right away (a stdio
   * child is killed even mid-handshake); no connector connects afterwards.
   */
  async closeAll(): Promise<void> {
    this.closed = true;
    const pending = [...this.runtimes.values()].map((rt) => rt.connecting).filter((p): p is Promise<boolean> => p !== undefined);
    await Promise.allSettled([...this.runtimes.keys()].map((id) => this.disconnect(id)));
    await Promise.allSettled(pending);
  }

  // ── Use ──────────────────────────────────────────────────────────────────

  /**
   * Enabled connectors with their tools, connecting lazily. Waits at most `toolsDeadline` overall:
   * connectors not ready by then (slow, failing, dead) are skipped for this call and keep
   * connecting in the background.
   */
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

  /**
   * Like ensureConnected, but waits at most `ms`: false when not ready by then (the connect keeps
   * going in the background and is offered later). Never throws.
   */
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

  /**
   * "Always allow" (spec approval-always-allow.md): after the approved call ran, save `auto` for
   * that ONE tool of that connector, the same override Settings → Connectors writes and revokes.
   * Synchronous re-check right before the write: same record instance as the approval, and the
   * user has not set the tool to `off` since (never `off` → `auto`). False ⇒ nothing saved.
   */
  allowAlways(a: PendingApproval): boolean {
    const rec = this.store.get(a.connectorId);
    if (!rec || a.connectorInstance === undefined || this.store.instanceOf(rec.id) !== a.connectorInstance) return false;
    if (Object.hasOwn(rec.tools, a.toolName) && rec.tools[a.toolName] === "off") return false;
    try {
      this.store.update(rec.id, { tools: { [a.toolName]: "auto" } });
    } catch (err: unknown) {
      console.error("[connectors] could not save Always allow:", err instanceof Error ? err.message : String(err));
      return false;
    }
    console.log(`[connectors] always allowed on the card: ${rec.id}/${a.toolName}`);
    return true;
  }

  /**
   * Calls a tool after re-checking, NOW, that the connector exists and is enabled, the tool is
   * one of its tools, and its policy allows the call: `auto`, or also `ask` when `allowAsk`
   * (an explicit user approval); `off` never runs. Connecting and the call share `deadlineMs`.
   * Never throws.
   */
  async callChecked(
    connectorId: string,
    toolName: string,
    args: Record<string, unknown>,
    /**
     * `instance`: the record instance an approval was bound to; a different (re-created) or
     * missing one ⇒ "expired" and nothing runs. `null` = an approval with no instance: expired too.
     */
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

  /**
   * Calls a tool. Throws on transport/protocol failure (callers map it to a typed result).
   * `opts.timeoutMs` bounds connecting + the call together.
   */
  async callTool(id: string, name: string, args: Record<string, unknown>, opts: ConnectorCallOpts = {}): Promise<unknown> {
    const { client, timeout } = await this.readyClient(id, opts);
    return client.callTool({ name, arguments: args }, { timeout });
  }

  async readResource(id: string, uri: string, opts: ConnectorCallOpts = {}): Promise<unknown> {
    const { client, timeout } = await this.readyClient(id, opts);
    return client.readResource({ uri }, { timeout });
  }

  /**
   * The connected client (connecting if needed, within `opts.timeoutMs`) and the request timeout
   * left for the call. Throws with the connector's error when it cannot.
   */
  private async readyClient(id: string, opts: ConnectorCallOpts): Promise<{ client: Client; timeout: number }> {
    const start = this.now();
    const total = opts.timeoutMs;
    if (total === undefined) {
      if (!(await this.ensureConnected(id))) throw new Error(this.status(id).error ?? "connector not available");
    } else if (!(await this.readyWithin(id, total))) {
      const s = this.status(id);
      throw new Error(s.status === "connecting" || total <= 0 ? `connect timed out after ${Math.round(total / 100) / 10}s` : (s.error ?? "connector not available"));
    }
    const client = this.runtimes.get(id)?.client;
    if (!client) throw new Error("connector not available");
    const left = total === undefined ? this.callTimeout : Math.min(this.callTimeout, total - (this.now() - start));
    if (left <= 0) throw new Error("call timed out: no time left");
    return { client, timeout: left };
  }

  // ── OAuth (D2) ───────────────────────────────────────────────────────────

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

  /** The sign-in page came back with an error (declined): forget that flow. */
  cancelOAuth(state: string): void {
    this.pendingOAuth.take(state);
  }

  /** Callback: one-time state → exchange the code; tokens land in the Keychain. */
  async finishOAuth(state: string, code: string, iss?: string): Promise<boolean> {
    const flow = this.pendingOAuth.take(state);
    if (!flow) return false;
    // The connector must still exist with the SAME server URL the flow was started for: a code
    // issued for a removed (or re-added elsewhere) connector is never exchanged.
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
        // Removed during the exchange: do not leave its tokens behind in the Keychain.
        await this.store.secretStore.delete(oauthAccount(flow.connectorId));
        return false;
      }
      this.store.setOAuth(flow.connectorId, true);
      await this.disconnect(flow.connectorId); // reconnect with the new token on next use
      return true;
    } catch (err: unknown) {
      console.error(`[connectors] ${flow.connectorId} oauth callback failed:`, shortReason(err));
      return false;
    }
  }
}
