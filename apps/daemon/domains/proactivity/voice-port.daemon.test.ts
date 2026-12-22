import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VoiceApprovals } from "../bridge/index.js";
import { VoiceHub } from "../voice/index.js";
import type { Proactivity } from "./service.js";
import { UNKNOWN_SIGNALS } from "./signals.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function replaceGetter(prototype: object, name: string, get: () => boolean): void {
  const original = Object.getOwnPropertyDescriptor(prototype, name)!;
  Object.defineProperty(prototype, name, { ...original, get });
  cleanups.push(() => void Object.defineProperty(prototype, name, original));
}

test("in the running daemon, speak first counts voice as taken while a permission question waits for its yes or no", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "voice-port-daemon-"));
  cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const env = { AGENTIC_DATA_DIR: dataDir, LLM_PROVIDER: "mock", EMBEDDING_PROVIDER: "none" };
  for (const [k, v] of Object.entries(env)) {
    const before = process.env[k];
    process.env[k] = v;
    cleanups.push(() => {
      if (before === undefined) delete process.env[k];
      else process.env[k] = before;
    });
  }
  let questionWaiting = true;
  replaceGetter(VoiceHub.prototype, "canSpeakFirst", () => true);
  replaceGetter(VoiceApprovals.prototype, "waiting", () => questionWaiting);

  let speakFirst: Proactivity | undefined;
  const { startDaemon } = await import("../../src/index.js");
  const server = startDaemon(0, undefined, undefined, null, {
    env: { ...process.env },
    keyStatus: () => "missing",
    externalAgents: true,
    signals: UNKNOWN_SIGNALS,
    onProactivity: (p) => {
      speakFirst = p as Proactivity;
    },
  });
  cleanups.push(() => server.stop(true));

  const voiceCheck = async () => (await speakFirst!.status()).checks.find((c) => c.id === "voice_open")?.state;
  expect(await voiceCheck()).toBe("blocked");
  questionWaiting = false;
  expect(await voiceCheck()).toBe("clear");
});
