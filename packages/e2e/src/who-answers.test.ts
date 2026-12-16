/**
 * Producer → consumer across the daemon/overlay boundary (CLAUDE.md gate 2): the real daemon's
 * GET /settings/turns, read by the overlay's own client (loadTurns + parseTurnsView), after a real
 * turn on the offline agent. If the daemon's trace shape drifts, the Model tab's card would go
 * blank; this fails first.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TokenStore } from "../../../apps/daemon/domains/memory/token-store.js";
import { loadTurns } from "../../../apps/overlay/src/settings/api.js";

let dataDir: string;
let daemon: ReturnType<typeof import("../../../apps/daemon/src/index.js").startDaemon>;
let token: string;
let prevDataDir: string | undefined;

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "who-answers-"));
  prevDataDir = process.env.AGENTIC_DATA_DIR;
  process.env.AGENTIC_DATA_DIR = dataDir;
  const env: Record<string, string | undefined> = { ...process.env, LLM_PROVIDER: "mock", EMBEDDING_PROVIDER: "none", AGENTIC_VOICE: "1", AGENTIC_VOICE_PREWARM: "0" };
  const { startDaemon } = await import("../../../apps/daemon/src/index.js");
  daemon = startDaemon(0, undefined, undefined, null, { env, keyStatus: () => "missing" });
  token = new TokenStore(dataDir).token();
});

afterAll(async () => {
  await daemon.stop(true);
  if (prevDataDir === undefined) delete process.env.AGENTIC_DATA_DIR;
  else process.env.AGENTIC_DATA_DIR = prevDataDir;
  rmSync(dataDir, { recursive: true, force: true });
});

test("the overlay's client reads who answered a real turn", async () => {
  await new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${daemon.port}`, { headers: { Origin: "tauri://localhost" }, protocols: [token] });
    const timer = setTimeout(() => { ws.close(); reject(new Error("turn timeout")); }, 8000);
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(String(e.data)) as { type: string };
      if (m.type === "tool_call" || m.type === "session_end") {
        clearTimeout(timer);
        ws.close();
        resolve();
      }
    });
    ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: "hi", client_session_id: crypto.randomUUID() })));
    ws.addEventListener("error", () => { clearTimeout(timer); reject(new Error("ws error")); });
  });
  const r = await loadTurns({ fetchFn: (u, i) => fetch(u, { ...i, headers: { ...(i?.headers as Record<string, string>), origin: "tauri://localhost" } }), baseUrl: `http://127.0.0.1:${daemon.port}`, token });
  expect(r.kind).toBe("ok");
  if (r.kind !== "ok") return;
  expect(r.view.whoAnswers).toEqual({ agent: "mock", brain: null });
  expect(r.view.recentTurns[0]).toMatchObject({ kind: "answered", agent: "mock", model: null });
  expect(Object.keys(r.view.voice.tts).sort()).toEqual(["en", "ru", "uk"]);
  // Voice as running: the environment turned it on over the saved setting (off by default).
  expect(r.view.voice.enabled).toBe(true);
});
