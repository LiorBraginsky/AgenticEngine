import { afterAll, afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, getBrowser, STOP_GRACE_MS } from "./harness.js";

const T = 60_000;
const PLANTED_KEY = "sk-test-planted-not-a-real-key";
const SettingsReplySchema = z.object({ status: z.object({ keys: z.array(z.object({ name: z.string(), state: z.string() })) }) });

const undo: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  const failed: unknown[] = [];
  for (const step of undo.splice(0).toReversed()) {
    try {
      await step();
    } catch (e) {
      failed.push(e);
    }
  }
  if (failed.length > 0) throw failed[0];
}, CLEANUP_LIMIT_MS);
afterAll(closeBrowser);

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  undo.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function setEnv(name: "HOME" | "PATH", value: string): void {
  const before = process.env[name];
  process.env[name] = value;
  undo.push(() => {
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  });
}

async function start(opts: Parameters<typeof Engine.start>[0]): Promise<Engine> {
  const engine = await Engine.start(opts);
  undo.push(() => engine.stop());
  return engine;
}

test("stopping an engine that was given a HOME removes its own scratch folder and leaves that HOME", async () => {
  const home = tempDir("e2e-given-home-");
  writeFileSync(join(home, "keep.txt"), "mine");
  await getBrowser();
  setEnv("HOME", home);
  const e = await start({ realHome: true, env: { UV_OFFLINE: "1", HF_HUB_OFFLINE: "1" } });
  expect(e.home).toBe(home);
  const scratch = dirname(e.dataDir);
  expect(existsSync(scratch)).toBe(true);
  await e.stop();
  expect(existsSync(scratch)).toBe(false);
  expect(existsSync(join(home, "keep.txt"))).toBe(true);
  expect(readFileSync(join(home, "keep.txt"), "utf8")).toBe("mine");
}, T);

test("a .env in the folder the daemon starts in does not give it a key", async () => {
  const startFolder = tempDir("e2e-start-folder-");
  const bin = tempDir("e2e-bun-");
  const started = join(bin, "daemon-started");
  writeFileSync(join(startFolder, ".env"), `OPENAI_API_KEY=${PLANTED_KEY}\n`);
  writeFileSync(
    join(bin, "bun"),
    `#!/bin/sh\ncase "$*" in *apps/daemon/src/index.ts*) cd "${startFolder}" && pwd > "${started}";; esac\nexec "${process.execPath}" "$@"\n`,
  );
  chmodSync(join(bin, "bun"), 0o755);
  setEnv("PATH", `${bin}:${process.env.PATH ?? ""}`);
  const e = await start({});
  expect(existsSync(started)).toBe(true);
  const res = await fetch(`http://127.0.0.1:${e.port}/settings`, { headers: { authorization: `Bearer ${e.token}`, origin: "http://localhost:1420" } });
  expect(res.status).toBe(200);
  const view = SettingsReplySchema.parse(await res.json());
  expect(view.status.keys.find((k) => k.name === "OPENAI_API_KEY")?.state).toBe("missing");
}, T);

test("a daemon that ignores SIGTERM is killed, its scratch folder goes, and stopping it says what happened", async () => {
  const deaf = join(tempDir("e2e-deaf-"), "deaf.ts");
  writeFileSync(
    deaf,
    `const on = process.on.bind(process);
process.on("SIGTERM", () => console.log("heard SIGTERM and stayed"));
process.on = ((event, listener) => (event === "SIGTERM" ? process : on(event, listener))) as typeof process.on;
`,
  );
  const e = await Engine.start({ env: { BUN_OPTIONS: `--preload=${deaf}` } });
  await expect(e.stop()).rejects.toThrow(/did not quit within \d+ ms of SIGTERM and was killed[^]*heard SIGTERM and stayed/);
  expect(existsSync(dirname(e.dataDir))).toBe(false);
  await expect(fetch(`http://127.0.0.1:${e.port}/`)).rejects.toThrow();
  expect(CLEANUP_LIMIT_MS).toBeGreaterThan(STOP_GRACE_MS * 2);
}, T);

test("a daemon that quits with an error code is reported when it is stopped", async () => {
  const failing = join(tempDir("e2e-failing-"), "failing.ts");
  writeFileSync(failing, `process.prependListener("SIGTERM", () => process.exit(1));\n`);
  const e = await Engine.start({ env: { BUN_OPTIONS: `--preload=${failing}` } });
  await expect(e.stop()).rejects.toThrow("could not stop cleanly and exited with code 1");
  expect(existsSync(dirname(e.dataDir))).toBe(false);
}, T);

test("an answer still being passed on while an engine stops fails no test", async () => {
  const e = await start({ llmProvider: null });
  const asked = Promise.withResolvers<void>();
  const closing = Promise.withResolvers<void>();
  const passedOn = Promise.withResolvers<unknown>();
  await e.context.route((u) => u.pathname === "/slow", async (route) => {
    const response = await route.fetch({ url: `http://127.0.0.1:${e.port}/health` });
    asked.resolve();
    await closing.promise;
    await response.dispose();
    const sent = route.fulfill({ response });
    void sent.then(() => passedOn.resolve("sent"), (err: unknown) => passedOn.resolve(err));
    return sent;
  });
  const page = await e.open("main", "index.html");
  await page.evaluate("void fetch('/slow').catch(() => undefined)");
  await asked.promise;
  const close = e.context.close.bind(e.context);
  e.context.close = async () => {
    closing.resolve();
    await passedOn.promise;
    await close();
  };
  await e.stop();
  expect(String(await passedOn.promise)).toMatch(/disposed|already handled/);
}, T);

test("a page never reaches an Engine that really runs here, not even while its own test engine stops", async () => {
  const e = await start({ llmProvider: null });
  const held = Promise.withResolvers<void>();
  await e.context.route((u) => u.pathname === "/held", () => { held.resolve(); });
  const page = await e.open("main", "index.html");
  const refused = page.waitForEvent("requestfailed", (r) => r.url().endsWith("/held"));
  await page.evaluate("void fetch('http://127.0.0.1:7777/held', { mode: 'no-cors' }).catch(() => undefined)");
  await held.promise;
  const close = e.context.close.bind(e.context);
  e.context.close = async () => {
    await refused;
    await close();
  };
  await e.stop();
  expect((await refused).failure()?.errorText).toBe("net::ERR_NAME_NOT_RESOLVED");
}, T);
