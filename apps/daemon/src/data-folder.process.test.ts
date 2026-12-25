import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { daemonEnv } from "../../../test-setup/daemon-env.js";

const ENTRY = join(import.meta.dir, "index.ts");
let home: string;
beforeEach(() => { home = realpathSync(mkdtempSync(join(tmpdir(), "data-folder-"))); });
afterEach(() => rmSync(home, { recursive: true, force: true }));

const mode = (path: string): string => (statSync(path).mode & 0o777).toString(8);

function sharedFolder(path: string): string {
  mkdirSync(path, { recursive: true });
  chmodSync(path, 0o755);
  return path;
}

async function startOnce(dataDir: string): Promise<void> {
  const proc = Bun.spawn(["bun", ENTRY], { env: daemonEnv({ home, dataDir, port: 0 }), stdout: "pipe", stderr: "ignore" });
  try {
    let out = "";
    const text = new TextDecoder();
    for await (const chunk of proc.stdout) {
      out += text.decode(chunk, { stream: true });
      if (out.includes("[daemon] listening on")) return;
    }
    throw new Error(`the daemon ended before it listened: ${out}`);
  } finally {
    proc.kill("SIGKILL");
    await proc.exited;
  }
}

test("each start closes Engine's data folder to other accounts, for an existing install too", async () => {
  const folder = join(home, ".agentic-engine");
  await startOnce("");
  expect(mode(folder)).toBe("700");
  chmodSync(folder, 0o755);
  await startOnce("");
  expect(mode(folder)).toBe("700");
}, 30_000);

test("a chosen data folder is created private", async () => {
  const chosen = join(home, "chosen");
  await startOnce(chosen);
  expect(mode(chosen)).toBe("700");
}, 30_000);

test("a chosen folder that was already there keeps its rights, also behind a link named like Engine's folder", async () => {
  const shared = sharedFolder(join(home, "shared"));
  await startOnce(shared);
  expect(mode(shared)).toBe("755");
  symlinkSync(shared, join(home, ".agentic-engine"));
  await startOnce(`${home}/.agentic-engine/`);
  expect(mode(shared)).toBe("755");
}, 30_000);
