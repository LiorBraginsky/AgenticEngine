/**
 * Daemon access shared by every overlay window: the loopback HTTP base and the per-install
 * token, read Rust-side (read_auth_token) at most once per window. The token rides the
 * Authorization header (HTTP, ADR-0013) or Sec-WebSocket-Protocol (WS) only — never logged,
 * never in a URL. Each window keeps its own failure UX: this module only reads.
 */
import { invoke } from "@tauri-apps/api/core";

/** The daemon's loopback HTTP origin (it binds loopback only), from the daemon address contract. */
export { DAEMON_HTTP_BASE } from "@agentic/contracts";

/**
 * Memoised, trimmed token reader over `read`. A rejected read clears the memo, so a later
 * call retries (e.g. the engine was installed after the window opened). An empty token is
 * returned as "" — callers decide what that means.
 */
export function createAuthTokenReader(read: () => Promise<string>): () => Promise<string> {
  let memo: Promise<string> | undefined;
  return () => {
    memo ??= read().then(
      (t) => t.trim(),
      (err: unknown) => {
        memo = undefined;
        throw err;
      },
    );
    return memo;
  };
}

export const readAuthToken = createAuthTokenReader(() => invoke<string>("read_auth_token"));
