import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { daemonEnv } from "../../../test-setup/daemon-env.js";

const SCRIPTS = import.meta.dir;
let home: string;
let cwd: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "script-home-")));
  cwd = realpathSync(mkdtempSync(join(tmpdir(), "script-cwd-")));
});
afterEach(() => {
  for (const d of [home, cwd]) rmSync(d, { recursive: true, force: true });
});

async function runScript(name: string, dataDir: string, port = 1): Promise<string> {
  const proc = Bun.spawn([process.execPath, resolve(SCRIPTS, name)], {
    cwd,
    env: daemonEnv({ home, dataDir, port }),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return out + err;
}

test.each(["migrate-distiller-v2.ts", "backfill-embeddings.ts", "embed-probe.ts"])("%s works on the engine's data folder, also when it is set by AGENTIC_DATA_DIR", async (name) => {
  const chosen = join(home, "elsewhere");
  expect(await runScript(name, chosen)).toContain(`data dir: ${chosen}\n`);
  expect(readdirSync(home)).not.toContain(".agentic-engine");
  expect(await runScript(name, "")).toContain(`data dir: ${join(home, ".agentic-engine")}\n`);
});

test("test-client signs in with the token of the engine's data folder when AGENTIC_DATA_DIR is empty", async () => {
  mkdirSync(join(home, ".agentic-engine"), { mode: 0o700 });
  const offered: (string | null)[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) => {
      offered.push(req.headers.get("sec-websocket-protocol"));
      return new Response("refused", { status: 401 });
    },
  });
  try {
    await runScript("test-client.ts", "", server.port);
  } finally {
    await server.stop(true);
  }
  expect(readdirSync(cwd)).toEqual([]);
  expect(offered).toEqual([readFileSync(join(home, ".agentic-engine", "auth-token"), "utf8").trim()]);
});
