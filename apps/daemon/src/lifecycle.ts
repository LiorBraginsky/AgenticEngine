/**
 * Process lifecycle for the daemon when the Mac app runs it as a bundled sidecar.
 *
 * Two ways the daemon must end with the app:
 *  - the app quits normally and sends SIGTERM: stop the server (closes sockets, kills connector
 *    children, stops the embedding drain) and exit;
 *  - the app dies without a clean quit (crash, force-quit, `panic = "abort"`): the daemon is
 *    reparented and would keep port 7777, so the next launch could not start its own. The shell
 *    passes its pid in AGENTIC_PARENT_PID and the daemon exits once its parent is no longer it.
 *
 * Run standalone (`bun run dev`), AGENTIC_PARENT_PID is unset and nothing here watches a parent.
 */
import { parentProcessId } from "@agentic/kernel";

/** A positive integer pid from AGENTIC_PARENT_PID, else null (unset or garbage: no watch). */
export function parseParentPid(raw: string | undefined): number | null {
  if (raw === undefined || !/^\d+$/.test(raw.trim())) return null;
  const pid = Number(raw.trim());
  return Number.isSafeInteger(pid) && pid > 1 ? pid : null;
}

/**
 * AGENTIC_DAEMON_PORT, for tests that run the real entry point (0 = any free port). The app
 * and the overlay always use 7777, so nothing else should set it. Null when unset or invalid.
 */
export function parseDaemonPort(raw: string | undefined): number | null {
  if (raw === undefined || !/^\d+$/.test(raw.trim())) return null;
  const port = Number(raw.trim());
  return port <= 65535 ? port : null;
}

/** Add `p` to `pending` until it settles; returns `p`. */
export function trackPending<T>(pending: Set<Promise<unknown>>, p: Promise<T>): Promise<T> {
  pending.add(p);
  const forget = (): void => void pending.delete(p);
  p.then(forget, forget);
  return p;
}

/** Wait until every tracked promise has settled, including ones added while waiting. One
 *  macrotask first, so close handlers that a server stop has just scheduled get to register. */
export async function settlePending(pending: Set<Promise<unknown>>): Promise<void> {
  await new Promise((r) => setTimeout(r, 0));
  while (pending.size > 0) await Promise.allSettled([...pending]);
}

export interface WatchParentOptions {
  parentPid: number;
  /** Called when the parent is gone. Called at most once. */
  onGone: () => void;
  /** Our current parent pid; when it is no longer `parentPid` the app has gone. */
  currentParentPid?: () => number;
  intervalMs?: number;
  /** Repeating-timer seam for tests; returns a cancel function. */
  every?: (fn: () => void, ms: number) => () => void;
}

/** setInterval, unref'd so the watch never holds the process open. */
function unrefInterval(fn: () => void, ms: number): () => void {
  const t = setInterval(fn, ms);
  t.unref?.();
  return () => clearInterval(t);
}

/** Poll the parent; returns a stop function. */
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
  check(); // the parent may already be gone by the time we start
  if (!fired) cancel = (opts.every ?? unrefInterval)(check, opts.intervalMs ?? 2000);
  return () => cancel();
}

export const SHUTDOWN_TIMEOUT_MS = 8000;

export interface ShutdownDeps {
  /** Stops the server and everything it owns. */
  stop: () => Promise<void>;
  exit: (code: number) => void;
  /** Exit anyway after this long if stop() hangs (default 8 s: a dismiss may be mid-distill).
   *  Keep it below the shell's STOP_GRACE (sidecar.rs) so our ordered exit wins the race. */
  timeoutMs?: number;
  log?: (msg: string) => void;
}

/** An idempotent shutdown: the first call stops and exits, later calls do nothing. */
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
