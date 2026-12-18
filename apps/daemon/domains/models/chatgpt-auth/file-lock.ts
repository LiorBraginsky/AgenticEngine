/**
 * Where the ChatGPT token lock lives. The lock itself is the kernel's (`acquireLock`): the
 * sign-in CLI and every daemon take it before they refresh or write the record, so a spent
 * refresh token is never used twice (OpenAI answers `refresh_token_reused` and the user must
 * sign in again).
 *
 * The path is keyed to the Keychain item, not to the data dir: daemons started with different
 * AGENTIC_DATA_DIR values still share one record, so they must share one lock.
 */
import { homeDir } from "@agentic/kernel";
import { join } from "node:path";

/** The domain's own lock tests take the lock from here, next to the path they test. */
export { acquireLock } from "@agentic/kernel";

/** The one lock path the CLI and every daemon share for one Keychain service. */
export function chatgptLockPath(service: string, home: string = homeDir()): string {
  return join(home, ".agentic-engine", "locks", `${service}.chatgpt-oauth.lock`);
}
