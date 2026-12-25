import { afterAll, afterEach, expect, test } from "bun:test";
import { resolve } from "node:path";
import { ChainRecorder, missingStep } from "./chain.js";
import { CLEANUP_LIMIT_MS, Engine, REPO_ROOT, closeBrowser, waitFor } from "./harness.js";
import { micShim, pcmToBase64, toneBurst } from "./mic-shim.js";
import { UNPAINTED_ORB } from "./tauri-shim.js";

const T = 90_000;
const FAKE_WORKER = resolve(REPO_ROOT, "packages/voice-worker/voice_worker.py");
const REPLY = "Hello from the fake model. This is the second sentence.";

const model = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    if (!new URL(req.url).pathname.endsWith("/chat/completions")) return new Response("no", { status: 404 });
    const chunk = (delta: object, finish: string | null = null): string =>
      `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    const [a, b] = [REPLY.slice(0, 27), REPLY.slice(27)];
    const body = [chunk({ role: "assistant", content: a }), chunk({ content: b }), chunk({}, "stop"), "data: [DONE]\n\n"].join("");
    return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
  },
});

let engine: Engine | undefined;
afterEach(async () => {
  const e = engine;
  engine = undefined;
  if (e) {
    const errors = [...e.pageErrors].flatMap(([w, errs]) => errs.map((x) => `${w}: ${x}`));
    await e.stop();
    expect(errors).toEqual([]);
  }
}, CLEANUP_LIMIT_MS);
afterAll(async () => {
  await closeBrowser();
  await model.stop(true);
});

test("a spoken turn runs the whole chain in order: pill, mic, STT, brain, speech, back to listening", async () => {
  const rec = new ChainRecorder();
  engine = await Engine.start({
    llmProvider: "llm",
    onFrame: rec.tap,
    initScripts: [micShim(), UNPAINTED_ORB],
    env: {
      AGENTIC_VOICE: "1",
      AGENTIC_VOICE_PREWARM: "0",
      AGENTIC_VOICE_WORKER_CMD: JSON.stringify(["python3", FAKE_WORKER, "--fake"]),
      AGENTIC_MODEL_BRAIN: "openai-compat:m@fake",
      AGENTIC_PROVIDER_FAKE_BASE_URL: `http://127.0.0.1:${model.port}/v1`,
      EMBEDDING_PROVIDER: "none",
      MEMORY_PROVIDER: "dumb-tail",
    },
  });
  const e = engine;
  await e.open("widget", "widget.html");
  const main = await e.open("main", "index.html");
  await main.locator("#voice-toggle").waitFor({ state: "attached" });

  await main.evaluate(() => (globalThis as unknown as { __e2eDeliver(e: string, p: unknown): void }).__e2eDeliver("voice-hotkey", null));
  await waitFor("the voice socket to listen", () => rec.first("voice_state", 0, (s) => s.state === "listening"), 30_000);
  expect(await main.evaluate(() => (globalThis as unknown as { document: { documentElement: { dataset: Record<string, string | undefined> } } }).document.documentElement.dataset["layout"])).toBe("companion");
  expect(await main.evaluate(() => (globalThis as unknown as { __e2eMic: { opened: number } }).__e2eMic.opened)).toBe(1);
  expect(await main.locator("#companion .presence").getAttribute("data-state")).toBe("listening");
  await e.shot(main, "voice-chain-pill-listening");

  const mark = rec.events.length;
  const clip = pcmToBase64(toneBurst(16_000, 900, 1_400));
  await main.evaluate(([b64]) => (globalThis as unknown as { __e2eMic: { play(b: string, r: number): Promise<void> } }).__e2eMic.play(b64!, 16_000), [clip] as const);

  await waitFor("the reply to be spoken", () => rec.first("speak_done", mark), 30_000);
  await waitFor("listening again", () => {
    if (rec.events.findIndex((x, i) => i >= mark && x.kind === "speak_done") < 0) return undefined;
    const last = rec.since(mark).filter((x) => x.kind === "voice_state").at(-1);
    return last?.kind === "voice_state" && last.state === "listening" ? true : undefined;
  }, 15_000);
  await waitFor("the orb listening again", async () => (await main.locator("#companion .presence").getAttribute("data-state")) === "listening" || undefined);
  await e.shot(main, "voice-chain-pill-after-reply");

  const turn = rec.since(mark);
  for (const strand of [
    ["user_turn", "session_start", "session_ack", "reply_text", "session_end"],
    ["user_turn", "turn_link", "speak_started", "speech_audio", "speak_done"],
  ] as const) {
    const step = missingStep(turn, strand);
    if (step !== undefined) throw new Error(`chain broke before "${step}":\n${rec.timeline(mark)}`);
  }

  const heard = rec.first("user_turn", mark)!;
  expect(heard.text).toMatch(/^fake transcript \d+ samples$/);
  expect(rec.first("session_start", mark)!.text).toBe(heard.text);
  const link = rec.first("turn_link", mark)!;
  expect(link.turnId).toBe(heard.turnId);
  expect(link.clientSessionId).toBe(rec.first("session_start", mark)!.clientSessionId ?? "");
  expect(turn.filter((x) => x.kind === "reply_text").map((x) => (x as { text: string }).text).join("")).toContain("Hello from the fake model.");
  const spoken = turn.filter((x) => x.kind === "speak_text" && x.turnId === heard.turnId).map((x) => (x as { text: string }).text).join(" ");
  expect(spoken).toContain("Hello from the fake model.");
  expect(spoken).toContain("This is the second sentence.");
  expect(rec.first("speak_started", mark)!.turnId).toBe(heard.turnId);
  expect(turn.some((x) => x.kind === "voice_error")).toBe(false);

  const states = rec.states(mark);
  expect(missingStepStates(states, ["hearing", "thinking", "speaking", "listening"])).toBeUndefined();

  type Mic = { __e2eMic: { live(): number } };
  expect(await main.evaluate(() => (globalThis as unknown as Mic).__e2eMic.live())).toBe(1);
  const stopMark = rec.events.length;
  await main.evaluate(() => (globalThis as unknown as { __e2eDeliver(e: string, p: unknown): void }).__e2eDeliver("voice-hotkey", null));
  await waitFor("voice_stop to be sent", () => rec.first("other", stopMark, (o) => o.dir === "up" && o.type === "voice_stop"), 10_000);
  await waitFor("the mic to be released", async () => (await main.evaluate(() => (globalThis as unknown as Mic).__e2eMic.live())) === 0 || undefined, 10_000);
}, T);

function missingStepStates(states: string[], order: string[]): string | undefined {
  let i = 0;
  for (const s of order) {
    while (i < states.length && states[i] !== s) i++;
    if (i === states.length) return `${s} (saw ${states.join(" → ")})`;
    i++;
  }
  return undefined;
}
