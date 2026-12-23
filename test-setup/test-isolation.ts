import { afterAll, mock } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import * as realOs from "node:os";
import { join } from "node:path";

Object.defineProperty(globalThis, Symbol.for("agentic.test-isolation"), { value: true });

const tempHome = mkdtempSync(join(realOs.tmpdir(), "agentic-test-home-"));
process.env.HOME = tempHome;
process.env.AGENTIC_DATA_DIR = join(tempHome, ".agentic-engine");
process.env.MEMORY_PROVIDER ??= "dumb-tail";

const removeTempHome = (): void => rmSync(tempHome, { recursive: true, force: true });
afterAll(removeTempHome);
process.on("exit", removeTempHome);

const os = { ...realOs, homedir: (): string => process.env.HOME || tempHome };
mock.module("node:os", () => ({ ...os, default: os }));
mock.module("os", () => ({ ...os, default: os }));

await import("./child-isolation.js");
(await import("./keychain-guard.js")).setKeychainHome(realOs.userInfo().homedir);
