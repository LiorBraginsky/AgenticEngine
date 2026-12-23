import { test, expect, afterAll, beforeAll, describe } from "bun:test";
import { startDaemon } from "./index.js";
import { tmpdir } from "node:os";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { startTestDaemon, type TestDaemon } from "./test-daemon.test-util.js";

let server: TestDaemon["server"];
let PORT: number;
let topToken: string;

beforeAll(async () => {
  ({ server, port: PORT, token: topToken } = await startTestDaemon(mkdtempSync(join(tmpdir(), "daemon-top-")), { LLM_PROVIDER: process.env.LLM_PROVIDER ?? "mock" }, async () => startDaemon));
});
afterAll(() => server.stop(true));

const TAURI_ORIGIN = "tauri://localhost";

function collect(messages: unknown[], resolve: () => void, expectedCount: number) {
  return (data: string) => {
    messages.push(JSON.parse(data));
    if (messages.length >= expectedCount) resolve();
  };
}

test("ALLOWED origin: full session round-trip (start → ack → tool_call)", async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`, { headers: { Origin: TAURI_ORIGIN }, protocols: [topToken] });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const messages: any[] = [];
  await new Promise<void>((resolve, reject) => {
    const onMsg = collect(messages, resolve, 2);
    ws.addEventListener("open", () =>
      ws.send(JSON.stringify({ type: "session_start", trigger: "user", text: "hi", client_session_id: "c-1" })),
    );
    ws.addEventListener("message", (e) => onMsg(e.data as string));
    ws.addEventListener("error", () => reject(new Error("ws error")));
    setTimeout(() => reject(new Error("timeout")), 2000);
  });
  ws.close();

  expect(messages[0].type).toBe("session_ack");
  expect(messages[0].client_session_id).toBe("c-1");
  expect(typeof messages[0].session_id).toBe("string");
  expect(messages[1].type).toBe("tool_call");
  expect(messages[1].payload.tool).toBe("show_color_picker");
  expect(messages[1].session_id).toBe(messages[0].session_id);
});

test("REJECTED origin: arbitrary cross-site origin cannot connect", async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`, { headers: { Origin: "https://evil.example.com" }, protocols: [topToken] });
  const rejected = await new Promise<boolean>((resolve) => {
    ws.addEventListener("open", () => resolve(false));
    ws.addEventListener("error", () => resolve(true));
    ws.addEventListener("close", () => resolve(true));
    setTimeout(() => resolve(false), 1500);
  });
  expect(rejected).toBe(true);
});

test("REJECTED origin: missing origin cannot connect", async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`, { protocols: [topToken] });
  const rejected = await new Promise<boolean>((resolve) => {
    ws.addEventListener("open", () => resolve(false));
    ws.addEventListener("error", () => resolve(true));
    ws.addEventListener("close", () => resolve(true));
    setTimeout(() => resolve(false), 1500);
  });
  expect(rejected).toBe(true);
});

describe("WS token gate (step 1)", () => {
  let gateServer: TestDaemon["server"];
  let GATE_PORT: number;
  let token: string;

  beforeAll(async () => {
    ({ server: gateServer, port: GATE_PORT, token } = await startTestDaemon(mkdtempSync(join(tmpdir(), "daemon-gate-")), { LLM_PROVIDER: "mock" }, async () => startDaemon));
  });

  afterAll(() => gateServer.stop(true));

  test("step1-gate-1: no token → rejected before upgrade (no open event)", async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${GATE_PORT}`, {
      headers: { Origin: TAURI_ORIGIN },
    });
    const rejected = await new Promise<boolean>((resolve) => {
      ws.addEventListener("open", () => resolve(false));
      ws.addEventListener("error", () => resolve(true));
      ws.addEventListener("close", () => resolve(true));
      setTimeout(() => resolve(false), 1500);
    });
    expect(rejected).toBe(true);
  });

  test("step1-gate-2: wrong token (same length) → rejected before upgrade", async () => {
    const wrongToken = "a".repeat(64);
    const ws = new WebSocket(`ws://127.0.0.1:${GATE_PORT}`, {
      headers: { Origin: TAURI_ORIGIN },
      protocols: [wrongToken],
    });
    const rejected = await new Promise<boolean>((resolve) => {
      ws.addEventListener("open", () => resolve(false));
      ws.addEventListener("error", () => resolve(true));
      ws.addEventListener("close", () => resolve(true));
      setTimeout(() => resolve(false), 1500);
    });
    expect(rejected).toBe(true);
  });

  test("step1-gate-3: valid token → accepted + subprotocol echoed on 101 (ws.protocol === token)", async () => {
    const protocolResult = await new Promise<{ matched: boolean; gatedWs: WebSocket }>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${GATE_PORT}`, {
        headers: { Origin: TAURI_ORIGIN },
        protocols: [token],
      });
      ws.addEventListener("open", () => {
        const matched = ws.protocol === token;
        resolve({ matched, gatedWs: ws });
      });
      ws.addEventListener("error", () => reject(new Error("ws error opening gate")));
      setTimeout(() => reject(new Error("timeout opening gate")), 1500);
    });

    expect(protocolResult.matched).toBe(true);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- raw wire frames
    const messages: any[] = [];
    await new Promise<void>((resolve, reject) => {
      const ws = protocolResult.gatedWs;
      ws.addEventListener("message", (e) => {
        messages.push(JSON.parse(e.data as string));
        if (messages.length >= 2) { ws.close(); resolve(); }
      });
      ws.addEventListener("error", () => reject(new Error("ws error on round-trip")));
      ws.send(JSON.stringify({
        type: "session_start",
        trigger: "user",
        text: "token gate test",
        client_session_id: "c-gate",
      }));
      setTimeout(() => reject(new Error("timeout — round-trip")), 3000);
    });

    expect(messages[0].type).toBe("session_ack");
    expect(messages[0].client_session_id).toBe("c-gate");
    expect(messages[1].type).toBe("tool_call");
    expect(messages[1].payload?.tool).toBe("show_color_picker");
  });
});
