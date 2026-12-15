/**
 * Run by test-isolation.test.ts as a plain `bun` child (no bun:test, no bunfig preload): tries
 * to read service agentic-engine through /usr/bin/security and reports what happened. With
 * `--grandchild` it first starts itself again, with an env of its own that has no BUN_OPTIONS,
 * and reports that run instead, so the parent sees what a grandchild gets.
 *
 * It spawns only after checking the guard is installed here; without it, it reports and stops.
 */
import { testKeychain } from "../../packages/daemon/src/secrets/cloud-secrets.js";
import { keychainGuardInstalled } from "../keychain-guard.js";

const report = (fields: Record<string, unknown>): void => {
  process.stdout.write(`CHILD_ISOLATION ${JSON.stringify(fields)}\n`);
};

if (process.argv.includes("--grandchild")) {
  const child = Bun.spawnSync([process.execPath, import.meta.path], { env: { PATH: process.env.PATH }, stdout: "pipe", stderr: "pipe" });
  process.stdout.write(new TextDecoder().decode(child.stdout));
} else if (!keychainGuardInstalled()) {
  report({ guard: false, fake: testKeychain() !== undefined, home: process.env.HOME });
} else {
  let refusal = "";
  try {
    // An account no Keychain holds: a read that misses, were it ever to run.
    Bun.spawnSync(["/usr/bin/security", "find-generic-password", "-s", "agentic-engine", "-a", `child-probe-${crypto.randomUUID()}`]);
  } catch (err: unknown) {
    refusal = err instanceof Error ? err.message : String(err);
  }
  report({ guard: true, refusal, fake: testKeychain() !== undefined, home: process.env.HOME, dataDir: process.env.AGENTIC_DATA_DIR });
}
