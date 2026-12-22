import { test, expect, jest } from "bun:test";
import { parseEnvelope } from "@agentic/protocol";
import { CONNECT_WAIT_MS, ConnectionManager, NoConnectionError } from "./connection-manager.js";
import type { ToolCallContext } from "./session-client.js";
import type { WebSocketLike } from "./types.js";

function makeFake() {
  const listeners: Record<string, ((ev: { data?: unknown }) => void)[]> = {};
  const sent: string[] = [];
  let closed = false;
  const ws: WebSocketLike = {
    send: (d) => { sent.push(d); },
    close: () => { closed = true; (listeners["close"] ?? []).forEach((cb) => cb({})); },
    addEventListener: (t, cb) => { (listeners[t] ??= []).push(cb); },
  };
  const fire = (t: string, ev: { data?: unknown } = {}) => (listeners[t] ?? []).forEach((cb) => cb(ev));
  return { ws, sent, fire, get closed() { return closed; } };
}

const VALID_TOOL_CALL_PAYLOAD = {
  tool: "show_color_picker",
  args: { picker: { primitive: "color-picker", question: "Pick a color", palette: [{ label: "Red", hex: "#FF0000" }] } },
};

async function oneTurn(mgr: ConnectionManager, fake: ReturnType<typeof makeFake>, sid: string) {
  const p = mgr.runSession("hi", { onToolCall: (ctx) => ctx.sendResult({ label: "Red", hex: "#FF0000" }) });
  fake.fire("open");
  const cid = (JSON.parse(fake.sent.at(-1)!) as { client_session_id: string }).client_session_id;
  fake.fire("message", { data: JSON.stringify({ type: "session_ack", session_id: sid, client_session_id: cid }) });
  fake.fire("message", { data: JSON.stringify({ type: "tool_call", session_id: sid, call_id: "c", payload: VALID_TOOL_CALL_PAYLOAD }) });
  fake.fire("message", { data: JSON.stringify({ type: "session_end", session_id: sid, reason: "completed" }) });
  return p;
}

test("ConnectionManager: frames with an unknown/non-active session_id are silently dropped (gotcha #9 / spec §3.5)", async () => {
  const fake = makeFake();
  const mgr = new ConnectionManager(() => fake.ws, "test-token");
  mgr.connect();

  let toolCallFired = false;
  const p = mgr.runSession("hi", { onToolCall: () => { toolCallFired = true; } });
  fake.fire("open");
  const cid = (JSON.parse(fake.sent.at(-1)!) as { client_session_id: string }).client_session_id;
  fake.fire("message", { data: JSON.stringify({ type: "session_ack", session_id: "srv-real", client_session_id: cid }) });

  expect(() => fake.fire("message", {
    data: JSON.stringify({ type: "tool_call", session_id: "GHOST", call_id: "c", payload: VALID_TOOL_CALL_PAYLOAD }),
  })).not.toThrow();
  expect(toolCallFired).toBe(false);

  fake.fire("message", { data: JSON.stringify({ type: "session_end", session_id: "GHOST", reason: "completed" }) });

  fake.fire("message", { data: JSON.stringify({ type: "tool_call", session_id: "srv-real", call_id: "c", payload: VALID_TOOL_CALL_PAYLOAD }) });
  expect(toolCallFired).toBe(true);
  fake.fire("message", { data: JSON.stringify({ type: "session_end", session_id: "srv-real", reason: "completed" }) });
  await expect(p).resolves.toEqual({ sessionId: "srv-real", reason: "completed" });
});

test("ConnectionManager: an ack for an unknown client_session_id is dropped (no false bind)", async () => {
  const fake = makeFake();
  const mgr = new ConnectionManager(() => fake.ws, "test-token");
  mgr.connect();
  const p = mgr.runSession("hi", { handshakeTimeoutMs: 10_000 });
  fake.fire("open");
  expect(() => fake.fire("message", {
    data: JSON.stringify({ type: "session_ack", session_id: "x", client_session_id: "WRONG-CID" }),
  })).not.toThrow();
  fake.fire("message", { data: JSON.stringify({ type: "session_end", session_id: "x", reason: "completed" }) });
  mgr.dismiss();
  await expect(p).resolves.toEqual({ sessionId: "", reason: "cancelled" });
});

test("ConnectionManager: 3 turns reuse ONE socket — factory called exactly once, socket not closed between turns", async () => {
  const fake = makeFake();
  const factory = jest.fn(() => fake.ws);
  const mgr = new ConnectionManager(factory, "test-token");
  mgr.connect();

  await oneTurn(mgr, fake, "srv-1").then((r) => expect(r).toEqual({ sessionId: "srv-1", reason: "completed" }));
  await oneTurn(mgr, fake, "srv-2").then((r) => expect(r).toEqual({ sessionId: "srv-2", reason: "completed" }));
  await oneTurn(mgr, fake, "srv-3").then((r) => expect(r).toEqual({ sessionId: "srv-3", reason: "completed" }));

  expect(factory).toHaveBeenCalledTimes(1);
  expect(fake.closed).toBe(false);
});

test("ConnectionManager: per-turn handshake timeout fires HandshakeTimeoutError when daemon never replies", async () => {
  const fake = makeFake();
  const mgr = new ConnectionManager(() => fake.ws, "test-token");
  mgr.connect();
  const p = mgr.runSession("hi", { handshakeTimeoutMs: 2000 });
  fake.fire("open");
  let caught: unknown;
  try { await p; } catch (e) { caught = e; }
  expect(caught).toBeInstanceOf(Error);
  expect((caught as Error).name).toBe("HandshakeTimeoutError");
}, 5000);

test("ConnectionManager: handshake timer disarms on first matching tool_call (turn stays alive past the timeout)", async () => {
  const fake = makeFake();
  const mgr = new ConnectionManager(() => fake.ws, "test-token");
  mgr.connect();
  let ctxCaptured = false;
  const p = mgr.runSession("hi", {
    handshakeTimeoutMs: 200,
    onToolCall: (ctx) => { ctxCaptured = true; void ctx; },
  });
  fake.fire("open");
  const cid = (JSON.parse(fake.sent.at(-1)!) as { client_session_id: string }).client_session_id;
  fake.fire("message", { data: JSON.stringify({ type: "session_ack", session_id: "s", client_session_id: cid }) });
  fake.fire("message", { data: JSON.stringify({ type: "tool_call", session_id: "s", call_id: "c", payload: VALID_TOOL_CALL_PAYLOAD }) });
  expect(ctxCaptured).toBe(true);
  await new Promise((r) => setTimeout(r, 350));
  let settled = false;
  p.then(() => { settled = true; }, () => { settled = true; });
  await Promise.resolve();
  expect(settled).toBe(false);
  fake.fire("message", { data: JSON.stringify({ type: "session_end", session_id: "s", reason: "completed" }) });
  await expect(p).resolves.toEqual({ sessionId: "s", reason: "completed" });
}, 5000);

test("ConnectionManager: mid-flight socket drop settles the active turn as cancelled-equivalent, sends NOTHING on the wire", async () => {
  const fake = makeFake();
  const mgr = new ConnectionManager(() => fake.ws, "test-token", {
    setTimeoutFn: () => 0 as unknown as ReturnType<typeof setTimeout>,
    clearTimeoutFn: () => {},
  });
  mgr.connect();
  const p = mgr.runSession("hi", { handshakeTimeoutMs: 10_000 });
  fake.fire("open");
  const cid = (JSON.parse(fake.sent.at(-1)!) as { client_session_id: string }).client_session_id;
  fake.fire("message", { data: JSON.stringify({ type: "session_ack", session_id: "s", client_session_id: cid }) });
  const sentBeforeDrop = fake.sent.length;

  fake.fire("close");

  await expect(p).resolves.toEqual({ sessionId: "s", reason: "cancelled" });
  expect(fake.sent.length).toBe(sentBeforeDrop);
});

test("ConnectionManager: mid-flight drop produces NO unhandled rejection", async () => {
  const fake = makeFake();
  const mgr = new ConnectionManager(() => fake.ws, "test-token", {
    setTimeoutFn: () => 0 as unknown as ReturnType<typeof setTimeout>,
    clearTimeoutFn: () => {},
  });
  mgr.connect();
  const p = mgr.runSession("hi", { handshakeTimeoutMs: 10_000 });
  fake.fire("open");
  fake.fire("close");
  await expect(p).resolves.toEqual({ sessionId: "", reason: "cancelled" });
});

test("ConnectionManager: if ws.send throws (CONNECTING-window race), runSession rejects and handshake timer is disarmed", async () => {
  const sendError = new Error("InvalidStateError: WebSocket is in CONNECTING state");
  sendError.name = "InvalidStateError";

  const listeners: Record<string, ((ev: { data?: unknown }) => void)[]> = {};
  const ws: WebSocketLike = {
    send: () => { throw sendError; },
    close: () => { (listeners["close"] ?? []).forEach((cb) => cb({})); },
    addEventListener: (t, cb) => { (listeners[t] ??= []).push(cb as (ev: { data?: unknown }) => void); },
  };
  const fire = (t: string, ev: { data?: unknown } = {}) => (listeners[t] ?? []).forEach((cb) => cb(ev));

  const timerHandles: ReturnType<typeof setTimeout>[] = [];
  const clearedHandles: ReturnType<typeof setTimeout>[] = [];
  let timerSeq = 0;

  const mgr = new ConnectionManager(() => ws, "test-token", {
    setTimeoutFn: () => {
      const handle = (++timerSeq) as unknown as ReturnType<typeof setTimeout>;
      timerHandles.push(handle);
      return handle;
    },
    clearTimeoutFn: (h) => { clearedHandles.push(h); },
    random: () => 0,
  });
  mgr.connect();
  fire("open");

  let caught: unknown;
  try {
    await mgr.runSession("hi", { handshakeTimeoutMs: 10_000 });
  } catch (e) {
    caught = e;
  }

  expect(caught).toBeInstanceOf(NoConnectionError);
  expect(timerHandles.length).toBeGreaterThanOrEqual(1);
  const handshakeHandle = timerHandles.at(-1)!;
  expect(clearedHandles).toContain(handshakeHandle);
});

test("ConnectionManager: onSessionStart is NOT called when send throws in CONNECTING-window", async () => {
  const sendError = new Error("InvalidStateError");
  sendError.name = "InvalidStateError";

  const listeners: Record<string, ((ev: { data?: unknown }) => void)[]> = {};
  const ws: WebSocketLike = {
    send: () => { throw sendError; },
    close: () => {},
    addEventListener: (t, cb) => { (listeners[t] ??= []).push(cb as (ev: { data?: unknown }) => void); },
  };
  const fire = (t: string, ev: { data?: unknown } = {}) => (listeners[t] ?? []).forEach((cb) => cb(ev));

  let sessionStartCalled = false;
  const mgr = new ConnectionManager(() => ws, "test-token", {
    setTimeoutFn: () => 0 as unknown as ReturnType<typeof setTimeout>,
    clearTimeoutFn: () => {},
    random: () => 0,
  });
  mgr.connect();
  fire("open");

  await mgr.runSession("hi", {
    handshakeTimeoutMs: 10_000,
    onSessionStart: () => { sessionStartCalled = true; },
  }).catch(() => {});

  expect(sessionStartCalled).toBe(false);
});

test("ConnectionManager: openSocket() passes [token] as the second (protocols) arg to the factory", () => {
  const receivedArgs: [string, (string | string[] | undefined)?][] = [];
  const fake = makeFake();
  const factory = jest.fn((url: string, protocols?: string | string[]) => {
    receivedArgs.push([url, protocols]);
    return fake.ws;
  });
  const mgr = new ConnectionManager(factory, "install-token-abc");
  mgr.connect();
  expect(receivedArgs).toHaveLength(1);
  expect(receivedArgs[0]![1]).toEqual(["install-token-abc"]);
});

test("ConnectionManager: factory receives [token] again on reconnect (re-presents on every openSocket)", () => {
  const fake1 = makeFake();
  const fake2 = makeFake();
  const fakes = [fake1, fake2];
  let i = 0;
  const receivedProtocols: (string | string[] | undefined)[] = [];
  const factory = jest.fn((_url: string, protocols?: string | string[]) => {
    receivedProtocols.push(protocols);
    return fakes[i++]!.ws;
  });
  let scheduled: (() => void) | undefined;
  const mgr = new ConnectionManager(factory, "reconnect-token-xyz", {
    setTimeoutFn: (cb) => { scheduled = cb; return 0 as unknown as ReturnType<typeof setTimeout>; },
    clearTimeoutFn: () => {},
    random: () => 0,
  });
  mgr.connect();
  fake1.fire("open");
  fake1.fire("close");
  expect(scheduled).toBeDefined();
  scheduled!();
  expect(factory).toHaveBeenCalledTimes(2);
  expect(receivedProtocols[0]).toEqual(["reconnect-token-xyz"]);
  expect(receivedProtocols[1]).toEqual(["reconnect-token-xyz"]);
});

test("ConnectionManager: after a drop it schedules a reconnect and reopens the socket (factory called again)", () => {
  const fake1 = makeFake();
  const fake2 = makeFake();
  const fakes = [fake1, fake2];
  let i = 0;
  const factory = jest.fn(() => fakes[i++]!.ws);
  let scheduled: (() => void) | undefined;
  const mgr = new ConnectionManager(factory, "test-token", {
    setTimeoutFn: (cb) => { scheduled = cb; return 0 as unknown as ReturnType<typeof setTimeout>; },
    clearTimeoutFn: () => {},
    random: () => 0,
  });
  mgr.connect();
  expect(factory).toHaveBeenCalledTimes(1);

  fake1.fire("open");
  fake1.fire("close");
  expect(scheduled).toBeDefined();
  scheduled!();
  expect(factory).toHaveBeenCalledTimes(2);
});

test("ConnectionManager.dismiss(): closes the socket and does NOT reconnect (voluntary)", () => {
  const fake1 = makeFake();
  const fake2 = makeFake();
  const fakes = [fake1, fake2];
  let i = 0;
  const factory = jest.fn(() => fakes[i++]!.ws);
  let scheduled: (() => void) | undefined;
  const mgr = new ConnectionManager(factory, "test-token", {
    setTimeoutFn: (cb) => { scheduled = cb; return 0 as unknown as ReturnType<typeof setTimeout>; },
    clearTimeoutFn: () => {},
    random: () => 0,
  });
  mgr.connect();
  expect(factory).toHaveBeenCalledTimes(1);

  fake1.fire("open");
  mgr.dismiss();
  expect(fake1.closed).toBe(true);
  expect(scheduled).toBeUndefined();
  scheduled?.();
  expect(factory).toHaveBeenCalledTimes(1);
});

test("ConnectionManager: an INVOLUNTARY drop still reconnects (asymmetry holds)", () => {
  const fake1 = makeFake();
  const fake2 = makeFake();
  const fakes = [fake1, fake2];
  let i = 0;
  const factory = jest.fn(() => fakes[i++]!.ws);
  let scheduled: (() => void) | undefined;
  const mgr = new ConnectionManager(factory, "test-token", {
    setTimeoutFn: (cb) => { scheduled = cb; return 0 as unknown as ReturnType<typeof setTimeout>; },
    clearTimeoutFn: () => {},
    random: () => 0,
  });
  mgr.connect();
  fake1.fire("open");
  fake1.fire("close");
  expect(scheduled).toBeDefined();
  scheduled!();
  expect(factory).toHaveBeenCalledTimes(2);
});

test("ConnectionManager.dismiss(): an in-flight turn settles cancelled-equivalent (no unhandled rejection)", async () => {
  const fake = makeFake();
  const mgr = new ConnectionManager(() => fake.ws, "test-token", {
    setTimeoutFn: () => 0 as unknown as ReturnType<typeof setTimeout>,
    clearTimeoutFn: () => {},
  });
  mgr.connect();
  const p = mgr.runSession("hi", { handshakeTimeoutMs: 10_000 });
  fake.fire("open");
  mgr.dismiss();
  await expect(p).resolves.toEqual({ sessionId: "", reason: "cancelled" });
});

test("ConnectionManager.runSession: onToolCall ctx carries sessionId/callId/picker, NO auto-cancel (migrated)", async () => {
  const fake = makeFake();
  const mgr = new ConnectionManager(() => fake.ws, "test-token");
  mgr.connect();
  let capturedCtx: ToolCallContext | undefined;
  const p = mgr.runSession("hi", { onToolCall: (ctx) => { capturedCtx = ctx; } });
  fake.fire("open");
  const sent0 = JSON.parse(fake.sent[0]!) as { type: string; client_session_id: string };
  expect(sent0.type).toBe("session_start");
  fake.fire("message", { data: JSON.stringify({ type: "session_ack", session_id: "srv-1", client_session_id: sent0.client_session_id }) });
  fake.fire("message", { data: JSON.stringify({ type: "tool_call", session_id: "srv-1", call_id: "call-abc", payload: VALID_TOOL_CALL_PAYLOAD }) });
  expect(fake.sent).toHaveLength(1);
  expect(capturedCtx).toBeDefined();
  expect(capturedCtx!.sessionId).toBe("srv-1");
  expect(capturedCtx!.callId).toBe("call-abc");
  expect(capturedCtx!.picker.question).toBe("Pick a color");
  expect(capturedCtx!.picker.palette[0]!.label).toBe("Red");
  fake.fire("message", { data: JSON.stringify({ type: "session_end", session_id: "srv-1", reason: "completed" }) });
  await expect(p).resolves.toEqual({ sessionId: "srv-1", reason: "completed" });
});

test("ConnectionManager.runSession: ctx.sendResult writes a parse-valid tool_result with picked nested under payload.result (migrated)", async () => {
  const fake = makeFake();
  const mgr = new ConnectionManager(() => fake.ws, "test-token");
  mgr.connect();
  let capturedCtx: ToolCallContext | undefined;
  const p = mgr.runSession("hi", { onToolCall: (ctx) => { capturedCtx = ctx; } });
  fake.fire("open");
  const cid = (JSON.parse(fake.sent[0]!) as { client_session_id: string }).client_session_id;
  fake.fire("message", { data: JSON.stringify({ type: "session_ack", session_id: "srv-1", client_session_id: cid }) });
  fake.fire("message", { data: JSON.stringify({ type: "tool_call", session_id: "srv-1", call_id: "call-abc", payload: VALID_TOOL_CALL_PAYLOAD }) });

  capturedCtx!.sendResult({ label: "Azure", hex: "#1E90FF" });
  expect(fake.sent).toHaveLength(2);
  expect(parseEnvelope(JSON.parse(fake.sent[1]!)).kind).toBe("ok");
  const resultMsg = JSON.parse(fake.sent[1]!) as { type: string; session_id: string; call_id: string; payload: { result: { picked: { label: string } } } };
  expect(resultMsg.type).toBe("tool_result");
  expect(resultMsg.session_id).toBe("srv-1");
  expect(resultMsg.call_id).toBe("call-abc");
  expect(resultMsg.payload.result.picked.label).toBe("Azure");

  fake.fire("message", { data: JSON.stringify({ type: "session_end", session_id: "srv-1", reason: "completed" }) });
  await expect(p).resolves.toEqual({ sessionId: "srv-1", reason: "completed" });
});

test("ConnectionManager.runSession: ctx.sendCancel writes a parse-valid tool_cancel with matching call_id (migrated)", async () => {
  const fake = makeFake();
  const mgr = new ConnectionManager(() => fake.ws, "test-token");
  mgr.connect();
  let capturedCtx: ToolCallContext | undefined;
  const p = mgr.runSession("hi", { onToolCall: (ctx) => { capturedCtx = ctx; } });
  fake.fire("open");
  const cid = (JSON.parse(fake.sent[0]!) as { client_session_id: string }).client_session_id;
  fake.fire("message", { data: JSON.stringify({ type: "session_ack", session_id: "srv-1", client_session_id: cid }) });
  fake.fire("message", { data: JSON.stringify({ type: "tool_call", session_id: "srv-1", call_id: "call-abc", payload: VALID_TOOL_CALL_PAYLOAD }) });

  capturedCtx!.sendCancel();
  expect(fake.sent).toHaveLength(2);
  expect(parseEnvelope(JSON.parse(fake.sent[1]!)).kind).toBe("ok");
  const cancelMsg = JSON.parse(fake.sent[1]!) as { type: string; session_id: string; call_id: string };
  expect(cancelMsg.type).toBe("tool_cancel");
  expect(cancelMsg.session_id).toBe("srv-1");
  expect(cancelMsg.call_id).toBe("call-abc");

  fake.fire("message", { data: JSON.stringify({ type: "session_end", session_id: "srv-1", reason: "cancelled" }) });
  await expect(p).resolves.toEqual({ sessionId: "srv-1", reason: "cancelled" });
});

test("ConnectionManager.runSession: garbage / unknown-type frames and unknown tools never throw; onToolCall NOT fired for unknown tool (migrated)", async () => {
  const fake = makeFake();
  const mgr = new ConnectionManager(() => fake.ws, "test-token");
  mgr.connect();
  let callbackFired = false;
  const p = mgr.runSession("hi", { onToolCall: () => { callbackFired = true; } });
  fake.fire("open");
  expect(() => fake.fire("message", { data: "not-json" })).not.toThrow();
  expect(() => fake.fire("message", { data: JSON.stringify({ type: "telepathy" }) })).not.toThrow();
  const cid = (JSON.parse(fake.sent[0]!) as { client_session_id: string }).client_session_id;
  fake.fire("message", { data: JSON.stringify({ type: "session_ack", session_id: "srv-1", client_session_id: cid }) });
  expect(() => fake.fire("message", {
    data: JSON.stringify({ type: "tool_call", session_id: "srv-1", call_id: "call-mystery", payload: { tool: "show_mystery", args: {} } }),
  })).not.toThrow();
  expect(callbackFired).toBe(false);
  expect(fake.sent).toHaveLength(1);
  fake.fire("message", { data: JSON.stringify({ type: "session_end", session_id: "srv-1", reason: "cancelled" }) });
  await expect(p).resolves.toEqual({ sessionId: "srv-1", reason: "cancelled" });
});

test("ConnectionManager.runSession: onSessionStart fires once, right after session_start is sent, before any content (migrated)", async () => {
  const fake = makeFake();
  const mgr = new ConnectionManager(() => fake.ws, "test-token");
  mgr.connect();
  const order: string[] = [];
  const p = mgr.runSession("hi", {
    onSessionStart: () => order.push("start"),
    onShowText: () => order.push("text"),
  });
  fake.fire("open");
  expect(order).toEqual(["start"]);
  const cid = (JSON.parse(fake.sent[0]!) as { client_session_id: string }).client_session_id;
  fake.fire("message", { data: JSON.stringify({ type: "session_ack", session_id: "s3", client_session_id: cid }) });
  fake.fire("message", {
    data: JSON.stringify({ type: "tool_call", session_id: "s3", call_id: "c3", payload: { tool: "show_text", args: { text: { primitive: "text", content: "hello" } } } }),
  });
  fake.fire("message", { data: JSON.stringify({ type: "session_end", session_id: "s3", reason: "completed" }) });
  await p;
  expect(order).toEqual(["start", "text"]);
});

test("ConnectionManager.runSession: show_app then show_text in one turn fires onShowApp then onShowText (Phase 3a D4 order)", async () => {
  const fake = makeFake();
  const mgr = new ConnectionManager(() => fake.ws, "test-token");
  mgr.connect();
  const order: string[] = [];
  let shownConnector = "";
  const p = mgr.runSession("hi", {
    onShowApp: (app) => { order.push("app"); shownConnector = app.connector_id; },
    onShowText: () => order.push("text"),
  });
  fake.fire("open");
  const cid = (JSON.parse(fake.sent[0]!) as { client_session_id: string }).client_session_id;
  fake.fire("message", { data: JSON.stringify({ type: "session_ack", session_id: "s4", client_session_id: cid }) });
  const app = {
    connector_id: "weather", tool_name: "forecast", title: "Forecast", html: "<p>x</p>",
    csp: { connect_domains: [], resource_domains: [] }, tool_input: {}, tool_result: { content: [] },
  };
  fake.fire("message", { data: JSON.stringify({ type: "tool_call", session_id: "s4", call_id: "a1", payload: { tool: "show_app", args: { app } } }) });
  fake.fire("message", {
    data: JSON.stringify({ type: "tool_call", session_id: "s4", call_id: "t1", payload: { tool: "show_text", args: { text: { primitive: "text", content: "done" } } } }),
  });
  fake.fire("message", { data: JSON.stringify({ type: "session_end", session_id: "s4", reason: "completed" }) });
  await expect(p).resolves.toEqual({ sessionId: "s4", reason: "completed" });
  expect(order).toEqual(["app", "text"]);
  expect(shownConnector).toBe("weather");
  expect(fake.sent).toHaveLength(1);
});

test("onConnectionState fires 'connected' on socket open", () => {
  const states: string[] = [];
  const listeners: Record<string, ((e: { data: unknown }) => void)[]> = {};
  const factory = () => ({
    send: () => {},
    close: () => (listeners["close"] ?? []).forEach((cb) => cb({ data: undefined })),
    addEventListener: (t: string, cb: (e: { data: unknown }) => void) => { (listeners[t] ??= []).push(cb); },
  });
  const cm = new ConnectionManager(factory, "tok", { onConnectionState: (s) => states.push(s) });
  cm.connect();
  (listeners["open"] ?? []).forEach((cb) => cb({ data: undefined }));
  expect(states).toContain("connected");
});

test("onConnectionState fires 'disconnected' on socket close (reconnect suppressed)", () => {
  const states: string[] = [];
  const listeners: Record<string, ((e: { data: unknown }) => void)[]> = {};
  const factory = () => ({
    send: () => {},
    close: () => (listeners["close"] ?? []).forEach((cb) => cb({ data: undefined })),
    addEventListener: (t: string, cb: (e: { data: unknown }) => void) => { (listeners[t] ??= []).push(cb); },
  });
  const cm = new ConnectionManager(factory, "tok", {
    onConnectionState: (s) => states.push(s),
    setTimeoutFn: () => 0 as unknown as ReturnType<typeof setTimeout>,
  });
  cm.connect();
  (listeners["open"] ?? []).forEach((cb) => cb({ data: undefined }));
  (listeners["close"] ?? []).forEach((cb) => cb({ data: undefined }));
  expect(states).toEqual(["connected", "disconnected"]);
});

function fakeClock() {
  const timers = new Map<number, { cb: () => void; ms: number }>();
  let next = 1;
  return {
    timers,
    setTimeoutFn: (cb: () => void, ms: number) => {
      const id = next++;
      timers.set(id, { cb, ms });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeoutFn: (h: ReturnType<typeof setTimeout>) => { timers.delete(h as unknown as number); },
    armedMs: () => [...timers.values()].map((t) => t.ms),
    fireAll: () => { for (const [id, t] of [...timers]) { timers.delete(id); t.cb(); } },
  };
}

test("ConnectionManager: session_ack replaces the handshake timer with the turn timer and fires onAck once", async () => {
  const fake = makeFake();
  const clock = fakeClock();
  const mgr = new ConnectionManager(() => fake.ws, "test-token", { setTimeoutFn: clock.setTimeoutFn, clearTimeoutFn: clock.clearTimeoutFn });
  mgr.connect();
  let acks = 0;
  const p = mgr.runSession("hi", { handshakeTimeoutMs: 30_000, turnTimeoutMs: 660_000, onAck: () => { acks++; }, onShowText: () => {} });
  fake.fire("open");
  expect(clock.armedMs()).toEqual([30_000]);
  const cid = (JSON.parse(fake.sent.at(-1)!) as { client_session_id: string }).client_session_id;
  const ack = JSON.stringify({ type: "session_ack", session_id: "srv", client_session_id: cid });
  fake.fire("message", { data: ack });
  expect(clock.armedMs()).toEqual([660_000]);
  fake.fire("message", { data: ack });
  expect(clock.armedMs()).toEqual([660_000]);
  expect(acks).toBe(1);
  fake.fire("message", { data: JSON.stringify({ type: "session_end", session_id: "srv", reason: "completed" }) });
  await expect(p).resolves.toEqual({ sessionId: "srv", reason: "completed" });
  expect(clock.armedMs()).toEqual([]);
});

test("ConnectionManager: a turn acked but never ended still fails after the turn timer", async () => {
  const fake = makeFake();
  const clock = fakeClock();
  const mgr = new ConnectionManager(() => fake.ws, "test-token", { setTimeoutFn: clock.setTimeoutFn, clearTimeoutFn: clock.clearTimeoutFn });
  mgr.connect();
  const p = mgr.runSession("hi", { turnTimeoutMs: 660_000 });
  fake.fire("open");
  const cid = (JSON.parse(fake.sent.at(-1)!) as { client_session_id: string }).client_session_id;
  fake.fire("message", { data: JSON.stringify({ type: "session_ack", session_id: "srv", client_session_id: cid }) });
  clock.fireAll();
  await expect(p).rejects.toMatchObject({ name: "HandshakeTimeoutError" });
});

test("ConnectionManager.runSession with no socket rejects with NoConnectionError", async () => {
  const mgr = new ConnectionManager(() => makeFake().ws, "test-token");
  const err = await mgr.runSession("hi", { handshakeTimeoutMs: 10_000 }).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(NoConnectionError);
  expect((err as Error).name).toBe("NoConnectionError");
});

test("ConnectionManager: a turn started while the socket connects is sent on open, not failed", async () => {
  const fake = makeFake();
  const mgr = new ConnectionManager(() => fake.ws, "tok");
  mgr.connect();
  let started = 0;
  const p = mgr.runSession("hi", { onSessionStart: () => { started++; } });
  expect(fake.sent).toHaveLength(0);
  expect(started).toBe(0);
  fake.fire("open");
  expect(fake.sent).toHaveLength(1);
  expect(started).toBe(1);
  const cid = (JSON.parse(fake.sent[0]!) as { client_session_id: string }).client_session_id;
  fake.fire("message", { data: JSON.stringify({ type: "session_ack", session_id: "s1", client_session_id: cid }) });
  fake.fire("message", { data: JSON.stringify({ type: "session_end", session_id: "s1", reason: "completed" }) });
  expect((await p).reason).toBe("completed");
  mgr.dismiss();
});

test("ConnectionManager: the socket closes before it opened → the waiting turn fails as offline", async () => {
  const fake = makeFake();
  const mgr = new ConnectionManager(() => fake.ws, "tok", { setTimeoutFn: () => 0 as unknown as ReturnType<typeof setTimeout>, clearTimeoutFn: () => {} });
  mgr.connect();
  const p = mgr.runSession("hi");
  fake.fire("close");
  let caught: unknown;
  try { await p; } catch (e) { caught = e; }
  expect(caught).toBeInstanceOf(NoConnectionError);
  expect(fake.sent).toHaveLength(0);
  mgr.dismiss();
});

test("ConnectionManager: a socket that never opens fails the waiting turn as offline after CONNECT_WAIT_MS", async () => {
  const fake = makeFake();
  const timers: { cb: () => void; ms: number }[] = [];
  const states: string[] = [];
  const mgr = new ConnectionManager(() => fake.ws, "tok", {
    setTimeoutFn: (cb, ms) => { timers.push({ cb, ms }); return timers.length as unknown as ReturnType<typeof setTimeout>; },
    clearTimeoutFn: () => {},
    onConnectionState: (st) => states.push(st),
  });
  mgr.connect();
  const p = mgr.runSession("hi");
  const wait = timers.find((t) => t.ms === CONNECT_WAIT_MS);
  expect(wait).toBeDefined();
  wait!.cb();
  let caught: unknown;
  try { await p; } catch (e) { caught = e; }
  expect(caught).toBeInstanceOf(NoConnectionError);
  expect(fake.closed).toBe(true);
  expect(timers.some((t) => t.ms !== CONNECT_WAIT_MS && t !== wait)).toBe(true);
  fake.fire("open");
  expect(fake.sent).toHaveLength(0);
  expect(states).toEqual(["disconnected"]);
  mgr.dismiss();
});
