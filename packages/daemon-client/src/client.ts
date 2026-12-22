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

export type CallableRouteId = { [K in HttpRouteId]: Io[K] extends { readonly client: false } ? never : K }[HttpRouteId];

type ParamsInput<I extends CallableRouteId> = [RouteParamName<I>] extends [never]
  ? { readonly params?: never }
  : { readonly params: RouteParams<I> };

type PayloadInput<I extends CallableRouteId> = Io[I]["request"] extends "json"
  ? { readonly body: RequestOf<I>; readonly query?: never }
  : Io[I]["request"] extends "query"
    ? { readonly query: RequestOf<I>; readonly body?: never }
    : { readonly body?: never; readonly query?: never };

export type SendInput<I extends CallableRouteId> = ParamsInput<I> & PayloadInput<I>;

type RouteHeader<I extends CallableRouteId> = Io[I] extends { readonly headers: readonly (infer H extends string)[] } ? H : never;

export type HeaderName<I extends CallableRouteId> = RouteHeader<I> | "content-type" | "Content-Type" | "accept" | "Accept";

export interface SendOptions<I extends CallableRouteId, T> {
  readonly timeoutMs?: number | null;
  readonly headers?: Readonly<Partial<Record<HeaderName<I>, string>>>;
  readonly signal?: AbortSignal;
  readonly read?: (response: Response) => Promise<T>;
}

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
  readonly token: string | (() => string);
  readonly baseUrl?: string;
  readonly authHeader?: "Authorization" | "authorization";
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

export function parseReply(id: HttpRouteId, status: number, body: unknown): ReplyCheck {
  return checkReply(id, status, body);
}
