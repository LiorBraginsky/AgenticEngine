import { test, expect, afterAll, afterEach, beforeAll } from "bun:test";
import { tmpdir } from "node:os";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { ConnectionManager } from "../../../apps/overlay/src/ws/connection-manager.js";
import type { WebSocketLike } from "../../../apps/overlay/src/ws/types.js";
import { TokenStore } from "@agentic/kernel";

const dialed: string[] = [];

function realFactory(url: string, token: string): WebSocketLike {
  dialed.push(url);
  const s = new WebSocket(url, { headers: { Origin: "tauri://localhost" }, protocols: [token] });
  return {
    send: (d) => s.send(d),
    close: () => s.close(),
    addEventListener: (t, cb) =>
      s.addEventListener(t, (e: unknown) => cb({ data: (e as MessageEvent)?.data })),
  };
}

const managers: ConnectionManager[] = [];
afterEach(() => {
  for (const mgr of managers.splice(0)) mgr.dismiss();
});

function makeManager(...args: ConstructorParameters<typeof ConnectionManager>): ConnectionManager {
  const mgr = new ConnectionManager(...args);
  managers.push(mgr);
  return mgr;
}

function makeManagerWithOpenWait(urlOverride: string, token: string): { mgr: ConnectionManager; opened: Promise<void> } {
  let resolveOpen!: () => void;
  const opened = new Promise<void>((resolve) => { resolveOpen = resolve; });
  const mgr = makeManager(() => {
    const ws = realFactory(urlOverride, token);
    const origAddEventListener = ws.addEventListener.bind(ws);
    ws.addEventListener = (t, cb) => {
      origAddEventListener(t, (ev) => {
        if (t === "open") resolveOpen();
        cb(ev);
      });
    };
    return ws;
  }, token);
  return { mgr, opened };
}

let dataDir: string;
let daemon: ReturnType<typeof import("../../../apps/daemon/src/index.js").startDaemon>;
let DAEMON_PORT: number;
let daemonToken: string;

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "cm02-overlay-realio-"));
  process.env.AGENTIC_DATA_DIR = dataDir;
  process.env.LLM_PROVIDER = "mock";
  const { startDaemon } = await import("../../../apps/daemon/src/index.js");
  daemon = startDaemon(0);
  DAEMON_PORT = daemon.port!;
  daemonToken = new TokenStore(dataDir).token();
});
afterAll(() => daemon.stop(true));

test("real-I/O: picker round-trip over the ConnectionManager against the real mock daemon", async () => {
  const { mgr, opened } = makeManagerWithOpenWait(`ws://127.0.0.1:${DAEMON_PORT}`, daemonToken);
  mgr.connect();
  await opened;
  let pickerSeen = false;
  const result = await mgr.runSession("hi", {
    handshakeTimeoutMs: 4000,
    onToolCall: (ctx) => {
      pickerSeen = true;
      ctx.sendResult(ctx.picker.palette[0]!);
    },
  });
  expect(pickerSeen).toBe(true);
  expect(result.reason).toBe("completed");
  expect(typeof result.sessionId).toBe("string");
}, 8000);

test("real-I/O: a turn started right after connect() (socket still CONNECTING) completes against the real daemon", async () => {
  const mgr = makeManager(() => realFactory(`ws://127.0.0.1:${DAEMON_PORT}`, daemonToken), daemonToken);
  mgr.connect();
  const result = await mgr.runSession("hi", {
    handshakeTimeoutMs: 4000,
    onToolCall: (ctx) => ctx.sendResult(ctx.picker.palette[0]!),
  });
  expect(result.reason).toBe("completed");
}, 8000);

let scripted: ReturnType<typeof Bun.serve>;
let SCRIPT_PORT: number;

beforeAll(() => {
  scripted = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req, server) {
      if (server.upgrade(req, { data: {} })) return undefined;
      return new Response("no", { status: 400 });
    },
    websocket: {
      message(ws, raw) {
        const m = JSON.parse(typeof raw === "string" ? raw : raw.toString()) as { type: string; client_session_id?: string };
        if (m.type === "session_start") {
          const sid = "scripted-session";
          ws.send(JSON.stringify({ type: "session_ack", session_id: sid, client_session_id: m.client_session_id }));
          ws.send(JSON.stringify({
            type: "tool_call",
            session_id: sid,
            call_id: "c1",
            payload: { tool: "show_text", args: { text: { primitive: "text", content: "the answer is 42" } } },
          }));
          ws.send(JSON.stringify({ type: "session_end", session_id: sid, reason: "completed" }));
        }
      },
    },
  });
  SCRIPT_PORT = scripted.port!;
});
afterAll(() => scripted.stop(true));

test("real-I/O: show_text flow over the ConnectionManager against a scripted loopback server", async () => {
  const { mgr, opened } = makeManagerWithOpenWait(`ws://127.0.0.1:${SCRIPT_PORT}`, daemonToken);
  mgr.connect();
  await opened;
  let shown: string | undefined;
  const result = await mgr.runSession("what is the answer?", {
    handshakeTimeoutMs: 4000,
    onShowText: (content) => { shown = content; },
  });
  expect(shown).toBe("the answer is 42");
  expect(result).toEqual({ sessionId: "scripted-session", reason: "completed" });
}, 8000);

test("real-I/O: two sequential turns on ONE manager against the scripted server — socket reused, both complete", async () => {
  const { mgr, opened } = makeManagerWithOpenWait(`ws://127.0.0.1:${SCRIPT_PORT}`, daemonToken);
  mgr.connect();
  await opened;
  const r1 = await mgr.runSession("q1", { handshakeTimeoutMs: 4000, onShowText: () => {} });
  const r2 = await mgr.runSession("q2", { handshakeTimeoutMs: 4000, onShowText: () => {} });
  expect(r1.reason).toBe("completed");
  expect(r2.reason).toBe("completed");
}, 8000);

test("real-I/O (Fix 2): daemon killed+restarted → manager AUTO-reconnects → next turn continues the one conversation; both turns in ONE thread", async () => {
  const testDataDir = mkdtempSync(join(tmpdir(), "cm02-reconnect-dod-"));
  const prevDataDir = process.env.AGENTIC_DATA_DIR;
  const prevProvider = process.env.LLM_PROVIDER;
  process.env.AGENTIC_DATA_DIR = testDataDir;
  process.env.LLM_PROVIDER = "mock";

  const { startDaemon } = await import("../../../apps/daemon/src/index.js");
  let testDaemon = startDaemon(0);
  const PORT = testDaemon.port!;
  const url = `ws://127.0.0.1:${PORT}`;
  const testToken = new TokenStore(testDataDir).token();

  let resolveFirstOpen!: () => void;
  const firstOpened = new Promise<void>((r) => { resolveFirstOpen = r; });
  let firstOpenFired = false;
  let resolveFirstClosed!: () => void;
  const firstClosed = new Promise<void>((r) => { resolveFirstClosed = r; });
  let sockets = 0;
  const mgr = makeManager(
    () => {
      const ws = realFactory(url, testToken);
      const isFirst = sockets++ === 0;
      const origAddEL = ws.addEventListener.bind(ws);
      ws.addEventListener = (t, cb) => {
        origAddEL(t, (ev) => {
          if (t === "open" && !firstOpenFired) { firstOpenFired = true; resolveFirstOpen(); }
          cb(ev);
          if (t === "close" && isFirst) resolveFirstClosed();
        });
      };
      return ws;
    },
    testToken,
    { baseMs: 10, capMs: 50, random: () => 0.5 },
  );
  mgr.connect();
  await firstOpened;

  const r1 = await mgr.runSession("first turn", {
    handshakeTimeoutMs: 5000,
    onToolCall: (ctx) => { ctx.sendResult(ctx.picker.palette[0]!); },
  });
  expect(r1.reason).toBe("completed");

  testDaemon.stop(true);

  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      firstClosed,
      new Promise<never>((_, rej) => { closeTimer = setTimeout(() => rej(new Error("the first socket never closed after the daemon stopped")), 5000); }),
    ]);
  } finally {
    clearTimeout(closeTimer);
  }

  testDaemon = startDaemon(PORT);
  expect(testDaemon.port).toBe(PORT);

  let r2: { sessionId: string; reason: string } | undefined;
  const MAX_ATTEMPTS = 30;
  const RETRY_SLEEP_MS = 100;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    try {
      r2 = await mgr.runSession("second turn", {
        handshakeTimeoutMs: 4000,
        onToolCall: (ctx) => { ctx.sendResult(ctx.picker.palette[0]!); },
      });
      break;
    } catch {
      await new Promise((r) => setTimeout(r, RETRY_SLEEP_MS));
    }
  }

  expect(r2).toBeDefined();
  expect(r2!.reason).toBe("completed");

  const { Database } = await import("bun:sqlite");
  const db = new Database(join(testDataDir, "memory.sqlite"));
  const threads = db.query("SELECT DISTINCT thread_id FROM messages").all();
  const rows = db.query("SELECT content FROM messages ORDER BY turn_index").all() as { content: string }[];
  db.close();
  expect(threads).toHaveLength(1);
  expect(rows.map((r) => r.content)).toEqual(["first turn", "second turn"]);

  testDaemon.stop(true);
  process.env.AGENTIC_DATA_DIR = prevDataDir;
  process.env.LLM_PROVIDER = prevProvider;
}, 15000);

test("real-I/O: the clients of the tests above no longer dial", async () => {
  const closed = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const url = `ws://127.0.0.1:${closed.port}`;
  await closed.stop(true);
  const before = dialed.length;
  await new Promise<void>((resolve) => {
    let own = 0;
    makeManager(() => {
      if (++own === 10) resolve();
      return realFactory(url, daemonToken);
    }, daemonToken, { baseMs: 10, capMs: 50, random: () => 0.5 }).connect();
  });
  expect(dialed.slice(before).filter((u) => u !== url)).toStrictEqual([]);
}, 8000);
