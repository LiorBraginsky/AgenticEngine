import { test, expect, setSystemTime } from "bun:test";
import type { ClientMessage } from "@agentic/voice-wire";
import { makeFakeSocket } from "./fake-voice-socket.js";
import type { CaptionEvent } from "./captions.js";
import type { PlaybackCounters } from "./playback-meter.js";
import { encodePcm16LE } from "./pcm.js";
import {
  MIC_REOPEN_MS,
  MIC_REOPEN_TRIES,
  MIC_STEADY_FRAMES,
  VoiceController,
  type MicCaptureLike,
  type SpeechPlayerLike,
  type VoiceIndicatorState,
} from "./voice-controller.js";

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

class FakeCapture implements MicCaptureLike {
  stopped = false;
  onFrame: ((f: Int16Array) => void) | undefined;
  readonly ready = deferred<void>();
  onOtherMic: (() => void) | undefined;
  start(onFrame: (f: Int16Array) => void, onOtherMic?: () => void): Promise<void> {
    this.onFrame = onFrame;
    this.onOtherMic = onOtherMic;
    return this.ready.promise;
  }
  stop(): void {
    this.stopped = true;
  }
}

class FakePlayer implements SpeechPlayerLike {
  chunks: number[][] = [];
  flushes = 0;
  closed = false;
  pending = 0;
  ducks: boolean[] = [];
  counters: PlaybackCounters | undefined;
  takeCounters(): PlaybackCounters | undefined {
    const c = this.counters;
    this.counters = undefined;
    return c;
  }
  pendingMs(): number {
    return this.pending;
  }
  enqueue(pcm: Int16Array): void {
    this.chunks.push(Array.from(pcm));
  }
  flush(): void {
    this.flushes += 1;
  }
  duck(on: boolean): void {
    this.ducks.push(on);
  }
  close(): void {
    this.closed = true;
  }
}

function setup(opts: { brain?: (text: string, onSent?: (clientSessionId: string) => void) => Promise<string | undefined> } = {}) {
  const fake = makeFakeSocket();
  const captures: FakeCapture[] = [];
  const players: FakePlayer[] = [];
  const states: { state: VoiceIndicatorState; detail?: string }[] = [];
  const brainCalls: string[] = [];
  const brainReplies: ReturnType<typeof deferred<string | undefined>>[] = [];
  const captions: CaptionEvent[] = [];
  const levels: number[] = [];
  const fallbacks: string[] = [];
  let now = 0;
  let timers: { at: number; fn: () => void; h: number }[] = [];
  let nextH = 0;
  const fire = (ms: number) => {
    now += ms;
    const due = timers.filter((t) => t.at <= now);
    timers = timers.filter((t) => t.at > now);
    for (const t of due) t.fn();
  };
  const ctl = new VoiceController({
    onCaption: (ev) => captions.push(ev),
    onLevel: (level) => levels.push(level),
    onFallback: (model) => fallbacks.push(model),
    timers: {
      set: (fn, ms) => {
        const h = ++nextH;
        timers.push({ at: now + ms, fn, h });
        return h;
      },
      clear: (h) => {
        timers = timers.filter((t) => t.h !== h);
      },
    },
    socketFactory: () => fake.ws,
    token: "test-token",
    createCapture: () => {
      const c = new FakeCapture();
      captures.push(c);
      return c;
    },
    createPlayer: () => {
      const p = new FakePlayer();
      players.push(p);
      return p;
    },
    askBrain:
      opts.brain ??
      ((text) => {
        brainCalls.push(text);
        const d = deferred<string | undefined>();
        brainReplies.push(d);
        return d.promise;
      }),
    onState: (state, detail) => states.push(detail === undefined ? { state } : { state, detail }),
  });
  const server = (msg: object) => fake.fire("message", { data: JSON.stringify(msg) });
  const speaks = () => fake.json().filter((m): m is Extract<ClientMessage, { type: "speak" }> => m?.type === "speak");
  return { fake, ctl, captures, players, states, brainCalls, brainReplies, server, speaks, captions, levels, fallbacks, fire, pendingTimers: () => timers.length };
}

const turn = (id: string, text = `said ${id}`) => ({ type: "user_turn", turn_id: id, text, lang: "uk" });

test("start: opens the socket, sends voice_start with the reply language, opens the mic and streams frames", () => {
  const t = setup();
  t.ctl.start("en");
  expect(t.ctl.active).toBe(true);
  expect(t.states[0]?.state).toBe("loading");
  t.fake.fire("open");
  expect(t.fake.json()).toEqual([{ type: "voice_start", reply_lang: "en" }]);
  expect(t.captures).toHaveLength(1);
  t.captures[0]!.onFrame!(Int16Array.from([3, 4]));
  expect(t.fake.binary().map((b) => Array.from(new Int16Array(b)))).toEqual([[3, 4]]);
});

test("voice_state drives the indicator; voice_error shows the error text", () => {
  const t = setup();
  t.ctl.start("auto");
  t.fake.fire("open");
  t.server({ type: "voice_state", state: "listening" });
  t.server({ type: "voice_state", state: "loading", detail: "parakeet" });
  t.server({ type: "voice_error", code: "worker_crashed", message: "worker died" });
  expect(t.states.slice(1)).toEqual([
    { state: "listening" },
    { state: "loading", detail: "parakeet" },
    { state: "error", detail: "worker died" },
  ]);
});

test("user_turn → askBrain(text) → speak{turn_id, text}", async () => {
  const t = setup();
  t.ctl.start("auto");
  t.fake.fire("open");
  t.server(turn("t1", "яка погода"));
  expect(t.brainCalls).toEqual(["яка погода"]);
  t.brainReplies[0]!.resolve("Сонячно.");
  await settle();
  expect(t.speaks()).toEqual([{ type: "speak", turn_id: "t1", text: "Сонячно." }]);
});

test("as soon as the turn is sent to the brain, turn_link tells the daemon which reply to follow", async () => {
  const t = setup({
    brain: (_text, onSent) => {
      onSent?.("cid-1");
      return Promise.resolve("Done.");
    },
  });
  t.ctl.start("auto");
  t.fake.fire("open");
  t.server(turn("t1"));
  await settle();
  const msgs = t.fake.json().filter((m) => m?.type === "turn_link" || m?.type === "speak");
  expect(msgs).toEqual([
    { type: "turn_link", turn_id: "t1", client_session_id: "cid-1" },
    { type: "speak", turn_id: "t1", text: "Done." },
  ]);
});

test("a turn retracted before it reached the brain still sends turn_link: the daemon's continuation gate ends that brain turn without effects", async () => {
  let sent: ((cid: string) => void) | undefined;
  const t = setup({
    brain: (_text, onSent) => {
      sent = onSent;
      return new Promise(() => undefined);
    },
  });
  t.ctl.start("auto");
  t.fake.fire("open");
  t.server(turn("t1"));
  t.server({ type: "turn_retracted", turn_id: "t1" });
  sent?.("cid-1");
  await settle();
  expect(t.fake.json().filter((m) => m?.type === "turn_link")).toEqual([
    { type: "turn_link", turn_id: "t1", client_session_id: "cid-1" },
  ]);
  expect(t.speaks()).toEqual([]);
});

test("a brain turn with no text reply still closes the daemon turn with an empty speak", async () => {
  const t = setup({ brain: async () => undefined });
  t.ctl.start("auto");
  t.fake.fire("open");
  t.server(turn("t1"));
  await settle();
  expect(t.speaks()).toEqual([{ type: "speak", turn_id: "t1", text: "" }]);
});

test("a turn retracted while the brain is thinking is never spoken", async () => {
  const t = setup();
  t.ctl.start("auto");
  t.fake.fire("open");
  t.server(turn("t1"));
  t.server({ type: "turn_retracted", turn_id: "t1" });
  t.brainReplies[0]!.resolve("late answer");
  await settle();
  expect(t.speaks()).toEqual([]);
});

test("stop() while the brain is thinking: nothing is spoken; mic, player and socket are closed", async () => {
  const t = setup();
  t.ctl.start("auto");
  t.fake.fire("open");
  t.server(turn("t1"));
  t.ctl.stop();
  expect(t.ctl.active).toBe(false);
  expect(t.captures[0]!.stopped).toBe(true);
  expect(t.players[0]!.closed).toBe(true);
  expect(t.fake.closed).toBe(true);
  expect(t.fake.json().at(-1)).toEqual({ type: "voice_stop" });
  expect(t.states.at(-1)).toEqual({ state: "idle" });
  t.brainReplies[0]!.resolve("too late");
  await settle();
  expect(t.speaks()).toEqual([]);
});

test("one brain turn at a time: turns arriving meanwhile queue the newest only", async () => {
  const t = setup();
  t.ctl.start("auto");
  t.fake.fire("open");
  t.server(turn("t1"));
  t.server(turn("t2"));
  t.server(turn("t3"));
  expect(t.brainCalls).toEqual(["said t1"]);
  t.brainReplies[0]!.resolve("a1");
  await settle();
  expect(t.brainCalls).toEqual(["said t1", "said t3"]);
  t.brainReplies[1]!.resolve("a3");
  await settle();
  expect(t.speaks().map((s) => [s.turn_id, s.text])).toEqual([["t1", "a1"], ["t3", "a3"]]);
});

test("retracting the queued turn drops it before it reaches the brain", async () => {
  const t = setup();
  t.ctl.start("auto");
  t.fake.fire("open");
  t.server(turn("t1"));
  t.server(turn("t2"));
  t.server({ type: "turn_retracted", turn_id: "t2" });
  t.brainReplies[0]!.resolve("a1");
  await settle();
  expect(t.brainCalls).toEqual(["said t1"]);
});

test("speech audio is played; barge_in flushes, reports playback_stopped, drops in-transit audio until speak_started", () => {
  const t = setup();
  t.ctl.start("auto");
  t.fake.fire("open");
  const audio = (s: number[]) => t.fake.fire("message", { data: encodePcm16LE(Int16Array.from(s)) });
  audio([1, 2]);
  expect(t.players[0]!.chunks).toEqual([[1, 2]]);
  t.server({ type: "barge_in" });
  expect(t.players[0]!.flushes).toBe(1);
  expect(t.fake.json().at(-1)).toEqual({ type: "playback_stopped" });
  audio([9, 9]);
  expect(t.players[0]!.chunks).toEqual([[1, 2]]);
  t.server({ type: "speak_started", turn_id: "t2", lang: "uk" });
  audio([5]);
  expect(t.players[0]!.chunks).toEqual([[1, 2], [5]]);
});

test("the daemon lowers the volume and brings it back; a new reply always starts at full volume", () => {
  const t = setup();
  t.ctl.start("auto");
  t.fake.fire("open");
  t.server({ type: "duck", on: true });
  t.server({ type: "duck", on: false });
  expect(t.players[0]!.ducks).toEqual([true, false]);
  t.server({ type: "duck", on: true });
  t.server({ type: "speak_started", turn_id: "t2", lang: "en" });
  expect(t.players[0]!.ducks.at(-1)).toBe(false);
  expect(t.players[0]!.flushes).toBe(0);
});

test("hush: playback stops now, the daemon is told, in-transit audio and captions of that reply are dropped; the session stays", () => {
  const t = setup();
  t.ctl.start("auto");
  t.fake.fire("open");
  const audio = (s: number[]) => t.fake.fire("message", { data: encodePcm16LE(Int16Array.from(s)) });
  t.server({ type: "speak_started", turn_id: "t1", lang: "en" });
  audio([1, 2]);
  t.players[0]!.pending = 500;
  t.server({ type: "speak_text", turn_id: "t1", text: "A sentence not heard yet." });
  expect(t.pendingTimers()).toBe(1);
  t.ctl.hush();
  expect(t.pendingTimers()).toBe(0);
  t.server({ type: "speak_text", turn_id: "t1", text: "A sentence still on its way." });
  expect(t.pendingTimers()).toBe(0);
  expect(t.players[0]!.flushes).toBe(1);
  expect(t.fake.json().at(-1)).toEqual({ type: "playback_stopped" });
  audio([9, 9]);
  expect(t.players[0]!.chunks).toEqual([[1, 2]]);
  expect(t.ctl.active).toBe(true);
  t.server({ type: "speak_started", turn_id: "t2", lang: "en" });
  audio([5]);
  expect(t.players[0]!.chunks).toEqual([[1, 2], [5]]);
});

test("hush with no session does nothing", () => {
  const t = setup();
  t.ctl.hush();
  expect(t.players).toHaveLength(0);
});

test("setMuted(true) stops the mic at once and tells the daemon; unmute reopens it", () => {
  const t = setup();
  t.ctl.start("auto");
  t.fake.fire("open");
  t.ctl.setMuted(true);
  expect(t.captures[0]!.stopped).toBe(true);
  expect(t.fake.json().at(-1)).toEqual({ type: "mute", muted: true });
  expect(t.states.at(-1)).toEqual({ state: "muted" });
  t.captures[0]!.onFrame!(Int16Array.from([1]));
  t.server({ type: "voice_state", state: "listening" });
  expect(t.fake.binary()).toEqual([]);
  expect(t.states.at(-1)).toEqual({ state: "muted" });

  t.ctl.setMuted(false);
  expect(t.fake.json().at(-1)).toEqual({ type: "mute", muted: false });
  expect(t.captures).toHaveLength(2);
  expect(t.captures[1]!.stopped).toBe(false);
});

test("starting while muted never opens the mic", () => {
  const t = setup();
  t.ctl.setMuted(true);
  t.ctl.start("auto");
  t.fake.fire("open");
  expect(t.captures).toHaveLength(0);
  expect(t.fake.json()).toEqual([{ type: "voice_start", reply_lang: "auto" }, { type: "mute", muted: true }]);
  expect(t.states.at(-1)).toEqual({ state: "muted" });
});

test("a capture that finishes opening after stop() is closed immediately", async () => {
  const t = setup();
  t.ctl.start("auto");
  const cap = t.captures[0]!;
  t.ctl.stop();
  cap.stopped = false;
  cap.ready.resolve();
  await settle();
  expect(cap.stopped).toBe(true);
});

test("mic permission denied → error state and the session ends", async () => {
  const t = setup();
  t.ctl.start("auto");
  t.fake.fire("open");
  t.captures[0]!.ready.reject(new Error("NotAllowedError"));
  await settle();
  expect(t.ctl.active).toBe(false);
  expect(t.fake.closed).toBe(true);
  expect(t.states.at(-1)).toEqual({ state: "error", detail: "Microphone unavailable: NotAllowedError" });
});

test("the daemon closing the socket ends the session with an error", () => {
  const t = setup();
  t.ctl.start("auto");
  t.fake.fire("open");
  t.fake.fire("close");
  expect(t.ctl.active).toBe(false);
  expect(t.captures[0]!.stopped).toBe(true);
  expect(t.states.at(-1)).toEqual({ state: "error", detail: "Voice connection lost" });
});

test("the daemon ending the session on purpose (close 1000: voice switched off) ends it quietly, once", () => {
  const t = setup();
  t.ctl.start("auto");
  t.fake.fire("open");
  t.fake.fire("close", { code: 1000 });
  expect(t.ctl.active).toBe(false);
  expect(t.captures[0]!.stopped).toBe(true);
  expect(t.states.at(-1)).toEqual({ state: "idle" });
  expect(t.states.some((s) => s.state === "error")).toBe(false);
  const n = t.states.length;
  t.fake.fire("close", { code: 1000 });
  expect(t.states.length).toBe(n);
});

test("any other close code (1001: the daemon is stopping) is a lost connection", () => {
  const t = setup();
  t.ctl.start("auto");
  t.fake.fire("open");
  t.fake.fire("close", { code: 1001 });
  expect(t.ctl.active).toBe(false);
  expect(t.states.at(-1)).toEqual({ state: "error", detail: "Voice connection lost" });
});

test("a fatal daemon error (voice_state error) closes the mic and ends the session", () => {
  const t = setup();
  t.ctl.start("auto");
  t.fake.fire("open");
  t.server({ type: "voice_error", code: "worker_crashed", message: "voice worker exited" });
  expect(t.ctl.active).toBe(true);
  t.server({ type: "voice_state", state: "error", detail: "worker_crashed" });
  expect(t.ctl.active).toBe(false);
  expect(t.captures[0]!.stopped).toBe(true);
  expect(t.states.at(-1)).toEqual({ state: "error", detail: "worker_crashed" });
});

test("unmute restores the daemon's last state instead of claiming 'listening'", () => {
  const t = setup();
  t.ctl.start("auto");
  t.fake.fire("open");
  t.ctl.setMuted(true);
  t.server({ type: "voice_state", state: "loading", detail: "holos-uk" });
  expect(t.states.at(-1)).toEqual({ state: "muted" });
  t.ctl.setMuted(false);
  expect(t.states.at(-1)).toEqual({ state: "loading", detail: "holos-uk" });
});

test("captions: partial, final turn and activity pass through; start resets", () => {
  const t = setup();
  t.ctl.start("auto");
  expect(t.captions).toEqual([{ type: "reset" }]);
  t.server({ type: "user_partial", text: "what's on", draft_chars: 2 });
  t.server(turn("t1", "what's on my plate"));
  t.server({ type: "activity", turn_id: "t1", label: "Searching memory…" });
  t.server({ type: "turn_retracted", turn_id: "t1" });
  expect(t.captions.slice(1)).toEqual([
    { type: "partial", text: "what's on", draft: 2 },
    { type: "user", text: "what's on my plate" },
    { type: "activity", text: "Searching memory…" },
    { type: "retract" },
  ]);
});

test("work that takes over a second shows as working, until it ends or Engine speaks; shorter work does not blink", () => {
  const t = setup();
  const shown = (): string | undefined => t.states.at(-1)?.state;
  const working = (on: boolean, turn_id = "t1") => t.server({ type: "working", turn_id, on });
  t.ctl.start("auto");
  t.server({ type: "voice_state", state: "thinking" });
  working(true);
  t.fire(900);
  working(false);
  t.fire(5_000);
  expect(t.states.map((s) => s.state)).not.toContain("working");

  working(true);
  t.fire(1_000);
  expect(shown()).toBe("working");
  working(false);
  expect(shown()).toBe("thinking");

  working(true);
  t.fire(1_000);
  t.server({ type: "voice_state", state: "listening" });
  expect(shown()).toBe("working");
  t.server({ type: "voice_state", state: "hearing" });
  expect(shown()).toBe("hearing");
  t.server({ type: "voice_state", state: "thinking" });
  working(false, "older");
  expect(shown()).toBe("working");
  t.server({ type: "turn_retracted", turn_id: "t1" });
  expect(shown()).toBe("thinking");
});

test("words before the work: Speaking while they sound, then Working although the turn still counts as speaking", () => {
  const t = setup();
  const shown = (): string | undefined => t.states.at(-1)?.state;
  const sounds = (ms: number): void => {
    t.players[0]!.pending = ms;
    t.fake.fire("message", { data: Int16Array.from([1, 2]).buffer });
  };
  t.ctl.start("auto");
  t.server({ type: "speak_started", turn_id: "t1" });
  t.server({ type: "voice_state", state: "speaking" });
  sounds(1_500);
  t.server({ type: "working", turn_id: "t1", on: true });
  t.fire(1_000);
  t.players[0]!.pending = 0;
  t.fire(1_500);
  expect(shown()).toBe("speaking");
  t.fire(1_000);
  expect(shown()).toBe("working");

  const before = t.states.length;
  for (let i = 0; i < 10; i++) {
    sounds(400);
    t.fire(400);
    t.players[0]!.pending = 0;
    t.fire(300);
  }
  expect(t.states.slice(before).map((s) => s.state)).toEqual(["speaking"]);
  t.fire(1_000);
  expect(shown()).toBe("working");

  t.server({ type: "working", turn_id: "t1", on: false });
  expect(shown()).toBe("thinking");
  sounds(400);
  expect(shown()).toBe("speaking");
  t.ctl.stop();
  expect(t.pendingTimers()).toBe(0);
});

test("with the mic off, and after the talk is over, work does not change what shows", () => {
  const t = setup();
  t.ctl.start("auto");
  t.server({ type: "voice_state", state: "thinking" });
  t.ctl.setMuted(true);
  t.server({ type: "working", turn_id: "t1", on: true });
  t.fire(1_000);
  expect(t.states.at(-1)).toEqual({ state: "muted" });
  t.ctl.setMuted(false);
  expect(t.states.at(-1)).toEqual({ state: "working" });
  t.ctl.stop();
  t.fire(5_000);
  expect(t.states.at(-1)).toEqual({ state: "idle" });
  expect(t.pendingTimers()).toBe(0);
});

test("captions: a spoken sentence shows when its audio starts, after what is already queued", () => {
  const t = setup();
  t.ctl.start("auto");
  t.server({ type: "speak_started", turn_id: "t1", lang: "en" });
  t.players[0]!.pending = 0;
  t.server({ type: "speak_text", turn_id: "t1", text: "Two things." });
  t.fire(0);
  expect(t.captions.at(-1)).toEqual({ type: "engine", text: "Two things." });
  t.players[0]!.pending = 1500;
  t.server({ type: "speak_text", turn_id: "t1", text: "And a PR." });
  t.fire(1000);
  expect(t.captions.at(-1)).toEqual({ type: "engine", text: "Two things." });
  t.fire(500);
  expect(t.captions.at(-1)).toEqual({ type: "engine", text: "And a PR." });
});

test("captions: barge-in and stop drop sentences that will not play", () => {
  const t = setup();
  t.ctl.start("auto");
  t.server({ type: "speak_started", turn_id: "t1", lang: "en" });
  t.players[0]!.pending = 2000;
  t.server({ type: "speak_text", turn_id: "t1", text: "never shown" });
  t.server({ type: "barge_in" });
  expect(t.pendingTimers()).toBe(0);
  t.server({ type: "speak_text", turn_id: "t1", text: "late" });
  t.fire(5000);
  expect(t.captions.some((c) => c.type === "engine")).toBe(false);

  t.server({ type: "speak_started", turn_id: "t2", lang: "en" });
  t.server({ type: "speak_text", turn_id: "t2", text: "cut by stop" });
  t.ctl.stop();
  expect(t.pendingTimers()).toBe(0);
});

test("captions: a retracted turn's activity and sentences are dropped, so the merged words stay one line", () => {
  const t = setup();
  t.ctl.start("auto");
  t.server(turn("t1", "Okay and"));
  t.server({ type: "turn_retracted", turn_id: "t1" });
  t.server({ type: "activity", turn_id: "t1", label: "Searching memory…" });
  t.server({ type: "speak_started", turn_id: "t1", lang: "en" });
  t.server({ type: "speak_text", turn_id: "t1", text: "stale" });
  t.fire(10_000);
  t.server({ type: "user_partial", text: "Okay and one more thing" });
  expect(t.captions.slice(1)).toEqual([
    { type: "user", text: "Okay and" },
    { type: "retract" },
    { type: "partial", text: "Okay and one more thing" },
  ]);
});

test("Claude Code target: sent on start and on change; bridge_turn is a caption and never reaches the brain", () => {
  const t = setup();
  t.ctl.setTarget("claude_code");
  t.ctl.start("auto");
  t.fake.fire("open");
  expect(t.fake.json()).toEqual([
    { type: "voice_start", reply_lang: "auto" },
    { type: "voice_target", target: "claude_code" },
  ]);
  t.server({ type: "bridge_turn", turn_id: "t1", text: "що з білдом?" });
  expect(t.brainCalls).toEqual([]);
  expect(t.captions).toContainEqual({ type: "user", text: "що з білдом?" });
  t.ctl.setTarget("engine");
  expect(t.fake.json().at(-1)).toEqual({ type: "voice_target", target: "engine" });
  expect(t.ctl.voiceTarget).toBe("engine");
});

test("voice_end: the mic closes at once, the queued goodbye plays out, then voice ends (idle, voice_stop)", () => {
  const t = setup();
  t.ctl.start("auto");
  t.fake.fire("open");
  t.server({ type: "voice_state", state: "speaking" });
  t.players[0]!.pending = 800;
  t.server({ type: "voice_end", reason: "user_asked" });
  expect(t.captures[0]!.stopped).toBe(true);
  expect(t.ctl.active).toBe(true);
  expect(t.players[0]!.flushes).toBe(0);
  t.fire(800);
  expect(t.ctl.active).toBe(true);
  t.fire(200);
  expect(t.ctl.active).toBe(false);
  expect(t.states.at(-1)).toEqual({ state: "idle" });
  expect(t.fake.json().at(-1)).toEqual({ type: "voice_stop" });
});

test("voice_end never holds the session past END_DRAIN_MAX_MS; a stop before it fires is not undone", () => {
  const t = setup();
  t.ctl.start("auto");
  t.fake.fire("open");
  t.players[0]!.pending = 60_000;
  t.server({ type: "voice_end", reason: "user_asked" });
  t.fire(15_000);
  expect(t.ctl.active).toBe(false);

  const u = setup();
  u.ctl.start("auto");
  u.fake.fire("open");
  u.server({ type: "voice_end", reason: "user_asked" });
  u.ctl.stop();
  u.ctl.start("auto");
  u.fire(1_000);
  expect(u.ctl.active).toBe(true);
});

test("voice_end: unmuting during the goodbye does not reopen the mic; a repeated voice_end changes nothing", () => {
  const t = setup();
  t.ctl.start("auto");
  t.fake.fire("open");
  t.players[0]!.pending = 500;
  t.server({ type: "voice_end", reason: "user_asked" });
  t.server({ type: "voice_end", reason: "user_asked" });
  expect(t.pendingTimers()).toBe(1);
  t.ctl.setMuted(true);
  t.ctl.setMuted(false);
  expect(t.captures).toHaveLength(1);
  t.fire(650);
  expect(t.ctl.active).toBe(false);
});

test("the mic level is told while Engine listens, is zero while it answers, and stops with the mic", () => {
  const t = setup();
  const loud = new Int16Array(640).fill(9_000);
  t.ctl.start("auto");
  const mic = t.captures[0]!;
  const levelsIn = (state: string): number[] => {
    t.levels.length = 0;
    t.server({ type: "voice_state", state });
    mic.onFrame!(loud);
    return [...t.levels];
  };
  for (const state of ["listening", "hearing"]) expect(levelsIn(state)[0]).toBeGreaterThan(0.5);
  for (const state of ["thinking", "speaking"]) expect(levelsIn(state)).toEqual([0]);
  t.server({ type: "voice_state", state: "listening" });
  t.ctl.setMuted(true);
  t.levels.length = 0;
  mic.onFrame!(loud);
  expect(t.levels).toEqual([]);
});

test("the room noise learned before a mute is still known after it", () => {
  const t = setup();
  const fan = Int16Array.from({ length: 640 }, (_, i) => (i % 2 === 0 ? 410 : -410));
  t.ctl.start("auto");
  t.server({ type: "voice_state", state: "listening" });
  for (let i = 0; i < 250; i++) t.captures[0]!.onFrame!(fan);
  expect(t.levels[0]).toBeGreaterThan(0);
  t.ctl.setMuted(true);
  t.ctl.setMuted(false);
  t.levels.length = 0;
  t.captures[1]!.onFrame!(fan);
  expect(t.levels).toEqual([0]);
});

test("voice_fallback names the voice that is not speaking and leaves the conversation as it is", () => {
  const t = setup();
  t.ctl.start("auto");
  t.fake.fire("open");
  t.server({ type: "voice_state", state: "speaking" });
  t.server({ type: "voice_fallback", model: "kokoro-en" });
  expect(t.fallbacks).toEqual(["kokoro-en"]);
  expect(t.ctl.active).toBe(true);
  expect(t.states.at(-1)).toEqual({ state: "speaking" });
});

const PLAYED: PlaybackCounters = { played_ms: 4000, gaps: 1, gap_ms: 300, stalls: 2, stall_ms: 180, page_late_ms: 12, sample_rate: 48_000 };

test("how a reply played is reported once its last sound is over, with whether the mic was open", () => {
  const t = setup();
  const reports = () => t.fake.json().filter((m) => m?.type === "playback_report");
  t.ctl.start("auto");
  t.fake.fire("open");
  t.server({ type: "speak_started", turn_id: "t1", lang: "en" });
  t.players[0]!.counters = PLAYED;
  t.players[0]!.pending = 900;
  t.server({ type: "speak_done", turn_id: "t0" });
  expect(t.pendingTimers()).toBe(0);
  t.server({ type: "speak_done", turn_id: "t1" });
  t.fire(899);
  expect(reports()).toEqual([]);
  t.players[0]!.pending = 200;
  t.fire(1);
  expect(reports()).toEqual([]);
  t.players[0]!.pending = 0;
  t.fire(200);
  expect(reports()).toEqual([{ type: "playback_report", ...PLAYED, mic: true }]);
  t.server({ type: "speak_started", turn_id: "t2", lang: "en" });
  t.players[0]!.counters = PLAYED;
  t.ctl.setMuted(true);
  expect(reports()[1]).toMatchObject({ mic: true });
  t.players[0]!.counters = PLAYED;
  t.server({ type: "speak_done", turn_id: "t2" });
  t.fire(0);
  expect(reports()[2]).toMatchObject({ mic: false });
});

test("a reply that is cut short is still reported, and leaves no timer behind", () => {
  const t = setup();
  t.ctl.start("auto");
  t.fake.fire("open");
  t.server({ type: "speak_started", turn_id: "t1", lang: "en" });
  t.players[0]!.counters = PLAYED;
  t.players[0]!.pending = 900;
  t.server({ type: "speak_done", turn_id: "t1" });
  expect(t.pendingTimers()).toBe(1);
  t.server({ type: "barge_in" });
  expect(t.pendingTimers()).toBe(0);
  expect(t.fake.json().slice(-2).map((m) => m?.type)).toEqual(["playback_report", "playback_stopped"]);
  t.server({ type: "speak_started", turn_id: "t2", lang: "en" });
  t.players[0]!.counters = PLAYED;
  t.server({ type: "speak_done", turn_id: "t2" });
  t.ctl.stop();
  expect(t.pendingTimers()).toBe(0);
  expect(t.fake.json().slice(-2).map((m) => m?.type)).toEqual(["playback_report", "voice_stop"]);
});

test("another microphone in the middle of a conversation is opened after a moment, and the old one is closed at once", () => {
  const t = setup();
  t.ctl.start("auto");
  t.fake.fire("open");
  t.captures[0]!.onOtherMic!();
  expect(t.captures).toHaveLength(1);
  expect(t.captures[0]!.stopped).toBe(true);
  t.fire(MIC_REOPEN_MS);
  expect(t.captures).toHaveLength(2);
  t.captures[0]!.onFrame!(Int16Array.from([1]));
  t.captures[1]!.onFrame!(Int16Array.from([2]));
  expect(t.fake.binary().map((b) => Array.from(new Int16Array(b)))).toEqual([[2]]);
  t.captures[1]!.onOtherMic!();
  t.ctl.setMuted(true);
  t.fire(60_000);
  expect(t.captures).toHaveLength(2);
});

test("a microphone that went away gets some time to come back; the conversation ends only when none does", async () => {
  const t = setup();
  t.ctl.start("auto");
  t.fake.fire("open");
  t.captures[0]!.onOtherMic!();
  for (let i = 1; i <= MIC_REOPEN_TRIES; i++) {
    t.fire(MIC_REOPEN_MS * 2 ** (i - 1));
    expect(t.captures).toHaveLength(i + 1);
    expect(t.ctl.active).toBe(true);
    t.captures[i]!.ready.reject(new Error("no device"));
    await settle();
  }
  expect(t.ctl.active).toBe(false);
  expect(t.states.at(-1)).toEqual({ state: "error", detail: "Microphone unavailable: no device" });
  t.fire(60_000);
  expect(t.captures).toHaveLength(MIC_REOPEN_TRIES + 1);
});

test("a microphone that changes while it is still opening does not end the conversation when that opening fails", async () => {
  const t = setup();
  t.ctl.start("auto");
  t.fake.fire("open");
  t.captures[0]!.onOtherMic!();
  t.captures[0]!.ready.reject(new Error("Context is closed"));
  await settle();
  expect(t.ctl.active).toBe(true);
  t.fire(MIC_REOPEN_MS);
  expect(t.captures).toHaveLength(2);
});

test("after unmute a missing microphone gets time to come back, a denied one ends the conversation at once", async () => {
  const t = setup();
  t.ctl.start("auto");
  t.fake.fire("open");
  t.captures[0]!.onFrame!(Int16Array.from([1]));
  t.ctl.setMuted(true);
  t.ctl.setMuted(false);
  t.captures[1]!.ready.reject(new Error("no device"));
  await settle();
  expect(t.ctl.active).toBe(true);
  t.fire(MIC_REOPEN_MS);
  t.captures[2]!.ready.reject(Object.assign(new Error("denied"), { name: "NotAllowedError" }));
  await settle();
  expect(t.ctl.active).toBe(false);
  expect(t.states.at(-1)).toEqual({ state: "error", detail: "Microphone unavailable: denied" });
});

test("a microphone that keeps going away ends the conversation; one that worked steadily starts the count again", () => {
  const run = (frames: number): boolean => {
    const t = setup();
    t.ctl.start("auto");
    t.fake.fire("open");
    for (let i = 0; i <= MIC_REOPEN_TRIES; i++) {
      for (let f = 0; f < frames; f++) t.captures[i]!.onFrame!(Int16Array.from([1]));
      t.captures[i]!.onOtherMic!();
      t.fire(60_000);
    }
    return t.ctl.active;
  };
  expect(run(1)).toBe(false);
  expect(run(MIC_STEADY_FRAMES)).toBe(true);
});

test("a question asked with a button waits for the session to be ready, then its reply is linked and spoken", async () => {
  const asked: string[] = [];
  const { ctl, fake, server } = setup({ brain: (text, onSent) => (asked.push(text), onSent?.("c1"), Promise.resolve("Bear is cheaper.")) });
  ctl.ask("“Compare apps”?");
  ctl.start("auto");
  fake.fire("open");
  server({ type: "voice_state", state: "loading" });
  await settle();
  expect(asked).toEqual([]);
  server({ type: "voice_state", state: "listening" });
  server({ type: "voice_state", state: "listening" });
  await settle();
  expect(asked).toEqual(["“Compare apps”?"]);
  const [link, speak] = fake.json().slice(-2) as { type: string; turn_id: string }[];
  expect([link!.type, speak!.type, link!.turn_id === speak!.turn_id, link!.turn_id.startsWith("ask-")]).toEqual(["turn_link", "speak", true, true]);
});

test("a question asked with a button is forgotten when the conversation ends before it was ready", async () => {
  const { ctl, brainCalls, server } = setup();
  ctl.start("auto");
  ctl.ask("“Compare apps”?");
  ctl.stop();
  ctl.start("auto");
  server({ type: "voice_state", state: "listening" });
  await settle();
  expect(brainCalls).toEqual([]);
});

test("a question asked while Engine talks or hears the person stops the talk and waits until it is quiet", async () => {
  const { ctl, fake, server, brainCalls, brainReplies } = setup();
  ctl.start("auto");
  fake.fire("open");
  server({ type: "voice_state", state: "speaking" });
  ctl.ask("“Compare apps”?");
  expect(fake.json().at(-1)).toEqual({ type: "playback_stopped" });
  server({ type: "voice_state", state: "hearing" });
  await settle();
  expect(brainCalls).toEqual([]);
  server(turn("t1", "one more thing"));
  server({ type: "voice_state", state: "listening" });
  await settle();
  expect(brainCalls).toEqual(["one more thing"]);
  brainReplies[0]!.resolve("Sure.");
  await settle();
  expect(brainCalls).toEqual(["one more thing", "“Compare apps”?"]);
});

test("a question asked during the goodbye is asked in the conversation opened next", async () => {
  const { ctl, fake, server, brainCalls } = setup();
  ctl.start("auto");
  fake.fire("open");
  server({ type: "voice_end", reason: "user_asked" });
  ctl.ask("“Compare apps”?");
  expect(ctl.active).toBe(false);
  ctl.start("auto");
  fake.fire("open");
  server({ type: "voice_state", state: "listening" });
  await settle();
  expect(brainCalls).toEqual(["“Compare apps”?"]);
});

test("a question asked during a running turn comes after it", async () => {
  const { ctl, fake, server, brainCalls, brainReplies } = setup();
  ctl.start("auto");
  fake.fire("open");
  server({ type: "voice_state", state: "listening" });
  server(turn("t1", "first"));
  ctl.ask("“Compare apps”?");
  expect(brainCalls).toEqual(["first"]);
  brainReplies[0]!.resolve("Done.");
  await settle();
  expect(brainCalls).toEqual(["first", "“Compare apps”?"]);
});

test("a question that could not be asked in time is not asked in a later conversation", async () => {
  const { ctl, fake, server, brainCalls } = setup();
  const before = Date.now();
  ctl.ask("“Compare apps”?");
  setSystemTime(before + 61_000);
  try {
    ctl.start("auto");
    fake.fire("open");
    server({ type: "voice_state", state: "listening" });
    await settle();
    expect(brainCalls).toEqual([]);
  } finally {
    setSystemTime();
  }
});

const skipped = (id: string, text = `said ${id}`) => ({ type: "turn_skipped", turn_id: id, text });
const shownSkip = (id: string, text = `said ${id}`): CaptionEvent => ({ type: "skipped", turnId: id, text });

function listening() {
  const t = setup();
  t.ctl.start("en");
  t.fake.fire("open");
  t.server({ type: "voice_state", state: "listening" });
  t.captions.length = 0;
  return { ...t, answers: () => t.fake.json().filter((m) => m?.type === "answer_skipped") };
}

test("a skipped phrase is shown and never reaches the brain; Answer sends its id once and makes it the user's line", () => {
  const t = listening();
  t.server(skipped("t1"));
  expect(t.captions).toEqual([shownSkip("t1")]);
  expect(t.brainCalls).toEqual([]);
  t.ctl.answerSkipped("t1");
  t.ctl.answerSkipped("t1");
  expect(t.answers()).toEqual([{ type: "answer_skipped", turn_id: "t1" }]);
  t.fire(6_000);
  expect(t.captions).toEqual([shownSkip("t1"), { type: "user", text: "said t1" }]);
});

test("the turn that Answer opened goes to the brain without a second line of the same words", () => {
  const t = listening();
  t.server(skipped("t1"));
  t.ctl.answerSkipped("t1");
  t.server(turn("t1"));
  expect(t.brainCalls).toEqual(["said t1"]);
  t.server(turn("t2"));
  expect(t.captions).toEqual([shownSkip("t1"), { type: "user", text: "said t1" }, { type: "user", text: "said t2" }]);
});

test("of two phrases skipped in a row only the last can be answered, and each gets its own 6 s", () => {
  const t = listening();
  t.server(skipped("t1"));
  t.fire(4_000);
  t.server(skipped("t2"));
  t.ctl.answerSkipped("t1");
  expect(t.answers()).toEqual([]);
  t.fire(5_999);
  expect(t.captions).toEqual([shownSkip("t1"), shownSkip("t2")]);
  t.fire(1);
  expect(t.captions.at(-1)).toEqual({ type: "skip_over" });
  t.ctl.answerSkipped("t2");
  expect(t.answers()).toEqual([]);
});

const ends: [string, (t: ReturnType<typeof listening>) => void][] = [
  ["stop", (t) => t.ctl.stop()],
  ["mute", (t) => t.ctl.setMuted(true)],
  ["the end of the talk", (t) => t.server({ type: "voice_end", reason: "user_asked" })],
];
for (const [name, end] of ends) {
  test(`${name} takes a skipped phrase away, and one that comes later is not shown`, () => {
    const t = listening();
    t.server(skipped("t1"));
    end(t);
    t.ctl.answerSkipped("t1");
    t.server(skipped("t2"));
    expect(t.captions).toEqual([shownSkip("t1"), { type: "skip_over" }]);
    expect(t.answers()).toEqual([]);
  });
}

test("stop leaves no timer of a skipped phrase behind", () => {
  const t = listening();
  t.server(skipped("t1"));
  expect(t.pendingTimers()).toBe(1);
  t.ctl.stop();
  expect(t.pendingTimers()).toBe(0);
});
