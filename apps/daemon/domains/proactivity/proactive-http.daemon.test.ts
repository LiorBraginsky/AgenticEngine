/**
 * Speak-first through the real daemon (spec proactivity-speak-first): a trigger source's offer()
 * → GET /proactive (what the overlay polls) → POST a card event → settings.json changed on disk.
 * Signals are injected (all clear but Focus unknown), so no ioreg runs and nothing is spoken.
 */
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TokenStore } from "@agentic/kernel";
import { SIGNAL_IDS, type HostSignals } from "./policy.js";
import type { Delivery, ProactivityPort } from "./types.js";

let dataDir: string;
let server: ReturnType<typeof import("../../src/index.js").startDaemon>;
let port: ProactivityPort | undefined;
let PORT: number;
let token: string;

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "proactive-http-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.LLM_PROVIDER = "mock";
  process.env.EMBEDDING_PROVIDER = process.env.EMBEDDING_PROVIDER ?? "none";
  const { startDaemon } = await import("../../src/index.js");
  const signals = { ...(Object.fromEntries(SIGNAL_IDS.map((id) => [id, "clear"])) as HostSignals), focus: "unknown" as const };
  server = startDaemon(0, undefined, undefined, null, {
    env: { ...process.env },
    keyStatus: () => "missing",
    signals: { read: async () => signals },
    onProactivity: (p) => {
      port = p;
    },
  });
  PORT = server.port!;
  token = new TokenStore(dataDir).token();
});

afterAll(async () => {
  await server.stop(true);
  rmSync(dataDir, { recursive: true, force: true });
});

const url = (path = "") => `http://127.0.0.1:${PORT}/proactive${path}`;
const headers = () => ({ authorization: `Bearer ${token}`, origin: "tauri://localhost", "content-type": "application/json" });

test("gates: no token 401, wrong Origin 403, wrong Host 403", async () => {
  expect((await fetch(url())).status).toBe(401);
  expect((await fetch(url(), { headers: { ...headers(), origin: "http://evil.example" } })).status).toBe(403);
  const res = await fetch(url(), { headers: { ...headers(), host: "evil.example" } });
  expect(res.status).toBe(403);
});

test("offer → overlay poll → Never for this → settings.json on disk", async () => {
  expect(port).toBeDefined();
  const d = await port!.offer({ trigger: { kind: "reminder", id: "c-7", label: "Call the bank" }, text: "You asked me to remind you to call the bank. It closes at 6." });
  // Default level is never, and Focus is unknown anyway: a silent card.
  expect(d).toEqual({ delivered: "card", reason: "level" });

  const list = (await (await fetch(url("?after=0"), { headers: headers() })).json()) as {
    epoch: string;
    items: { id: string; seq: number; text: string; state: string; trigger: { kind: string; label: string } }[];
  };
  expect(list.items).toHaveLength(1);
  expect(list.items[0]).toMatchObject({ text: "You asked me to remind you to call the bank.", state: "card", trigger: { kind: "reminder", label: "Call the bank" } });
  const again = (await (await fetch(url(`?epoch=${list.epoch}&after=${list.items[0]!.seq}`), { headers: headers() })).json()) as { items: unknown[] };
  expect(again.items).toHaveLength(0);

  const id = list.items[0]!.id;
  expect((await fetch(url(`/items/${id}`), { method: "POST", headers: headers(), body: JSON.stringify({ event: "bogus" }) })).status).toBe(400);
  expect((await fetch(url(`/items/${id}`), { method: "POST", headers: headers(), body: "x".repeat(5000) })).status).toBe(413);
  const ok = await fetch(url(`/items/${id}`), { method: "POST", headers: headers(), body: JSON.stringify({ event: "never" }) });
  expect(ok.status).toBe(200);
  const onDisk = JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8")) as { proactivity: { silenced: unknown[] } };
  expect(onDisk.proactivity.silenced).toEqual([{ key: "reminder:c-7", label: "Call the bank", why: "never" }]);

  // The overlay's whole-settings writers (pill, presence, usage) send what they read earlier: a
  // stale copy without the "never" must not undo it (the daemon owns silenced and mutedUntil).
  const settingsUrl = `http://127.0.0.1:${PORT}/settings`;
  const stale = { ...onDisk, proactivity: { ...onDisk.proactivity, silenced: [], mutedUntil: null } };
  const put = await fetch(settingsUrl, { method: "PUT", headers: headers(), body: JSON.stringify(stale) });
  expect(put.status).toBe(200);
  const kept = JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8")) as { proactivity: { silenced: unknown[] } };
  expect(kept.proactivity.silenced).toEqual([{ key: "reminder:c-7", label: "Call the bank", why: "never" }]);

  const status = (await (await fetch(url("/status"), { headers: headers() })).json()) as { level: string; checks: { id: string; state: string }[]; silenced: unknown[] };
  expect(status.level).toBe("never");
  expect(status.checks.find((c) => c.id === "focus")?.state).toBe("unknown");
  expect(status.silenced).toHaveLength(1);

  const restored = await fetch(url("/restore"), { method: "POST", headers: headers(), body: JSON.stringify({ key: "reminder:c-7" }) });
  expect(restored.status).toBe(200);
  const after = JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8")) as { proactivity: { silenced: unknown[] } };
  expect(after.proactivity.silenced).toEqual([]);
});

test("POST /proactive/offer: a local trigger source goes through the same policy", async () => {
  const bad = await fetch(url("/offer"), { method: "POST", headers: headers(), body: "not json" });
  expect(bad.status).toBe(400);
  const noToken = await fetch(url("/offer"), { method: "POST", body: "{}" });
  expect(noToken.status).toBe(401);
  const before = ((await (await fetch(url("?after=0"), { headers: headers() })).json()) as { items: unknown[] }).items.length;
  const res = await fetch(url("/offer"), {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ trigger: { kind: "handoff", id: "r-1", label: "Morning prep" }, text: "Your morning notes are ready." }),
  });
  expect(res.status).toBe(202);
  // A dropped offer (bad trigger kind) is accepted at the door but never shown.
  await fetch(url("/offer"), { method: "POST", headers: headers(), body: JSON.stringify({ trigger: { kind: "wake", id: "x", label: "" }, text: "hi." }) });
  let items: { text: string; state: string }[] = [];
  for (let i = 0; i < 50 && items.length <= before; i++) {
    items = ((await (await fetch(url("?after=0"), { headers: headers() })).json()) as { items: { text: string; state: string }[] }).items;
    if (items.length <= before) await Bun.sleep(10);
  }
  expect(items.length).toBe(before + 1);
  expect(items.at(-1)).toMatchObject({ text: "Your morning notes are ready.", state: "card" });
});

test("POST /proactive/offer answers 202 while the offer is still waiting to be spoken", async () => {
  let finishSpeaking!: (d: Delivery) => void;
  const speaking = new Promise<Delivery>((r) => (finishSpeaking = r));
  const offer = spyOn(port!, "offer").mockReturnValue(speaking);
  try {
    const res = await fetch(url("/offer"), {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ trigger: { kind: "reminder", id: "slow", label: "Slow" }, text: "Said much later." }),
      signal: AbortSignal.timeout(2_000),
    });
    expect(res.status).toBe(202);
    expect(offer).toHaveBeenCalledTimes(1);
  } finally {
    finishSpeaking({ delivered: "card", reason: "no_cue" });
    offer.mockRestore();
  }
});
