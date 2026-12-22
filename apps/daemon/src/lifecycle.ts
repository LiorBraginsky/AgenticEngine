import { parentProcessId } from "@agentic/kernel";

export function parseParentPid(raw: string | undefined): number | null {
  if (raw === undefined || !/^\d+$/.test(raw.trim())) return null;
  const pid = Number(raw.trim());
  return Number.isSafeInteger(pid) && pid > 1 ? pid : null;
}

export function parseDaemonPort(raw: string | undefined): number | null {
  if (raw === undefined || !/^\d+$/.test(raw.trim())) return null;
  const port = Number(raw.trim());
  return port <= 65535 ? port : null;
}

export function trackPending<T>(pending: Set<Promise<unknown>>, p: Promise<T>): Promise<T> {
  pending.add(p);
  const forget = (): void => void pending.delete(p);
  p.then(forget, forget);
  return p;
}

export async function settlePending(pending: Set<Promise<unknown>>): Promise<void> {
  await new Promise((r) => setTimeout(r, 0));
  while (pending.size > 0) await Promise.allSettled([...pending]);
}

export interface WatchParentOptions {
  parentPid: number;
  onGone: () => void;
  currentParentPid?: () => number;
  intervalMs?: number;
  every?: (fn: () => void, ms: number) => () => void;
}

function unrefInterval(fn: () => void, ms: number): () => void {
  const t = setInterval(fn, ms);
  t.unref?.();
  return () => clearInterval(t);
}

export function watchParent(opts: WatchParentOptions): () => void {
  const current = opts.currentParentPid ?? parentProcessId;
  let fired = false;
  let cancel: () => void = () => {};
  const check = (): void => {
    if (fired || current() === opts.parentPid) return;
    fired = true;
    cancel();
    opts.onGone();
  };
  check();
  if (!fired) cancel = (opts.every ?? unrefInterval)(check, opts.intervalMs ?? 2000);
  return () => cancel();
}

export const SHUTDOWN_TIMEOUT_MS = 8000;

export interface ShutdownDeps {
  stop: () => Promise<void>;
  exit: (code: number) => void;
  timeoutMs?: number;
  log?: (msg: string) => void;
}

export function makeShutdown(deps: ShutdownDeps): (reason: string) => Promise<void> {
  let started = false;
  return async (reason) => {
    if (started) return;
    started = true;
    (deps.log ?? console.log)(`[daemon] shutting down (${reason})`);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), deps.timeoutMs ?? SHUTDOWN_TIMEOUT_MS);
    });
    let code = 0;
    try {
      const r = await Promise.race([deps.stop().then(() => "ok" as const), deadline]);
      if (r === "timeout") code = 1;
    } catch (err) {
      console.error("[daemon] error while stopping:", err);
      code = 1;
    } finally {
      clearTimeout(timer);
    }
    deps.exit(code);
  };
}
