import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkReply, monthName } from "@agentic/contracts";
import { openDb } from "@agentic/kernel";
import { seedTestToken } from "../../src/test-token.js";
import { ModelLedger } from "../models/index.js";
import { SettingsStore } from "./store.js";

let dataDir: string;
let server: ReturnType<typeof import("../../src/index.js").startDaemon>;
let token: string;
const prevEnv = { AGENTIC_DATA_DIR: process.env.AGENTIC_DATA_DIR, LLM_PROVIDER: process.env.LLM_PROVIDER, EMBEDDING_PROVIDER: process.env.EMBEDDING_PROVIDER };

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "usage-by-day-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.LLM_PROVIDER = "mock";
  process.env.EMBEDDING_PROVIDER = "none";
  token = seedTestToken(dataDir);
  const { startDaemon } = await import("../../src/index.js");
  server = startDaemon(0, undefined, undefined, null, { settings: new SettingsStore(dataDir), env: { ...process.env }, keyStatus: () => "missing", setKey: () => Promise.resolve({ ok: true }) });
});

afterAll(async () => {
  await server.stop(true);
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(dataDir, { recursive: true, force: true });
});

async function usage(query: string): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`http://127.0.0.1:${server.port}/settings/usage${query}`, { headers: { authorization: `Bearer ${token}`, origin: "tauri://localhost" } });
  const body: unknown = await res.json();
  if (res.ok) expect(checkReply("settings.usage", res.status, body)).toMatchObject({ ok: true });
  return { status: res.status, body };
}

test("asked by day, the daemon answers the same sums as before, each with its local day, and knows no other way to group", async () => {
  expect(await usage("?by=day")).toStrictEqual({ status: 200, body: { since: null, rows: [], paid: ["task"] } });
  expect(await usage("?by=month")).toStrictEqual({ status: 400, body: { error: "bad_by" } });

  const days = [new Date(2026, 9, 24, 23, 59), new Date(2026, 9, 25)];
  const db = openDb(join(dataDir, "memory.sqlite"));
  try {
    for (const at of days) await new ModelLedger(db, () => Number(at)).recordSpeech({ provider: "p", model: "m" }, () => Promise.resolve());
  } finally {
    db.close();
  }
  const call = { provider: "p", model: "m", billing: "metered" };
  expect(await usage("")).toMatchObject({ body: { since: Number(days[0]), rows: [{ ...call, calls: 2 }] } });
  expect(await usage("?by=day")).toMatchObject({ body: { since: Number(days[0]), rows: days.map((d) => ({ ...call, calls: 1, day: `${monthName(d)}-${d.getDate()}` })) } });
  expect(await usage(`?by=day&from=${Number(days[1])}`)).toMatchObject({ body: { rows: [{ day: "2026-10-25", calls: 1 }] } });
});
