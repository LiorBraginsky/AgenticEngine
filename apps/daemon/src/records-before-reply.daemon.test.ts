import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "@agentic/kernel";
import { DumbTailProvider, MemoryStore } from "../domains/memory/index.js";
import type { AgentProvider, ProviderSessionState } from "../domains/providers/index.js";
import { seedTestToken } from "./test-token.js";

let dataDir: string;
let prev: string | undefined;
const stops: (() => unknown)[] = [];
beforeEach(() => {
  prev = process.env.AGENTIC_DATA_DIR;
  dataDir = mkdtempSync(join(tmpdir(), "records-before-reply-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
});
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
  if (prev === undefined) delete process.env.AGENTIC_DATA_DIR;
  else process.env.AGENTIC_DATA_DIR = prev;
  rmSync(dataDir, { recursive: true, force: true });
});

const byMeaning = { id: "test", modelId: "test", dims: 2, embed: (texts: string[]) => Promise.resolve(texts.map((t) => new Float32Array(/cafe/i.test(t) ? [1, 0] : [0, 1]))) };

test("a reply gets the fitting line of a past day, not of a day still in view, and only while summaries are on", async () => {
  const token = seedTestToken(dataDir);
  const store = new MemoryStore({ dataDir });
  const thread = store.createThread();
  store.appendMessages(thread, [{ role: "user", content: "Hello" }, { role: "assistant", content: "Hi" }], "s");
  const today = new Date().toLocaleDateString("sv-SE");
  store.periodRecords!.save({ kind: "day", label: "2026-01-02", fromMs: 1, toMs: 2, tz: "UTC", model: "m", lines: [{ day: "2026-01-02", text: "Named the cafe Grain." }, { day: "2026-01-02", text: "Bought milk." }, { day: today, text: "The cafe opens today." }] }, 1);
  store.close();

  const states: (ProviderSessionState | undefined)[] = [];
  const answering: AgentProvider = {
    id: "answering",
    advance: (state) => {
      states.push(state);
      const sid = crypto.randomUUID();
      return Promise.resolve({ ok: true as const, nextState: { phase: "done" as const, session_id: sid, messages: state?.messages ?? [] }, outbound: [{ type: "session_end" as const, session_id: sid, reason: "completed" as const }] });
    },
  };
  const { startDaemon } = await import("./index.js");
  const server = startDaemon(0, answering, new DumbTailProvider(), byMeaning, { env: { ...process.env }, dayRecords: { every: () => () => {} } });
  stops.push(() => server.stop(true));
  const db = openDb(join(dataDir, "memory.sqlite"));
  stops.push(() => db.close());
  for (const end = Date.now() + 5000; (db.query("SELECT COUNT(*) AS n FROM period_line_embeddings").get() as { n: number }).n < 3; await Bun.sleep(5)) if (Date.now() > end) throw new Error("never: search data");

  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const summaries = async (value: "on" | "off"): Promise<void> => {
    const url = `http://127.0.0.1:${server.port}/settings`;
    const { settings, revision } = (await (await fetch(url, { headers })).json()) as { settings: { memory: object }; revision: string };
    expect((await fetch(url, { method: "PUT", headers: { ...headers, "if-match": `"${revision}"` }, body: JSON.stringify({ ...settings, memory: { ...settings.memory, summaries: value } }) })).status).toBe(200);
  };
  const say = async (text: string): Promise<void> => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}`, { headers: { Origin: "tauri://localhost" }, protocols: [token] });
    stops.push(() => ws.close());
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("error", () => reject(new Error("ws error")));
      ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "session_start", trigger: "user", text, client_session_id: crypto.randomUUID() })));
      ws.addEventListener("message", (e) => { if ((JSON.parse(String(e.data)) as { type: string }).type === "session_end") resolve(); });
    });
  };
  await summaries("on");
  await say("What did we call the cafe back then?");
  await summaries("off");
  await say("What did we call the cafe back then?");
  expect(states.map((s) => s?.records)).toStrictEqual([[{ day: "2026-01-02", text: "Named the cafe Grain." }], undefined]);
});
