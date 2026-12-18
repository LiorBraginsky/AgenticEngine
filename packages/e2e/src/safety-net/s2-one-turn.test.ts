/**
 * Safety net S2. As S1 (real daemon, --fake voice worker, scripted model, the overlay's part by
 * the voice-wire contract), with one long phrase spoken in three parts and two pauses of 0.6 s,
 * delivered at the pace of a microphone.
 *
 * The speaker pauses in the middle of the phrase: the voice worker runs as phrase-end-worker.py,
 * which is voice_worker.py --fake with a turn detector that says "not finished" at those pauses
 * and "finished" once the whole phrase is in (the committed fake says "finished" at every pause).
 *
 * Observed: which user turns the voice socket reports (and which it takes back), the answers
 * spoken, and what the conversation's history (GET /memory/threads, /memory/thread/:id) holds.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { heardSamples, Installation, localModelSettings, speak, speechSamples, SpokenConversation, waitFor, type MicPart, type VoiceSocket } from "./harness.js";
import { lastUserText, ScriptedModel } from "./scripted-model.js";

const PAUSE_S = 0.6;
const PHRASE: MicPart[] = [
  { speech: false, secs: 0.2 },
  { speech: true, secs: 1.0 },
  { speech: false, secs: PAUSE_S },
  { speech: true, secs: 1.0 },
  { speech: false, secs: PAUSE_S },
  { speech: true, secs: 1.0 },
  { speech: false, secs: 1.5 },
];

/** The voice worker of a speaker who pauses mid-phrase (see the file comment). */
const PHRASE_END_WORKER = JSON.stringify(["python3", "-B", join(import.meta.dir, "phrase-end-worker.py"), String(speechSamples(PHRASE))]);

let model: ScriptedModel | undefined;
let inst: Installation | undefined;

afterAll(async () => {
  await inst?.dispose();
  await model?.stop();
});

let run: {
  /** Turns the daemon reported and did not take back. */
  liveTurns: { turnId: string; text: string }[];
  /** Turns that were answered by voice. */
  spokenTurns: string[];
  /** User messages in the stored conversation history. */
  historyUserMessages: string[];
};

beforeAll(async () => {
  model = new ScriptedModel((req) => ({ text: `You said ${lastUserText(req)}. Here is my answer.` }));
  inst = new Installation({
    settings: localModelSettings(model.baseUrl, { voice: { enabled: true } }),
    env: { AGENTIC_VOICE_WORKER_CMD: PHRASE_END_WORKER },
  });
  const d = await inst.start();
  const main = await d.openMain();
  const voice = await d.openVoice();
  try {
    const conv = new SpokenConversation(main, voice);
    await conv.pressHotkey(d);
    const from = voice.frames.length;
    await speak(voice, PHRASE);
    // The phrase is over: wait until the daemon is back to listening with every answer spoken.
    await voice.next("user_turn", () => true, from, 10_000);
    await conv.settled();
    await waitListening(voice, from);
    const retracted = new Set(voice.of("turn_retracted", from).map((m) => m.turn_id));
    const threads = await d.api<{ threads: { thread_id: string }[] }>("GET", "/memory/threads");
    const history: string[] = [];
    for (const t of threads.body.threads) {
      const th = await d.api<{ messages: { role: string; content: string }[] }>("GET", `/memory/thread/${t.thread_id}`);
      history.push(...th.body.messages.filter((m) => m.role === "user").map((m) => m.content));
    }
    run = {
      liveTurns: voice.of("user_turn", from).filter((m) => !retracted.has(m.turn_id)).map((m) => ({ turnId: m.turn_id, text: m.text })),
      spokenTurns: [...new Set(voice.of("speak_started", from).map((m) => m.turn_id))],
      historyUserMessages: history,
    };
    voice.send({ type: "voice_stop" });
  } finally {
    await voice.close();
    await main.close();
  }
}, 40_000);

/** Every speak_started has its speak_done and the last state is listening. */
async function waitListening(voice: VoiceSocket, from: number): Promise<void> {
  await waitFor("the answers to be spoken and listening again", () => {
    const started = voice.of("speak_started", from).length;
    const done = voice.of("speak_done", from).length;
    const states = voice.of("voice_state", from);
    return started === done && states[states.length - 1]?.state === "listening";
  }, 15_000);
}

test("S2 When I say a long phrase with pauses, it stays one turn and is not split into several.", () => {
  expect(run.liveTurns).toHaveLength(1);
  expect(heardSamples(run.liveTurns[0]!.text)).toBeGreaterThanOrEqual(speechSamples(PHRASE));
  expect(run.spokenTurns).toEqual([run.liveTurns[0]!.turnId]);
  expect(run.historyUserMessages).toEqual([run.liveTurns[0]!.text]);
});
