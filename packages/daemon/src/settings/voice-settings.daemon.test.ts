/**
 * Producer → consumer: a settings.json in the OLD voice shape, read by the real daemon, reaches the
 * voice worker's load request as the resolved per-language map (spec settings-voice-one-default).
 * The worker is a stand-in that records each load request; prewarm sends the first one.
 */
import { test, expect, afterAll } from "bun:test";
import { tmpdir } from "node:os";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SETTINGS_FILENAME } from "./store.js";

const dataDir = mkdtempSync(join(tmpdir(), "voice-settings-"));
const loadsFile = join(dataDir, "loads.jsonl");
let server: { stop(force?: boolean): Promise<void> | void } | undefined;

const savedDataDir = process.env.AGENTIC_DATA_DIR;
afterAll(async () => {
  await server?.stop(true);
  if (savedDataDir === undefined) delete process.env.AGENTIC_DATA_DIR;
  else process.env.AGENTIC_DATA_DIR = savedDataDir;
  rmSync(dataDir, { recursive: true, force: true });
});

const WORKER = [
  "import json, sys",
  "out = open(sys.argv[1], 'a')",
  "print(json.dumps({'ev': 'ready'}), flush=True)",
  "for line in sys.stdin:",
  "    m = json.loads(line)",
  "    if m.get('op') == 'load':",
  "        out.write(json.dumps(m) + '\\n'); out.flush()",
  "    print(json.dumps({'id': m['id'], 'ok': True}), flush=True)",
].join("\n");

test("an old settings file: untouched voices become the universal one, a changed voice stays for its language", async () => {
  // What the store wrote before 2026-12-10: all three per-language voices, English changed by the user.
  writeFileSync(
    join(dataDir, SETTINGS_FILENAME),
    JSON.stringify({ version: 1, voice: { enabled: true, tts: { uk: "holos-uk", en: "macos-say", ru: "qwen3-tts-ru" } } }),
  );
  // The daemon finds its data dir in process.env (resolveDataDir), like the other daemon tests.
  process.env.AGENTIC_DATA_DIR = dataDir;
  const { startDaemon } = await import("../index.js");
  server = startDaemon(0, undefined, undefined, null, {
    env: {
      ...process.env,
      AGENTIC_DATA_DIR: dataDir,
      LLM_PROVIDER: "mock",
      EMBEDDING_PROVIDER: "none",
      AGENTIC_VOICE: "1",
      AGENTIC_VOICE_PREWARM: "1",
      AGENTIC_VOICE_WORKER_CMD: JSON.stringify(["python3", "-c", WORKER, loadsFile]),
    },
    keyStatus: () => "missing",
  });
  const deadline = Date.now() + 10_000;
  while (!existsSync(loadsFile) || readFileSync(loadsFile, "utf8").trim() === "") {
    if (Date.now() > deadline) throw new Error("the worker never got a load request");
    await Bun.sleep(20); // polling with a deadline, not waiting a fixed time
  }
  const first = JSON.parse(readFileSync(loadsFile, "utf8").trim().split("\n")[0]!) as { tts: unknown };
  expect(first.tts).toEqual({ uk: "zonos3-mini", en: "macos-say", ru: "zonos3-mini" });
});
