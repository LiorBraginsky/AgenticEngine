/**
 * The one place that knows how to send a request to the daemon: URL, method, token header, body
 * encoding, extra headers and timeout, all read from the route table in @agentic/contracts.
 * Platform-free: `fetch` and the timers are injected, so it runs in a webview as well as in Bun.
 * No retries, no caching, no logging. The token rides the Authorization header only: never in a
 * URL, never in a thrown error, never in a returned value.
 */
import {
  checkReply,
  DAEMON_HTTP_BASE,
  methodOf,
  pathOf,
  ROUTE_IO,
  type HttpRouteId,
  type PathArgs,
  type ReplyCheck,
  type RequestOf,
  type RouteParamName,
  type RouteParams,
} from "@agentic/contracts";

type Io = typeof ROUTE_IO;

/** The routes some overlay code calls: an id whose ROUTE_IO entry says `client: false` does not compile. */
export type CallableRouteId = { [K in HttpRouteId]: Io[K] extends { readonly client: false } ? never : K }[HttpRouteId];

/** Exactly the route's path parameters (as `pathOf` types them), or none. */
type ParamsInput<I extends CallableRouteId> = [RouteParamName<I>] extends [never]
  ? { readonly params?: never }
  : { readonly params: RouteParams<I> };

/** A JSON body for a `json` route, a query for a `query` route, nothing otherwise. */
type PayloadInput<I extends CallableRouteId> = Io[I]["request"] extends "json"
  ? { readonly body: RequestOf<I>; readonly query?: never }
  : Io[I]["request"] extends "query"
    ? { readonly query: RequestOf<I>; readonly body?: never }
    : { readonly body?: never; readonly query?: never };

export type SendInput<I extends CallableRouteId> = ParamsInput<I> & PayloadInput<I>;

/** The extra headers route `I` declares in ROUTE_IO. */
type RouteHeader<I extends CallableRouteId> = Io[I] extends { readonly headers: readonly (infer H extends string)[] } ? H : never;

/** Header names a caller may set: the route's own, plus content-type and accept in either casing. */
export type HeaderName<I extends CallableRouteId> = RouteHeader<I> | "content-type" | "Content-Type" | "accept" | "Accept";

export interface SendOptions<I extends CallableRouteId, T> {
  /** Overrides ROUTE_IO's timeout; `null`: no timer. */
  readonly timeoutMs?: number | null;
  /** Extra headers, sent with the names as given (see HeaderName); any other name throws. */
  readonly headers?: Readonly<Partial<Record<HeaderName<I>, string>>>;
  /** Aborts the request (and `read`, while it runs) when it fires. */
  readonly signal?: AbortSignal;
  /** Reads the response; given, the timer covers the fetch AND this read, else the fetch only. */
  readonly read?: (response: Response) => Promise<T>;
}

/**
 * What `send` resolved to:
 * - `refused`: nothing was sent (a path parameter `pathOf` refuses, a route no client calls).
 * - `network`: the fetch rejected (connection refused, abort, timeout before the headers).
 * - `unreadable`: the headers arrived but `read` rejected (body unreadable, or the timer or the
 *   caller's signal fired during the read). Kept apart from `network` because some clients map
 *   it differently (connectors: a 2xx with an unreadable body is `bad_response`).
 * - `response`: the headers arrived (and `read`, if given, resolved to `value`).
 */
export type Sent<T = undefined> =
  | { readonly kind: "refused"; readonly reason: string }
  | { readonly kind: "network" }
  | { readonly kind: "unreadable"; readonly status: number; readonly ok: boolean; readonly response: Response }
  | { readonly kind: "response"; readonly status: number; readonly ok: boolean; readonly response: Response; readonly value: T };

type SendArgs<I extends CallableRouteId, T> = Partial<SendInput<I>> extends SendInput<I>
  ? [input?: SendInput<I>, options?: SendOptions<I, T>]
  : [input: SendInput<I>, options?: SendOptions<I, T>];

export interface Timers {
  readonly set: (fn: () => void, ms: number) => unknown;
  readonly clear: (handle: unknown) => void;
}

export interface DaemonClientDeps {
  readonly fetchFn: (url: string, init?: RequestInit) => Promise<Response>;
  /** The per-install token; the function form is read on every request. */
  readonly token: string | (() => string);
  /** Default DAEMON_HTTP_BASE. */
  readonly baseUrl?: string;
  /**
   * The name the token header is sent under. Default `Authorization`; the rituals client sends
   * `authorization` today, and overlay tests read the header from a plain object by name.
   */
  readonly authHeader?: "Authorization" | "authorization";
  /** Default the global setTimeout / clearTimeout. */
  readonly timers?: Timers;
}

export interface DaemonClient {
  send<I extends CallableRouteId, T = undefined>(id: I, ...args: SendArgs<I, T>): Promise<Sent<T>>;
}

const ALWAYS_ALLOWED = ["content-type", "accept"];

const DEFAULT_TIMERS: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** The query string of `query`, in key order, undefined values left out; "" when nothing is left. */
function queryString(query: object | undefined): string {
  if (query === undefined) return "";
  const q = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    if (value === undefined) continue;
    if (typeof value !== "string") throw new Error(`[daemon-client] query parameter "${name}" is not a string`);
    q.append(name, value);
  }
  const s = q.toString();
  return s === "" ? "" : `?${s}`;
}

/** The request headers: the token header, then the caller's (checked), then a JSON content-type if none was given. */
function buildHeaders(id: HttpRouteId, auth: string, token: string, extra: Readonly<Record<string, string | undefined>>, json: boolean): Record<string, string> {
  const allowed = new Set([...ALWAYS_ALLOWED, ...((ROUTE_IO[id] as { headers?: readonly string[] }).headers ?? [])]);
  const headers: Record<string, string> = { [auth]: `Bearer ${token}` };
  const seen = new Set<string>();
  for (const [name, value] of Object.entries(extra)) {
    if (value === undefined) continue;
    const lower = name.toLowerCase();
    if (!allowed.has(lower)) throw new Error(`[daemon-client] ${id}: header "${name}" may not be set by a caller`);
    if (seen.has(lower)) throw new Error(`[daemon-client] ${id}: header "${name}" is given twice`);
    seen.add(lower);
    headers[name] = value;
  }
  if (json && !seen.has("content-type")) headers["content-type"] = "application/json";
  return headers;
}

export function createDaemonClient(deps: DaemonClientDeps): DaemonClient {
  const baseUrl = deps.baseUrl ?? DAEMON_HTTP_BASE;
  const auth = deps.authHeader ?? "Authorization";
  const timers = deps.timers ?? DEFAULT_TIMERS;
  const tokenNow = typeof deps.token === "function" ? deps.token : (): string => deps.token as string;

  async function send<I extends CallableRouteId, T>(id: I, input: SendInput<I> = {} as SendInput<I>, options: SendOptions<I, T> = {}): Promise<Sent<T>> {
    const io = ROUTE_IO[id] as (typeof ROUTE_IO)[HttpRouteId] | undefined;
    if (io === undefined) return { kind: "refused", reason: `[daemon-client] unknown route id: ${String(id)}` };
    if ("client" in io && io.client === false) return { kind: "refused", reason: `[daemon-client] ${id}: no client calls this route` };
    const json = io.request === "json" && input.body !== undefined;
    const headers = buildHeaders(id, auth, tokenNow(), options.headers ?? {}, json);
    let url: string;
    try {
      const args = (input.params === undefined ? [] : [input.params]) as PathArgs<I>;
      url = `${baseUrl}${pathOf(id, ...args)}${io.request === "query" ? queryString(input.query) : ""}`;
    } catch (err) {
      return { kind: "refused", reason: err instanceof Error ? err.message : "[daemon-client] bad request input" };
    }

    const timeoutMs = options.timeoutMs !== undefined ? options.timeoutMs : io.timeoutMs;
    const caller = options.signal;
    // No timer: the caller's signal (if any) goes to fetch as is; no signal at all when there is none.
    const ctrl = timeoutMs === null ? undefined : new AbortController();
    const onCallerAbort = (): void => ctrl?.abort();
    if (ctrl !== undefined && caller !== undefined) {
      if (caller.aborted) ctrl.abort();
      else caller.addEventListener("abort", onCallerAbort, { once: true });
    }
    let timer: unknown;
    let timerSet = false;
    const stop = (): void => {
      if (timerSet) timers.clear(timer);
      timerSet = false;
      caller?.removeEventListener("abort", onCallerAbort);
    };
    if (ctrl !== undefined && timeoutMs !== null) {
      timer = timers.set(() => ctrl.abort(), timeoutMs);
      timerSet = true;
    }
    const signal = ctrl?.signal ?? caller;

    try {
      let response: Response;
      try {
        response = await deps.fetchFn(url, {
          method: methodOf(id),
          headers,
          ...(json ? { body: JSON.stringify(input.body) } : {}),
          ...(signal !== undefined ? { signal } : {}),
        });
      } catch {
        return { kind: "network" };
      }
      const { status, ok } = response;
      if (options.read === undefined) return { kind: "response", status, ok, response, value: undefined as T };
      try {
        return { kind: "response", status, ok, response, value: await options.read(response) };
      } catch {
        return { kind: "unreadable", status, ok, response };
      }
    } finally {
      stop();
    }
  }

  return { send: send as DaemonClient["send"] };
}

/** Check a reply of route `id` with the route table's schema (contracts `checkReply`). */
export function parseReply(id: HttpRouteId, status: number, body: unknown): ReplyCheck {
  return checkReply(id, status, body);
}
