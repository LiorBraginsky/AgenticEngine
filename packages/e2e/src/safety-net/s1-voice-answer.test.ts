/**
 * Safety net S1. The real daemon with voice on (settings.json), the voice worker in --fake mode
 * (it hears English only and reports how many samples it heard), the scripted model answering
 * about what it was asked. The overlay's part is played by SpokenConversation (the voice-wire
 * contract): the hotkey sends voice_start, a finished user_turn goes to the brain, the reply is
 * spoken.
 *
 * Observed: voice frames (user_turn, speak_started, speak_text, audio, states), the request the
 * model received, the text shown on "/".
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { heardSamples, Installation, localModelSettings, speak, speechSamples, SpokenConversation, type MicPart } from "./harness.js";
import { lastUserText, ScriptedModel } from "./scripted-model.js";

const PHRASE: MicPart[] = [
  { speech: false, secs: 0.2 },
  { speech: true, secs: 1.0 },
  { speech: false, secs: 1.0 },
];
const ANSWER = "The answer to that is forty-two.";

let model: ScriptedModel | undefined;
let inst: Installation | undefined;

afterAll(async () => {
  await inst?.dispose();
  await model?.stop();
});

let run: {
  heard: { turnId: string; text: string; lang: string }[];
  asked: string[];
  shown: string[];
  spoken: { turnId: string; lang: string; text: string }[];
  speechSamples: number;
  states: string[];
  errors: number;
};

beforeAll(async () => {
  model = new ScriptedModel((req) => ({ text: `About "${lastUserText(req)}": ${ANSWER}` }));
  inst = new Installation({ settings: localModelSettings(model.baseUrl, { voice: { enabled: true } }) });
  const d = await inst.start();
  const main = await d.openMain();
  const voice = await d.openVoice();
  try {
    const conv = new SpokenConversation(main, voice);
    await conv.pressHotkey(d);
    const from = voice.frames.length;
    await speak(voice, PHRASE);
    const turn = await voice.next("user_turn", () => true, from, 10_000);
    await voice.next("speak_done", (m) => m.turn_id === turn.turn_id, from, 15_000);
    await conv.settled();
    const frames = voice.frames.slice(from);
    run = {
      heard: voice.of("user_turn", from).map((m) => ({ turnId: m.turn_id, text: m.text, lang: m.lang })),
      asked: model.chats().map(lastUserText),
      shown: conv.answered.map((a) => a.text),
      spoken: voice.of("speak_started", from).map((m) => ({
        turnId: m.turn_id,
        lang: m.lang,
        text: voice.of("speak_text", from).filter((t) => t.turn_id === m.turn_id).map((t) => t.text).join(" "),
      })),
      speechSamples: voice.speechSamples,
      states: frames.flatMap((m) => (m.type === "voice_state" ? [m.state] : [])),
      errors: frames.filter((m) => m.type === "voice_error").length + voice.invalid.length,
    };
    voice.send({ type: "voice_stop" });
  } finally {
    await voice.close();
    await main.close();
  }
}, 30_000);

test("S1 When I press the hotkey and say a phrase, Engine answers by voice, on the point, in the language I spoke.", () => {
  // One phrase was heard as one turn, all of it.
  expect(run.heard).toHaveLength(1);
  const heard = run.heard[0]!;
  expect(heardSamples(heard.text)).toBeGreaterThanOrEqual(speechSamples(PHRASE));
  // On the point: the model was asked exactly what was heard, and its answer is what was said back.
  expect(run.asked).toEqual([heard.text]);
  expect(run.shown).toEqual([`About "${heard.text}": ${ANSWER}`]);
  // By voice, in the language I spoke.
  expect(run.spoken).toHaveLength(1);
  expect(run.spoken[0]).toEqual({ turnId: heard.turnId, lang: heard.lang, text: run.shown[0]! });
  expect(run.speechSamples).toBeGreaterThan(0);
  expect(run.states).toEqual(expect.arrayContaining(["hearing", "thinking", "speaking"]));
  expect(run.errors).toBe(0);
});
