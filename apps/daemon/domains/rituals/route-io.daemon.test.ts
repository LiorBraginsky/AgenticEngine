/**
 * Producer → consumer for the rituals and commitments routes: the REAL daemon over a real
 * SqliteRitualStore (seeded before boot on the same data dir: a ritual, two due runs, two
 * commitments) answers every route the overlay calls, and each success reply passes the client's
 * check declared in @agentic/contracts ROUTE_IO. The clock is injected. The path that creates
 * runs and commitments (scheduler, brain tools) is covered by rituals.daemon.test.ts.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkReply, type HttpRouteId, type RitualsView } from "@agentic/contracts";
import { TokenStore } from "@agentic/kernel";
import { SqliteRitualStore } from "./store.js";

const NOW = new Date(2026, 11, 10, 21, 0).getTime();
let dataDir: string;
let server: ReturnType<typeof import("../../src/index.js").startDaemon>;
let token: string;
const ids = { ritual: "", runA: "", runB: "", done: "", gone: "" };
const prevEnv = { AGENTIC_DATA_DIR: process.env.AGENTIC_DATA_DIR, LLM_PROVIDER: process.env.LLM_PROVIDER, EMBEDDING_PROVIDER: process.env.EMBEDDING_PROVIDER };

function value<T>(r: { ok: true; value: T } | { ok: false; error: string }): T {
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "rituals-route-io-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.LLM_PROVIDER = "mock";
  process.env.EMBEDDING_PROVIDER = "none";
  const seed = new SqliteRitualStore({ dataDir });
  ids.ritual = value(seed.createRitual({ name: "Close the day", purpose: "what to close", times: ["20:30"] }, NOW - 3_600_000)).id;
  ids.runA = seed.insertRun(ids.ritual, NOW - 1_800_000, "due")!.id;
  ids.runB = seed.insertRun(ids.ritual, NOW - 900_000, "due")!.id;
  ids.done = value(seed.addCommitment({ text: "call the bank", dueAt: null, runId: null, prepare: false }, NOW - 60_000)).id;
  ids.gone = value(seed.addCommitment({ text: "go running", dueAt: null, runId: null, prepare: false }, NOW - 60_000)).id;
  seed.close();
  const { startDaemon } = await import("../../src/index.js");
  server = startDaemon(0, undefined, undefined, null, {
    env: { ...process.env },
    ritualsNow: () => NOW,
    proactivity: { offer: () => Promise.resolve({ delivered: "card", reason: "allowed" }) },
  });
  token = new TokenStore(dataDir).token();
});

afterAll(async () => {
  await server.stop(true);
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(dataDir, { recursive: true, force: true });
});

async function call(id: HttpRouteId, path: string, body?: unknown): Promise<unknown> {
  const res = await fetch(`http://127.0.0.1:${server.port}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const check = checkReply(id, res.status, await res.json());
  expect(check).toMatchObject({ ok: true });
  return check.ok ? check.data : undefined;
}

test("every rituals route the overlay calls answers what ROUTE_IO declares", async () => {
  const view = (await call("rituals.view", "/rituals")) as RitualsView;
  expect(view.due.map((r) => r.id).sort()).toEqual([ids.runA, ids.runB].sort());
  expect(view.commitments).toHaveLength(2);

  const start = (await call("rituals.run-start", `/rituals/runs/${ids.runA}/start`, {})) as { opening: string };
  expect(start.opening).toBe("▶ Close the day");
  expect(((await call("rituals.view", "/rituals")) as RitualsView).started).toEqual([{ id: ids.runA, ritualName: "Close the day", startedAt: NOW }]);
  await call("rituals.run-skip", `/rituals/runs/${ids.runB}/skip`, {});
  await call("commitments.update", `/commitments/${ids.done}`, { status: "done" });
  await call("commitments.update", `/commitments/${ids.done}`, { seen: true });
  await call("commitments.delete", `/commitments/${ids.gone}/delete`, {});
  await call("rituals.update", `/rituals/${ids.ritual}`, { enabled: false });
  await call("rituals.delete", `/rituals/${ids.ritual}/delete`, {});

  // The view still parses after every change.
  const after = (await call("rituals.view", "/rituals")) as RitualsView;
  expect(after.rituals).toHaveLength(0);
});
