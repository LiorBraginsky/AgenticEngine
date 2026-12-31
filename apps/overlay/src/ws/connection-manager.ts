import { parseEnvelope } from "@agentic/protocol";
import type { WebSocketFactory } from "./types.js";
import {
  buildSessionStart, routeInbound, WS_URL, DEFAULT_HANDSHAKE_TIMEOUT_MS, DEFAULT_TURN_TIMEOUT_MS,
  type RunSessionOptions, type SessionResult, type SessionContext,
} from "./session-client.js";
import { backoffDelayMs, DEFAULT_BACKOFF } from "./backoff.js";

export type ConnectionState = "connected" | "disconnected";

export const CONNECT_WAIT_MS = 3000;

export class NoConnectionError extends Error {
  constructor() {
    super("no connection");
    this.name = "NoConnectionError";
  }
}

export interface ConnectionManagerDeps {
  setTimeoutFn?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (h: ReturnType<typeof setTimeout>) => void;
  random?: () => number;
  baseMs?: number;
  capMs?: number;
  onConnectionState?: (state: ConnectionState) => void;
}

export class ConnectionManager {
  private ws?: WebSocketLike_Internal;
  private readonly pending = new Map<string, SessionContext>();
  private pendingByCid?: SessionContext;
  private reconnectAttempt = 0;
  private active = false;
  private opened = false;
  private waitingOpen?: { send: () => void; fail: () => void };
  private readonly setTimeoutFn: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly clearTimeoutFn: (h: ReturnType<typeof setTimeout>) => void;
  private readonly random: () => number;
  private readonly baseMs: number;
  private readonly capMs: number;
  private readonly onConnectionState?: (state: ConnectionState) => void;

  constructor(private readonly factory: WebSocketFactory, private readonly token: string, deps: ConnectionManagerDeps = {}) {
    this.setTimeoutFn = deps.setTimeoutFn ?? ((cb, ms) => setTimeout(cb, ms));
    this.clearTimeoutFn = deps.clearTimeoutFn ?? ((h) => clearTimeout(h));
    this.random = deps.random ?? Math.random;
    this.baseMs = deps.baseMs ?? DEFAULT_BACKOFF.baseMs;
    this.capMs = deps.capMs ?? DEFAULT_BACKOFF.capMs;
    this.onConnectionState = deps.onConnectionState;
  }

  connect(): void {
    this.active = true;
    this.openSocket();
  }

  private openSocket(): void {
    const ws = this.factory(WS_URL, [this.token]);
    this.ws = ws;
    this.opened = false;
    ws.addEventListener("open", () => {
      if (this.ws !== ws) return;
      this.reconnectAttempt = 0;
      this.opened = true;
      this.onConnectionState?.("connected");
      const w = this.waitingOpen;
      this.waitingOpen = undefined;
      w?.send();
    });
    ws.addEventListener("message", (ev) => this.dispatch(ev.data));
    ws.addEventListener("error", () => {});
    ws.addEventListener("close", () => this.onSocketClose());
  }

  private onSocketClose(): void {
    const w = this.waitingOpen;
    this.waitingOpen = undefined;
    this.opened = false;
    w?.fail();
    const ctx = this.pendingByCid ?? [...this.pending.values()][0];
    if (ctx && !ctx.settled) {
      ctx.disarmTimeout();
      ctx.settle({ sessionId: ctx.confirmedSessionId ?? "", reason: "cancelled" });
    }
    this.pending.clear();
    this.pendingByCid = undefined;
    this.ws = undefined;
    this.onConnectionState?.("disconnected");
    if (this.active) this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    const delay = backoffDelayMs(this.reconnectAttempt++, { baseMs: this.baseMs, capMs: this.capMs, random: this.random });
    this.setTimeoutFn(() => { if (this.active && !this.ws) this.openSocket(); }, delay);
  }

  dismiss(): void {
    this.active = false;
    this.ws?.close();
  }

  runSession(text: string | undefined, options: RunSessionOptions = {}): Promise<SessionResult> {
    return new Promise<SessionResult>((resolve, reject) => {
      const { msg, clientSessionId } = buildSessionStart(text, options.trigger);
      const timeoutMs = options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
      const turnTimeoutMs = options.turnTimeoutMs ?? DEFAULT_TURN_TIMEOUT_MS;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const arm = (ms: number, what: string): void => {
        timer = this.setTimeoutFn(() => {
          const err = new Error(`runSession timed out after ${ms}ms (${what})`);
          err.name = "HandshakeTimeoutError";
          ctx.failTurn(err);
        }, ms);
      };

      const ctx: SessionContext = {
        clientSessionId, options, settled: false,
        send: (d) => this.ws?.send(d),
        disarmTimeout: () => { if (timer !== undefined) { this.clearTimeoutFn(timer); timer = undefined; } },
        onAcked: () => {
          if (ctx.settled || timer === undefined) return;
          ctx.disarmTimeout();
          arm(turnTimeoutMs, "no reply after session_ack");
          options.onAck?.();
        },
        settle: (result) => {
          if (ctx.settled) return;
          ctx.settled = true; ctx.disarmTimeout();
          if (ctx.confirmedSessionId) this.pending.delete(ctx.confirmedSessionId);
          if (this.pendingByCid === ctx) this.pendingByCid = undefined;
          resolve(result);
        },
        failTurn: (err) => {
          if (ctx.settled) return;
          ctx.settled = true; ctx.disarmTimeout();
          if (ctx.confirmedSessionId) this.pending.delete(ctx.confirmedSessionId);
          if (this.pendingByCid === ctx) this.pendingByCid = undefined;
          reject(err);
        },
      };

      this.pendingByCid = ctx;

      arm(timeoutMs, "no session_ack");

      if (this.ws === undefined) {
        ctx.failTurn(new NoConnectionError());
        return;
      }
      let frame: string;
      try {
        frame = JSON.stringify(msg);
      } catch (err) {
        ctx.failTurn(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      const send = (): void => {
        if (ctx.settled) return;
        try {
          this.ws?.send(frame);
        } catch {
          ctx.failTurn(new NoConnectionError());
          return;
        }
        options.onSessionStart?.(clientSessionId);
      };
      if (!this.opened) {
        const waiting = {
          send: () => { this.clearTimeoutFn(connectTimer); send(); },
          fail: () => { this.clearTimeoutFn(connectTimer); ctx.failTurn(new NoConnectionError()); },
        };
        const connectTimer = this.setTimeoutFn(() => {
          if (this.waitingOpen !== waiting) return;
          this.waitingOpen = undefined;
          ctx.failTurn(new NoConnectionError());
          this.ws?.close();
        }, CONNECT_WAIT_MS);
        this.waitingOpen = waiting;
        return;
      }
      send();
    });
  }

  private dispatch(raw: unknown): void {
    const parsed = parseEnvelope(typeof raw === "string" ? safeJson(raw) : raw);
    if (parsed.kind !== "ok") return;
    const env = parsed.message;

    if (env.type === "session_ack") {
      const ctx = this.pendingByCid;
      if (ctx && env.client_session_id === ctx.clientSessionId) {
        routeInbound(env, ctx);
        this.pending.set(env.session_id, ctx);
        this.pendingByCid = undefined;
      }
      return;
    }
    const sid = (env as { session_id?: string }).session_id;
    const ctx = sid ? this.pending.get(sid) : undefined;
    if (!ctx) return;
    routeInbound(env, ctx);
  }
}

type WebSocketLike_Internal = ReturnType<WebSocketFactory>;

function safeJson(s: string): unknown { try { return JSON.parse(s); } catch { return s; } }
