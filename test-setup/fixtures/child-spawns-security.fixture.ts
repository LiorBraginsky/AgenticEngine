import { testKeychain } from "../../apps/daemon/domains/secrets/index.js";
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
    Bun.spawnSync(["/usr/bin/security", "find-generic-password", "-s", "agentic-engine", "-a", `child-probe-${crypto.randomUUID()}`]);
  } catch (err: unknown) {
    refusal = err instanceof Error ? err.message : String(err);
  }
  report({ guard: true, refusal, fake: testKeychain() !== undefined, home: process.env.HOME, dataDir: process.env.AGENTIC_DATA_DIR });
}
