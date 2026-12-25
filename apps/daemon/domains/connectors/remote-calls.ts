import { SdkHttpError, StreamableHTTPClientTransport, type Client, type Transport } from "@modelcontextprotocol/client";
import { background } from "@agentic/kernel";
import { SavedSignInUnreadableError } from "./oauth.js";
import type { ConnectorErrorKind, Policy } from "./types.js";

export interface Connection {
  status: "idle" | "connecting" | "ready" | "error" | "needs_auth";
  error?: string;
  errorKind?: ConnectorErrorKind;
  checkedAt?: number;
  failedAt?: number;
  client?: Client;
  transport?: Transport;
}

export interface ReadyClient<C extends Connection> {
  rt: C;
  client: Client;
  timeout: number;
}

type Send<C extends Connection> = (ready: ReadyClient<C>) => Promise<unknown>;

export interface CallTarget {
  key: string | undefined;
  policy: Policy;
}

const repeatAllowed = (before: CallTarget, now: CallTarget): boolean =>
  now.key === before.key && (now.policy === "auto" || (now.policy === "ask" && before.policy === "ask"));

interface Connections<C extends Connection> {
  ready(id: string, opts: { timeoutMs?: number }): Promise<ReadyClient<C>>;
  current(id: string): C | undefined;
  drop(id: string): void;
  instanceOf(id: string): string | undefined;
  isRefusal(err: unknown): boolean;
  hasOwnKey(id: string): boolean;
  confirmTimeoutMs(): number;
  now(): number;
}

export function markFailed(rt: Connection, at: number, status: "error" | "needs_auth", error: string, kind: ConnectorErrorKind): false {
  rt.status = status;
  rt.error = error;
  rt.errorKind = kind;
  rt.failedAt = at;
  rt.checkedAt = at;
  delete rt.client;
  delete rt.transport;
  return false;
}

export function markRefused(rt: Connection, at: number, hasOwnKey: boolean, err: unknown): false {
  if (hasOwnKey) return markFailed(rt, at, "error", "the server refused the access token", "key_rejected");
  return markFailed(rt, at, "needs_auth", err instanceof SavedSignInUnreadableError ? err.message : "sign-in required", "auth");
}

function sessionEnded(err: unknown, transport: Transport | undefined): boolean {
  return err instanceof SdkHttpError && err.status === 404 && transport instanceof StreamableHTTPClientTransport && transport.sessionId !== undefined;
}

export class RemoteCalls<C extends Connection> {
  private readonly running = new WeakMap<Client, Set<Promise<unknown>>>();

  constructor(private readonly connections: Connections<C>) {}

  async request(id: string, opts: { timeoutMs?: number }, send: Send<C>, target: (rt: C) => CallTarget = () => ({ key: undefined, policy: "auto" })): Promise<unknown> {
    const { connections } = this;
    const start = connections.now();
    const instance = connections.instanceOf(id);
    const first = await connections.ready(id, opts);
    const { transport } = first.rt;
    const wanted = target(first.rt);
    try {
      return await this.tracked(id, first, send);
    } catch (err: unknown) {
      if (!sessionEnded(err, transport)) throw err;
      if (connections.current(id) === first.rt) {
        connections.drop(id);
        this.closeWhenIdle(first.client);
      }
      const again = await connections.ready(id, opts.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs - (connections.now() - start) });
      if (connections.instanceOf(id) !== instance || !repeatAllowed(wanted, target(again.rt))) throw err;
      return this.tracked(id, again, send);
    }
  }

  private async tracked(id: string, ready: ReadyClient<C>, send: Send<C>): Promise<unknown> {
    const { connections } = this;
    const { rt, client, timeout } = ready;
    const start = connections.now();
    const isCurrent = (): boolean => connections.current(id) === rt && rt.client === client;
    const calls = this.running.get(client) ?? new Set();
    this.running.set(client, calls);
    const sent = send(ready);
    calls.add(sent);
    try {
      return await sent;
    } catch (err: unknown) {
      if (isCurrent() && connections.isRefusal(err)) {
        const left = Math.min(connections.confirmTimeoutMs(), timeout - (connections.now() - start));
        if ((await this.refusesEverything(client, left)) && isCurrent()) {
          markRefused(rt, connections.now(), connections.hasOwnKey(id), err);
          this.closeWhenIdle(client);
        }
      }
      throw err;
    } finally {
      calls.delete(sent);
    }
  }

  private async refusesEverything(client: Client, timeout: number): Promise<boolean> {
    if (timeout <= 0) return false;
    try {
      await client.listTools(undefined, { timeout });
      return false;
    } catch (err: unknown) {
      return this.connections.isRefusal(err);
    }
  }

  private closeWhenIdle(client: Client): void {
    background(Promise.allSettled(this.running.get(client) ?? []).then(() => client.close()), "connectors");
  }
}
