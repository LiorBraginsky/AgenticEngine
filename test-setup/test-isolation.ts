/**
 * Bun test preload (bunfig.toml), first in the list: no test reaches the real Keychain or the
 * real home folder, whatever it does.
 *
 *   1. HOME and AGENTIC_DATA_DIR point into a fresh temporary folder, removed when the run ends.
 *      os.homedir() follows process.env.HOME (as in Node; Bun reads HOME once at startup), so
 *      code that calls homedir() lands there too. A test that needs its own folder sets its own.
 *   2. Spawning `security` throws (test-setup/keychain-guard.ts).
 *   3. Every secrets store that is not handed a backend uses the in-memory fake
 *      (test-setup/fake-keychain.ts), one set of items per test file.
 *   4. Memory distills with the deterministic, offline "dumb-tail" provider unless a test names
 *      another in MEMORY_PROVIDER (the app never picks it on its own). Children started with
 *      this process's env inherit it.
 *   2 and 3 come from test-setup/child-isolation.ts, which every child process a test starts
 *   preloads too (through BUN_OPTIONS), with this process's temporary HOME unless the test
 *   gives the child its own.
 *
 * Only `bun test` loads this file; the app and `bun run dev` never do.
 */
import { afterAll, mock } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import * as realOs from "node:os";
import { join } from "node:path";

const tempHome = mkdtempSync(join(realOs.tmpdir(), "agentic-test-home-"));
process.env.HOME = tempHome;
process.env.AGENTIC_DATA_DIR = join(tempHome, ".agentic-engine");
process.env.MEMORY_PROVIDER ??= "dumb-tail";

const removeTempHome = (): void => rmSync(tempHome, { recursive: true, force: true });
afterAll(removeTempHome);
process.on("exit", removeTempHome);

// Before anything below imports node:os, so their `homedir` binding is this one.
const os = { ...realOs, homedir: (): string => process.env.HOME || tempHome };
mock.module("node:os", () => ({ ...os, default: os }));
mock.module("os", () => ({ ...os, default: os }));

// The guard and the fake Keychain, shared with every child process (test-setup/child-isolation.ts).
await import("./child-isolation.js");
// The opted-in Keychain test needs the login Keychain, which macOS finds through HOME.
// userInfo() reads the account, not HOME.
(await import("./keychain-guard.js")).setKeychainHome(realOs.userInfo().homedir);
