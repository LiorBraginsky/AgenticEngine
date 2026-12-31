import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seedTestToken } from "../../src/test-token.js";
import { CHOOSE_MODEL_AGAIN } from "../models/index.js";
import { applySettingsUnderEnv, SettingsStore } from "./index.js";

const kept = { data: process.env.AGENTIC_DATA_DIR, embedding: process.env.EMBEDDING_PROVIDER };
const cleanup: (() => void)[] = [];

afterEach(() => {
  for (const c of cleanup.splice(0).reverse()) c();
  for (const [k, v] of [["AGENTIC_DATA_DIR", kept.data], ["EMBEDDING_PROVIDER", kept.embedding]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

function said(port: number, token: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const got: string[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { Origin: "tauri://localhost" }, protocols: [token] });
    ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: "a private question", client_session_id: "c" })));
    ws.addEventListener("message", (e) => {
      got.push(String(e.data));
      if ((JSON.parse(String(e.data)) as { type: string }).type !== "session_end") return;
      ws.close();
      resolve(got);
    });
    ws.addEventListener("error", () => reject(new Error("ws error")));
  });
}

test("a turn with an unreadable model choice reaches no provider and asks to choose again", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "settings-damaged-turn-"));
  cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
  Object.assign(process.env, { AGENTIC_DATA_DIR: dataDir, EMBEDDING_PROVIDER: "none" });
  writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ models: { brain: 5 } }));
  const token = seedTestToken(dataDir);
  const settings = new SettingsStore(dataDir);
  const env: Record<string, string | undefined> = {};
  const bootLayer = applySettingsUnderEnv(settings.get(), env, settings.modelsUnread());
  const { startDaemon } = await import("../../src/index.js");
  const server = startDaemon(0, undefined, undefined, null, { env, settings, bootLayer });
  cleanup.push(() => void server.stop(true));
  const sent = spyOn(globalThis, "fetch");
  cleanup.push(() => sent.mockRestore());
  const envelopes = await said(server.port!, token);
  expect(envelopes.join("\n")).toContain(CHOOSE_MODEL_AGAIN);
  expect(sent).not.toHaveBeenCalled();
});
