import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { MonthLimits } from "@agentic/contracts";
import { daemonEnv } from "../../../test-setup/daemon-env.js";
import type { ModelClient, ModelEvent, ModelRequest } from "../domains/models/index.js";
import type { ProactiveOffer } from "../domains/proactivity/index.js";
import { SettingsStore } from "../domains/settings/index.js";
import { startDaemon } from "./index.js";
import { seedTestToken } from "./test-token.js";

const ORIGIN = "tauri://localhost";
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const done = (stopReason: "end" | "tool_use"): ModelEvent => ({ type: "done", stopReason, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, chargedUsd: 1 } });

async function until(what: string, cond: () => boolean): Promise<void> {
  for (const end = Date.now() + 10_000; !cond(); await Bun.sleep(5)) if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
}

function engine(limits: MonthLimits) {
  const dataDir = mkdtempSync(join(tmpdir(), "limits-daemon-"));
  cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const before = process.env["AGENTIC_DATA_DIR"];
  process.env["AGENTIC_DATA_DIR"] = dataDir;
  cleanups.push(() => {
    if (before === undefined) delete process.env["AGENTIC_DATA_DIR"];
    else process.env["AGENTIC_DATA_DIR"] = before;
  });
  const token = seedTestToken(dataDir);
  const settings = new SettingsStore(dataDir);
  settings.save({ ...settings.get(), limits });
  const requests: ModelRequest[] = [];
  const offers: ProactiveOffer[] = [];
  const brainModel: ModelClient = {
    ref: { provider: "fake", model: "m" },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream(req) {
      requests.push(structuredClone(req));
      yield { type: "text", delta: "ok" };
      yield done("end");
    },
  };
  const server = startDaemon(0, undefined, undefined, null, {
    brainModel, settings, env: daemonEnv({ home: homedir(), dataDir, port: 0 }, { LLM_PROVIDER: "llm" }),
    proactivity: { offer: (o) => { offers.push(o); return Promise.resolve({ delivered: "card", reason: "level" }); } },
  });
  cleanups.push(() => server.stop(true));
  const say = (text: string): Promise<void> => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}`, { headers: { Origin: ORIGIN }, protocols: [token] });
    cleanups.push(() => ws.close());
    const ended = new Promise<void>((resolve) => ws.addEventListener("message", (e) => { if ((JSON.parse(String(e.data)) as { type: string }).type === "session_end") resolve(); }));
    ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "session_start", trigger: "user", text, client_session_id: crypto.randomUUID() })));
    return ended;
  };
  return { settings, requests, offers, say };
}

test("a paid answer that reaches the limit brings one card, and the talk goes on", async () => {
  const { offers, requests, say, settings } = engine({ usd: { conversation: 2 } });
  await say("one");
  expect(offers).toStrictEqual([]);
  await say("two");
  await until("the card", () => offers.length > 0);
  await say("three");
  expect(requests).toHaveLength(3);
  expect(offers).toMatchObject([{ trigger: { kind: "limit" }, text: "You reached your $2 limit for conversation this month.", action: { kind: "open_limits" } }]);
  expect(settings.get().limits?.told?.usd).toStrictEqual({ conversation: 2 });
});
