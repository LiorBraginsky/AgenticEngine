import { pathOf } from "@agentic/contracts";
import { createDaemonClient } from "@agentic/daemon-client";
import { background } from "./lifecycle/background.js";

export type ShellState = "no-token" | "unreachable" | "unauthorized" | "connected";

export interface MemoryCheckResult {
  state: ShellState;
  detail?: string;
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

const THREADS_PATH = pathOf("memory.threads");

function threadCount(body: unknown): number {
  const threads = (body as { threads?: unknown }).threads;
  return Array.isArray(threads) ? threads.length : 0;
}

export async function runMemoryCheck(
  fetchFn: FetchLike,
  url: string,
  token: string,
  timeoutMs = 2500,
): Promise<MemoryCheckResult> {
  const baseUrl = url.endsWith(THREADS_PATH) ? url.slice(0, -THREADS_PATH.length) : url;
  const client = createDaemonClient({ fetchFn: (u, init = {}) => fetchFn(u, init), baseUrl, token });
  const read = async (res: Response): Promise<number> => (res.ok ? threadCount(await res.json()) : 0);
  const sent = await client.send("memory.threads", undefined, { timeoutMs, read });
  if (sent.kind !== "response") return { state: "unreachable" };
  if (sent.status === 401) return { state: "unauthorized" };
  if (!sent.ok) return { state: "unreachable", detail: `HTTP ${sent.status}` };
  const n = sent.value;
  return { state: "connected", detail: `${n} thread${n === 1 ? "" : "s"}` };
}

export interface MemoryLivenessDeps {
  fetchFn: FetchLike;
  url: string;
  token: string;
  onState: (state: ShellState, detail?: string) => void;
  intervalMs?: number;
  timeoutMs?: number;
  setIntervalFn?: (cb: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearIntervalFn?: (h: ReturnType<typeof setInterval>) => void;
  isHidden?: () => boolean;
}

export interface MemoryLiveness {
  start: () => void;
  checkNow: () => void;
  stop: () => void;
}

const DEFAULT_INTERVAL_MS = 3000;

export function createMemoryLiveness(deps: MemoryLivenessDeps): MemoryLiveness {
  const intervalMs = deps.intervalMs ?? DEFAULT_INTERVAL_MS;
  const setIntervalFn = deps.setIntervalFn ?? ((cb, ms) => setInterval(cb, ms));
  const clearIntervalFn = deps.clearIntervalFn ?? ((h) => clearInterval(h));

  let inFlight = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  async function check(): Promise<void> {
    if (inFlight) return;
    inFlight = true;
    try {
      const result = await runMemoryCheck(deps.fetchFn, deps.url, deps.token, deps.timeoutMs);
      deps.onState(result.state, result.detail);
    } finally {
      inFlight = false;
    }
  }

  return {
    start(): void {
      background(check(), "memory-liveness");
      timer = setIntervalFn(() => {
        if (deps.isHidden?.() === true) return;
        background(check(), "memory-liveness");
      }, intervalMs);
    },
    checkNow(): void {
      background(check(), "memory-liveness");
    },
    stop(): void {
      if (timer !== undefined) clearIntervalFn(timer);
      timer = undefined;
    },
  };
}
