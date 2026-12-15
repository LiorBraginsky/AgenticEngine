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

const removeTempHome = (): void => rmSync(tempHome, { recursive: true, force: true });
afterAll(removeTempHome);
process.on("exit", removeTempHome);

// Before anything below imports node:os, so their `homedir` binding is this one.
const os = { ...realOs, homedir: (): string => process.env.HOME || tempHome };
mock.module("node:os", () => ({ ...os, default: os }));
mock.module("os", () => ({ ...os, default: os }));

const { installKeychainGuard } = await import("./keychain-guard.js");
installKeychainGuard();

const { _installTestKeychain } = await import("../packages/daemon/src/secrets/cloud-secrets.js");
const { createFakeKeychain } = await import("./fake-keychain.js");
_installTestKeychain(createFakeKeychain());
