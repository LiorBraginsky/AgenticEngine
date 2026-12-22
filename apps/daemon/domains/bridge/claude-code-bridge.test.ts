import { afterEach, expect, spyOn, test } from "bun:test";
import { ClaudeCodeBridge, BRIDGE_REPLACED_CODE, type BridgeSocket } from "./claude-code-bridge.js";
import { EngineVoiceChannel, type ChannelSocket } from "./channel.js";
import { MAX_BRIDGE_TEXT } from "./wire.js";

function captureOutput(): { text(): string; restore(): void } {
  const spies = [
    ...(["log", "info", "warn", "error", "debug"] as const).map((m) => spyOn(console, m)),
    ...[process.stdout, process.stderr].map((s) => spyOn(s, "write")),
  ];
  return {
    text: () => spies.flatMap((s) => s.mock.calls.map((args: unknown[]) => args.map((a) => (typeof a === "string" ? a : Bun.inspect(a))).join(" "))).join("\n"),
    restore: () => spies.forEach((s) => s.mockRestore()),
  };
}

class FakeServerSocket implements BridgeSocket {
  readonly data = {};
  sent: unknown[] = [];
  closed: number | undefined;
  send(data: string): number {
    this.sent.push(JSON.parse(data));
    return data.length;
  }
  close(code?: number): void {
    this.closed = code ?? 1000;
  }
}

test("bridge: one channel at a time, a newer one replaces the older; forward and speak_result", () => {
  const bridge = new ClaudeCodeBridge();
  const states: boolean[] = [];
  bridge.onChange((c) => states.push(c));
  const spoken: string[] = [];
  bridge.setSink((t) => (t.includes("fail") ? { spoken: false, reason: "voice off" } : (spoken.push(t), { spoken: true })));

  expect(bridge.forward("hi")).toBe(false);
  const a = new FakeServerSocket();
  bridge.open(a);
  expect(bridge.connected).toBe(true);
  expect(bridge.forward("привіт")).toBe(true);
  expect(a.sent[0]).toEqual({ type: "utterance", utterance_id: "1", text: "привіт" });

  bridge.message(a, JSON.stringify({ type: "speak", id: "7", text: "Done." }));
  bridge.message(a, JSON.stringify({ type: "speak", id: "8", text: "fail" }));
  bridge.message(a, "not json");
  bridge.message(a, JSON.stringify({ type: "speak", id: "9" }));
  expect(spoken).toEqual(["Done."]);
  expect(a.sent.slice(1)).toEqual([
    { type: "speak_result", id: "7", spoken: true },
    { type: "speak_result", id: "8", spoken: false, reason: "voice off" },
  ]);

  const b = new FakeServerSocket();
  bridge.open(b);
  expect(a.closed).toBe(BRIDGE_REPLACED_CODE);
  bridge.close(a);
  expect(bridge.connected).toBe(true);
  bridge.message(a, JSON.stringify({ type: "speak", id: "10", text: "old socket" }));
  expect(spoken).toEqual(["Done."]);
  bridge.close(b);
  expect(bridge.connected).toBe(false);
  expect(states).toEqual([true, false]);
});

class FakeClientSocket implements ChannelSocket {
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  private handlers: Record<string, ((e: { data: unknown; code?: number }) => void)[]> = {};
  addEventListener(type: string, fn: (e: { data: unknown; code?: number }) => void): void {
    (this.handlers[type] ??= []).push(fn);
  }
  emit(type: string, data?: unknown, code?: number): void {
    for (const fn of this.handlers[type] ?? []) fn(code === undefined ? { data } : { data, code });
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close(): void {
    this.emit("close");
  }
}

const channels: EngineVoiceChannel[] = [];
afterEach(() => {
  for (const c of channels.splice(0)) c.stop();
});

function makeChannel(speakTimeoutMs = 10_000) {
  const lines: Record<string, unknown>[] = [];
  const sockets: FakeClientSocket[] = [];
  const logs: string[] = [];
  const ch = new EngineVoiceChannel({
    write: (l) => lines.push(JSON.parse(l) as Record<string, unknown>),
    url: "ws://127.0.0.1:1/bridge",
    token: "t",
    openSocket: () => {
      const s = new FakeClientSocket();
      sockets.push(s);
      return s;
    },
    speakTimeoutMs,
    log: (l) => logs.push(l),
  });
  channels.push(ch);
  ch.start();
  let id = 1;
  const speak = (text: unknown) => {
    const rpcId = id++;
    ch.handleLine(JSON.stringify({ jsonrpc: "2.0", id: rpcId, method: "tools/call", params: { name: "speak", arguments: { text } } }));
    return rpcId;
  };
  const result = (rpcId: number) => lines.find((l) => l.id === rpcId)?.result as { isError?: boolean; content: { text: string }[] } | undefined;
  return { ch, lines, sockets, logs, speak, result };
}

test("channel: speak before Engine is reachable is reported as not heard; invalid args are an error", () => {
  const { speak, result } = makeChannel();
  const r1 = speak("Hello.");
  expect(result(r1)?.isError).toBe(true);
  expect(result(r1)?.content[0]!.text).toContain("not running");
  const r2 = speak("");
  expect(result(r2)?.content[0]!.text).toContain("speak needs {text}");
});

test("channel: utterance → channel notification; speak waits for the daemon's answer; close fails pending calls", () => {
  const { ch, lines, sockets, speak, result } = makeChannel();
  const s = sockets[0]!;
  s.emit("open");
  expect(ch.connected).toBe(true);

  s.emit("message", JSON.stringify({ type: "utterance", utterance_id: "3", text: "статус?" }));
  s.emit("message", JSON.stringify({ type: "bogus" }));
  expect(lines.filter((l) => l.method === "notifications/claude/channel")).toEqual([
    { jsonrpc: "2.0", method: "notifications/claude/channel", params: { content: "статус?", meta: { utterance_id: "3", via: "voice" } } },
  ]);

  const r1 = speak("All green.");
  expect(result(r1)).toBeUndefined();
  expect(s.sent).toEqual([{ type: "speak", id: "1", text: "All green." }]);
  s.emit("message", JSON.stringify({ type: "speak_result", id: "1", spoken: true }));
  expect(result(r1)?.content[0]!.text).toBe("spoken");

  const r2 = speak("Second.");
  s.emit("close");
  expect(ch.connected).toBe(false);
  expect(result(r2)?.isError).toBe(true);
  expect(result(r2)?.content[0]!.text).toContain("connection closed");
});

test("channel: the log holds lifecycle lines only, never what the user said or Claude spoke", () => {
  const output = captureOutput();
  try {
    const { sockets, logs, speak, result } = makeChannel();
    speak("marker-too-early");
    const s = sockets[0]!;
    s.emit("open");
    s.emit("message", JSON.stringify({ type: "utterance", utterance_id: "1", text: "marker-utterance" }));
    s.emit("message", JSON.stringify({ type: "bogus", text: "marker-bogus" }));
    const said = speak("marker-spoken");
    s.emit("message", JSON.stringify({ type: "speak_result", id: "1", spoken: true }));
    expect(result(said)?.content[0]!.text).toBe("spoken");
    speak("marker-pending");
    s.emit("close");
    expect(logs).toEqual(["[engine-voice] connected to Engine", "[engine-voice] Engine connection closed; reconnecting"]);
    expect(output.text()).not.toContain("marker");
  } finally {
    output.restore();
  }
});

test("channel: a speak that times out, has bad arguments or was not heard is not logged", async () => {
  const output = captureOutput();
  try {
    const { ch, sockets, logs, speak, result } = makeChannel(20);
    const s = sockets[0]!;
    s.emit("open");
    expect(result(speak({ marker: true }))?.isError).toBe(true);
    expect(result(speak("marker".repeat(MAX_BRIDGE_TEXT)))?.isError).toBe(true);
    ch.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 99, method: "tools/call", params: { name: "marker", arguments: { text: "marker" } } }));
    ch.handleLine("{marker");
    speak("marker-refused");
    s.emit("message", JSON.stringify({ type: "speak_result", id: "1", spoken: false, reason: "marker" }));
    const late = speak("marker-late");
    const deadline = Date.now() + 2000;
    while (!result(late) && Date.now() < deadline) await new Promise<void>((r) => setImmediate(r));
    expect(result(late)?.content[0]!.text).toContain("did not answer");
    expect(logs).toEqual(["[engine-voice] connected to Engine"]);
    expect(output.text()).not.toContain("marker");
  } finally {
    output.restore();
  }
});

test("channel: a speak the daemon never answers times out as not heard", async () => {
  const { sockets, speak, result } = makeChannel(20);
  sockets[0]!.emit("open");
  const r = speak("Anyone?");
  const deadline = Date.now() + 2000;
  while (!result(r) && Date.now() < deadline) await new Promise<void>((res) => setImmediate(res));
  expect(result(r)?.content[0]!.text).toContain("did not answer");
});

test("channel: replaced by another session's channel → does not reconnect (no flapping); unknown tool → -32602", async () => {
  const { lines, sockets } = makeChannel();
  sockets[0]!.emit("open");
  sockets[0]!.emit("close", undefined, BRIDGE_REPLACED_CODE);
  const ch2 = makeChannel();
  ch2.sockets[0]!.emit("open");
  ch2.sockets[0]!.emit("close", undefined, 1006);
  const deadline = Date.now() + 3000;
  while (ch2.sockets.length < 2 && Date.now() < deadline) await new Promise<void>((r) => setTimeout(r, 20));
  expect(ch2.sockets.length).toBe(2);
  expect(sockets.length).toBe(1);
  channels[0]!.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "rm", arguments: {} } }));
  expect(lines.find((l) => l.id === 9)?.error).toEqual({ code: -32602, message: "unknown tool" });
});

test("bridge: neither the user's turn nor Claude's speech is logged, also when speech or sending fails", () => {
  const output = captureOutput();
  try {
    const bridge = new ClaudeCodeBridge();
    const a = new FakeServerSocket();
    bridge.open(a);
    expect(bridge.forward("marker-utterance")).toBe(true);
    const speak = (text: unknown) => bridge.message(a, JSON.stringify({ type: "speak", id: "1", text }));
    const sinks: Parameters<ClaudeCodeBridge["setSink"]>[0][] = [
      () => ({ spoken: true }),
      () => ({ spoken: false, reason: "voice off" }),
      () => {
        throw new Error("tts down");
      },
    ];
    for (const sink of sinks) {
      bridge.setSink(sink);
      speak("marker-speech");
    }
    speak({ marker: true });
    bridge.message(a, "{marker");
    expect(a.sent.slice(1)).toEqual([
      { type: "speak_result", id: "1", spoken: true },
      { type: "speak_result", id: "1", spoken: false, reason: "voice off" },
      { type: "speak_result", id: "1", spoken: false, reason: "speech failed" },
    ]);
    a.send = () => {
      throw new Error("closed");
    };
    expect(bridge.forward("marker-lost")).toBe(false);
    const logged = output.text();
    expect(logged).toContain("[bridge] speak failed: tts down");
    expect(logged).not.toContain("marker");
  } finally {
    output.restore();
  }
});

test("bridge: a turn longer than the wire allows is cut, not dropped", () => {
  const bridge = new ClaudeCodeBridge();
  const a = new FakeServerSocket();
  bridge.open(a);
  expect(bridge.forward("x".repeat(MAX_BRIDGE_TEXT + 10))).toBe(true);
  expect((a.sent[0] as { text: string }).text.length).toBe(MAX_BRIDGE_TEXT);
});

test("bridge: with no channel, turns go to the headless fallback; a connected channel wins", () => {
  const bridge = new ClaudeCodeBridge();
  expect(bridge.connected).toBe(false);
  expect(bridge.unavailableReason).toContain("engine-voice channel");

  const sent: string[] = [];
  let available = true;
  let stopped = false;
  bridge.setFallback({
    get available() {
      return available;
    },
    get unavailableReason() {
      return available ? undefined : "Claude Code is not installed.";
    },
    forward: (t) => {
      sent.push(t);
      return true;
    },
    stop: () => {
      stopped = true;
    },
  });
  expect(bridge.connected).toBe(true);
  expect(bridge.unavailableReason).toBeUndefined();
  expect(bridge.forward("to headless")).toBe(true);
  expect(sent).toEqual(["to headless"]);

  const ws = new FakeServerSocket();
  bridge.open(ws);
  expect(bridge.forward("to channel")).toBe(true);
  expect(sent).toEqual(["to headless"]);
  expect(ws.sent.length).toBe(1);
  bridge.close(ws);

  available = false;
  expect(bridge.connected).toBe(false);
  expect(bridge.unavailableReason).toBe("Claude Code is not installed.");
  bridge.stop();
  expect(stopped).toBe(true);
});
