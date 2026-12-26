import { test, expect, afterAll } from "bun:test";
import { tmpdir } from "node:os";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { VOICE_LANGUAGES, VoiceSampleReply } from "@agentic/contracts";
import { TokenStore } from "@agentic/kernel";
import { SETTINGS_FILENAME } from "./store.js";

const dataDir = mkdtempSync(join(tmpdir(), "voice-settings-"));
const loadsFile = join(dataDir, "loads.jsonl");
let server: ReturnType<typeof import("../../src/index.js").startDaemon> | undefined;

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

async function start(): Promise<NonNullable<typeof server>> {
  process.env.AGENTIC_DATA_DIR = dataDir;
  const { startDaemon } = await import("../../src/index.js");
  return startDaemon(0, undefined, undefined, null, {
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
}

interface Load {
  tts: Record<string, string>;
  added: string[];
  speakers: Record<string, string>;
}

async function load(n: number): Promise<Load> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const lines = existsSync(loadsFile) ? readFileSync(loadsFile, "utf8").split("\n").slice(0, -1) : [];
    const line = lines[n];
    if (line !== undefined) return JSON.parse(line) as Load;
    if (Date.now() > deadline) throw new Error(`the worker got ${lines.length} load requests`);
    await Bun.sleep(20);
  }
}

test("an old settings file keeps each language's voice, a changed one included", async () => {
  const loads: Load[] = [];
  for (const replyLanguage of ["uk", "ru", "en"]) {
    writeFileSync(
      join(dataDir, SETTINGS_FILENAME),
      JSON.stringify({ version: 1, voice: { enabled: true, replyLanguage, tts: { uk: "holos-uk", en: "macos-say", ru: "qwen3-tts-ru" } } }),
    );
    server = await start();
    loads.push(await load(loads.length));
    if (loads.length < 3) await server.stop(true);
  }
  const [ukrainian, russian, english] = loads.map((l) => l.tts);
  expect(ukrainian).toEqual({ uk: "holos-uk" });
  expect(russian).toEqual({ ru: "qwen3-tts-ru" });
  expect(Object.keys(english!)).toHaveLength(VOICE_LANGUAGES.length - 2);
  expect([...new Set(Object.values(english!))]).toEqual(["macos-say"]);
  for (const l of loads) {
    expect(l.added).toEqual(["en", "ru", "uk"]);
    expect(l.speakers).toEqual({ "qwen3-tts-ru": "serena" });
  }
});

test("the voice chosen for a model reaches the worker, the model's own default when nothing is chosen", async () => {
  await server?.stop(true);
  const said: Record<string, string>[] = [];
  for (const speakers of [undefined, { pokka: "en-us-m" }]) {
    writeFileSync(join(dataDir, SETTINGS_FILENAME), JSON.stringify({ version: 1, voice: { enabled: true, tts: { languages: { uk: "pokka" } }, speakers } }));
    server = await start();
    said.push((await load(said.length + 3)).speakers);
    if (said.length === 1) await server.stop(true);
  }
  expect(said).toEqual([{ pokka: "uk" }, { pokka: "en-us-m" }]);
});

test("Settings can play a voice of a model that has several", async () => {
  server ??= await start();
  const ask = async (query: string): Promise<VoiceSampleReply> => {
    const res = await fetch(`http://127.0.0.1:${server!.port}/settings/voice-sample?${query}`, { headers: { authorization: `Bearer ${new TokenStore(dataDir).token()}` } });
    return VoiceSampleReply.parse(await res.json());
  };
  expect(await ask("model=pokka&voice=pl")).toMatchObject({ ok: true, type: "audio/mpeg" });
  expect(await ask("model=pokka&voice=..%2F..%2Fpl")).toEqual({ ok: false, reason: "unavailable" });
});
