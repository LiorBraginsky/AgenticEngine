import { invoke } from "@tauri-apps/api/core";

export { DAEMON_HTTP_BASE } from "@agentic/contracts";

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
