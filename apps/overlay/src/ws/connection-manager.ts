import { parseEnvelope } from "@agentic/protocol";
import type { WebSocketFactory } from "./types.js";
import {
  buildSessionStart, routeInbound, WS_URL, DEFAULT_HANDSHAKE_TIMEOUT_MS, DEFAULT_TURN_TIMEOUT_MS,
  type RunSessionOptions, type SessionResult, type SessionContext,
} from "./session-client.js";
import { backoffDelayMs, DEFAULT_BACKOFF } from "./backoff.js";

/**
 * CM-02: owns ONE persistent WebSocket for the overlay's lifetime.
 * - connect() opens the socket (on overlay activation; close-on-dismiss is chunk 03).
 * - runSession() rides the shared socket: registers a per-turn SessionContext into
 *   a dispatcher Map<sessionId, SessionContext> (single-flight today, Map-ready seam).
 * - Inbound frames route by session_id (correlated via client_session_id echo);
 *   unknown/non-active session_id frames are silently dropped (gotcha #9 / spec §3.5).
 * - Mid-flight drop settles the active turn LOCALLY as {reason:"cancelled"} (nothing
 *   on the wire) and schedules a backoff reconnect (D1). currentThreadId is owned by
 *   the caller (main.ts) and is NOT reset here (involuntary drop ≠ dismiss).
 */
export type ConnectionState = "connected" | "disconnected";

/** A turn started on a socket still connecting waits this long for "open", then counts as offline. */
export const CONNECT_WAIT_MS = 3000;

/** A turn was asked for while no open socket to the Engine exists (the daemon is down or starting). */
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
  /** chunk-01: read-only connection-state tap for the tray. Additive; never mutates manager state. */
  onConnectionState?: (state: ConnectionState) => void;
}

export class ConnectionManager {
  private ws?: WebSocketLike_Internal;
  private readonly pending = new Map<string, SessionContext>(); // confirmed: keyed by session_id
  private pendingByCid?: SessionContext;                         // the one turn awaiting its session_ack
  private reconnectAttempt = 0;
  private active = false;                                        // connect() called, not torn down
  private opened = false;                                        // this.ws fired "open"
  /** A turn started while the socket was still connecting: sent on "open", failed on "close". */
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
      if (this.ws !== ws) return; // a socket already given up on (connect wait, replaced)
      this.reconnectAttempt = 0;
      this.opened = true;
      this.onConnectionState?.("connected");
      const w = this.waitingOpen;
      this.waitingOpen = undefined;
      w?.send();
    });
    ws.addEventListener("message", (ev) => this.dispatch(ev.data));
    ws.addEventListener("error", () => {/* close event drives recovery */});
    ws.addEventListener("close", () => this.onSocketClose());
  }

  private onSocketClose(): void {
    // A turn waiting for this socket to open never went out: the daemon is not there (offline).
    const w = this.waitingOpen;
    this.waitingOpen = undefined;
    this.opened = false;
    w?.fail();
    // Mid-flight drop: settle the active turn LOCALLY as cancelled (nothing on wire). D6.
    // The pending Map holds ≤1 entry by the single-flight invariant (gotcha #45), so [0] is the
    // one active confirmed turn — not a pick-first-of-many.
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

  /**
   * Voluntary dismiss (CM-03): close the socket and do NOT reconnect. Sets active=false
   * BEFORE ws.close() so the shared onSocketClose() handler — which reconnects only while
   * active — settles any in-flight turn locally (cancelled-equivalent) and stays down.
   * The caller (main.ts) owns currentThreadId reset and any fresh-manager re-creation;
   * this method only severs the connection. Contrast: an involuntary drop fires close while
   * active is still true → reconnect (the load-bearing asymmetry, spec §3.1/§3.2).
   */
  dismiss(): void {
    this.active = false;
    this.ws?.close();
  }

  /**
   * Single-flight INVARIANT (cross-file): callers must not start a new turn while one is
   * in flight. main.ts enforces this via its `inFlight` guard; the dispatcher Map therefore
   * holds at most ONE SessionContext (gotcha #45 unchanged).
   */
  runSession(text: string, options: RunSessionOptions = {}): Promise<SessionResult> {
    return new Promise<SessionResult>((resolve, reject) => {
      const { msg, clientSessionId } = buildSessionStart(text, options.threadId);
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
          // Re-arm only while a timer runs: a reply that already disarmed it stays disarmed.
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
        // No live socket yet (rare: submit before first open). Fail this turn as timeout
        // would; but simplest correct behavior: reject so main.ts shows an error card and
        // the user retries once reconnect lands. (Reconnect is automatic; the turn itself
        // is not auto-resent — single-flight, gotcha #45.)
        ctx.failTurn(new NoConnectionError());
        return;
      }
      // Wrap send in try/catch: the socket may still be CONNECTING when runSession is called
      // (rare race — ws is assigned in openSocket() before the "open" event fires). A send
      // on a CONNECTING socket throws InvalidStateError synchronously inside this executor,
      // AFTER the handshake timer is armed and BEFORE any disarm → timer leak + raw rejection.
      // Funnelling through failTurn ensures the timer is disarmed via the existing path (option b).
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
          // Only the send: the socket is not open (CONNECTING to a daemon that may be down),
          // which is the same as no socket for the user (offline card, Restart Engine).
          ctx.failTurn(new NoConnectionError());
          return;
        }
        options.onSessionStart?.(clientSessionId);
      };
      // A fresh socket (new conversation, a ritual's start) is still connecting: send on "open"
      // instead of failing the turn at once.
      if (!this.opened) {
        // Bounded: a daemon that accepts but never finishes the upgrade is "offline" (Restart
        // Engine), not "taking too long".
        const waiting = {
          send: () => { this.clearTimeoutFn(connectTimer); send(); },
          fail: () => { this.clearTimeoutFn(connectTimer); ctx.failTurn(new NoConnectionError()); },
        };
        const connectTimer = this.setTimeoutFn(() => {
          if (this.waitingOpen !== waiting) return;
          this.waitingOpen = undefined;
          ctx.failTurn(new NoConnectionError());
          // The stuck socket goes: its close event schedules a fresh connect (backoff).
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
    if (parsed.kind !== "ok") return; // unknown/invalid silently dropped (gotcha #9)
    const env = parsed.message;

    if (env.type === "session_ack") {
      const ctx = this.pendingByCid;
      if (ctx && env.client_session_id === ctx.clientSessionId) {
        routeInbound(env, ctx);                 // binds confirmedSessionId
        this.pending.set(env.session_id, ctx);  // now routable by session_id
        this.pendingByCid = undefined;
      }
      return; // ack for an unknown cid → dropped
    }
    // tool_call / session_end / others: route by session_id; drop if not in the Map.
    const sid = (env as { session_id?: string }).session_id;
    const ctx = sid ? this.pending.get(sid) : undefined;
    if (!ctx) return; // unknown/non-active session_id → silently dropped (spec §3.5)
    routeInbound(env, ctx);
  }
}

// Internal alias to avoid confusion with the exported WebSocketFactory's return type.
type WebSocketLike_Internal = ReturnType<WebSocketFactory>;

function safeJson(s: string): unknown { try { return JSON.parse(s); } catch { return s; } }
