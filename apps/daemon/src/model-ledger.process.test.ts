import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "@agentic/kernel";
import { daemonEnv } from "../../../test-setup/daemon-env.js";
import { turnFactsOn } from "../../../test-setup/facts-on.js";
import { fakeOpenAIFetch } from "../../../test-setup/model-fakes/fake-openai-fetch.js";
import { MemoryStore } from "../domains/memory/index.js";
import { SqliteRitualStore } from "../domains/rituals/index.js";
import { seedTestToken } from "./test-token.js";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function until(cond: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 15_000;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(20);
  }
}

test("the real daemon saves conversation, memory and ritual calls, and a call cut by kill -9 stays open", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "model-ledger-daemon-"));
  cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const token = seedTestToken(dataDir);
  turnFactsOn(dataDir);
  new MemoryStore({ dataDir }).close();
  const rituals = new SqliteRitualStore({ dataDir });
  rituals.addCommitment({ text: "send the plan", dueAt: null, runId: null, prepare: true }, Date.now());
  rituals.close();
  const db = openDb(join(dataDir, "memory.sqlite"));
  cleanups.push(() => db.close());
  const schema = () => db.query("SELECT name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name").all() as { name: string; sql: string }[];
  const oldBuild = schema();
  expect(oldBuild.map((o) => o.name)).not.toContain("model_calls");

  const answer = fakeOpenAIFetch([{ text: "[]", usage: { prompt: 7, completion: 3 } }]);
  let hanging = false;
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      if (!req.url.endsWith("/chat/completions")) return new Response(null, { status: 404 });
      const body = await req.text();
      if (hanging) return new Promise<Response>(() => {});
      return answer.fetch(req.url, { method: "POST", body });
    },
  });
  cleanups.push(() => provider.stop(true));

  const env = daemonEnv({ home: homedir(), dataDir, port: 0 }, {
    LLM_PROVIDER: "llm",
    AGENTIC_MODEL_BRAIN: "openai-compat:main@near",
    AGENTIC_MODEL_MEMORY: "openai-compat:small@near",
    AGENTIC_PROVIDER_NEAR_BASE_URL: `http://127.0.0.1:${provider.port}/v1`,
  });
  const daemon = Bun.spawn(["bun", join(import.meta.dir, "index.ts")], { env, stdout: "pipe", stderr: "ignore" });
  cleanups.push(() => daemon.kill("SIGKILL"));
  let out = "";
  const pump = (async () => {
    for await (const part of daemon.stdout) out += new TextDecoder().decode(part);
  })();
  const listening = /listening on ws:\/\/\S+:(\d+)\s/;
  await until(() => listening.test(out), "the daemon to listen");
  const port = Number(listening.exec(out)?.[1]);

  const say = (text: string): { ended: Promise<void>; ws: WebSocket } => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { Origin: "tauri://localhost" }, protocols: [token] });
    cleanups.push(() => ws.close());
    ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "session_start", trigger: "user", text, client_session_id: crypto.randomUUID() })));
    const ended = new Promise<void>((resolve) => {
      ws.addEventListener("message", (e: MessageEvent) => {
        if ((JSON.parse(String(e.data)) as { type: string }).type === "session_end") resolve();
      });
    });
    return { ended, ws };
  };
  const calls = () => db.query("SELECT activity, state, model, endpoint, billing, input_tokens, output_tokens, est_usd FROM model_calls ORDER BY activity, id").all() as Record<string, unknown>[];

  const first = say("hello");
  await first.ended;
  first.ws.close();
  const finished = (activity: string, model: string) => ({ activity, state: "done", model, endpoint: "near", billing: "local", input_tokens: 7, output_tokens: 3, est_usd: 0 });
  await until(() => calls().filter((c) => c["state"] === "done").length >= 3, "three finished calls");
  expect(calls()).toStrictEqual([finished("conversation", "main"), finished("memory", "small"), finished("ritual", "main")]);

  const usage = async (query = ""): Promise<unknown> => (await fetch(`http://127.0.0.1:${port}/settings/usage${query}`, { headers: { authorization: `Bearer ${token}` } })).json();
  const summed = (activity: string, model: string) => ({ provider: "openai-compat", model, endpoint: "near", activity, billing: "local", calls: 1, tokens: { input: 7, output: 3, cacheRead: 0, cacheWrite: 0, unknownCalls: 0 }, cost: { usd: 0, unknownCalls: 0 } });
  expect(await usage()).toStrictEqual({ since: expect.any(Number), rows: [summed("conversation", "main"), summed("ritual", "main"), summed("memory", "small")], paid: [] });
  expect(await usage(`?from=${Date.now() + 60_000}`)).toStrictEqual({ since: expect.any(Number), rows: [], paid: [] });

  const after = new Map(schema().map((o) => [o.name, o.sql]));
  for (const o of oldBuild) expect(after.get(o.name)).toBe(o.sql);

  hanging = true;
  say("hello again");
  const open = () => calls().filter((c) => c["state"] === "open");
  await until(() => open().length === 1, "the call to be saved as open");
  daemon.kill("SIGKILL");
  await daemon.exited;
  await pump;
  expect(open()).toStrictEqual([{ activity: "conversation", state: "open", model: "main", endpoint: "near", billing: "local", input_tokens: null, output_tokens: null, est_usd: 0 }]);
}, 30_000);
