/**
 * Producer → consumer for the speak-first routes: the REAL daemon (its own Proactivity service,
 * the real SettingsStore) answers every /proactive route the overlay calls, and each success
 * reply passes the client's check declared in @agentic/contracts ROUTE_IO. Host signals are
 * injected, so nothing is read from the machine and nothing is spoken.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkReply, type HttpRouteId, type Outbox } from "@agentic/contracts";
import { TokenStore } from "@agentic/kernel";
import { SIGNAL_IDS, type HostSignals } from "./policy.js";
import type { ProactivityPort } from "./types.js";

let dataDir: string;
let server: ReturnType<typeof import("../../src/index.js").startDaemon>;
let port: ProactivityPort | undefined;
let token: string;
const prevEnv = { AGENTIC_DATA_DIR: process.env.AGENTIC_DATA_DIR, LLM_PROVIDER: process.env.LLM_PROVIDER, EMBEDDING_PROVIDER: process.env.EMBEDDING_PROVIDER };

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "proactive-route-io-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.LLM_PROVIDER = "mock";
  process.env.EMBEDDING_PROVIDER = "none";
  const signals = Object.fromEntries(SIGNAL_IDS.map((id) => [id, "clear"])) as HostSignals;
  const { startDaemon } = await import("../../src/index.js");
  server = startDaemon(0, undefined, undefined, null, {
    env: { ...process.env },
    keyStatus: () => "missing",
    signals: { read: () => Promise.resolve(signals) },
    onProactivity: (p) => {
      port = p;
    },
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
  const res = await fetch(`http://127.0.0.1:${server.port}/proactive${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${token}`, origin: "tauri://localhost", "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const check = checkReply(id, res.status, await res.json());
  expect(check).toMatchObject({ ok: true });
  return check.ok ? check.data : undefined;
}

test("every speak-first route the overlay calls answers what ROUTE_IO declares", async () => {
  expect(port).toBeDefined();
  await port!.offer({ trigger: { kind: "reminder", id: "c-7", label: "Call the bank" }, text: "You asked me to remind you to call the bank." });

  const outbox = (await call("proactive.list", "?after=0")) as Outbox;
  expect(outbox.items).toHaveLength(1);
  await call("proactive.list", `?epoch=${outbox.epoch}&after=${outbox.items[0]!.seq}`);
  await call("proactive.item", `/items/${outbox.items[0]!.id}`, { event: "shown" });
  await call("proactive.item", `/items/${outbox.items[0]!.id}`, { event: "never" });
  await call("proactive.status", "/status");
  await call("proactive.unmute", "/unmute", {});
  await call("proactive.restore", "/restore", { key: "reminder:c-7" });
});
