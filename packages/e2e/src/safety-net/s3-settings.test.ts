/**
 * Safety net S3. The real daemon on a settings.json whose brain is a local model (the scripted
 * one, which answers with the model id it was called as). The user changes the brain model in
 * Settings (PUT /settings, as the overlay does).
 *
 * Observed: which model the next turn reaches, GET /settings, and both again after a restart.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { ENDPOINT, Installation, localModelSettings, type Daemon } from "./harness.js";
import { ScriptedModel } from "./scripted-model.js";

const BEFORE = "scripted-brain-one";
const AFTER = "scripted-brain-two";
const ref = (model: string): string => `openai-compat:${model}@${ENDPOINT}`;

let model: ScriptedModel | undefined;
let inst: Installation | undefined;

afterAll(async () => {
  await inst?.dispose();
  await model?.stop();
});

type View = { settings: { models: { brain: string | null } }; status: { restartRequired: boolean } };

async function answerOf(d: Daemon): Promise<string> {
  const main = await d.openMain();
  try {
    return (await main.turn("Which model are you?")).text;
  } finally {
    await main.close();
  }
}

let run: {
  before: string;
  saveStatus: number;
  atOnce: { answer: string; brain: string | null; restartRequired: boolean };
  afterRestart: { answer: string; brain: string | null; restartRequired: boolean };
};

beforeAll(async () => {
  model = new ScriptedModel((req) => ({ text: `This is ${req.model}.` }));
  inst = new Installation({ settings: localModelSettings(model.baseUrl, {}, BEFORE) });
  const d = await inst.start();
  const before = await answerOf(d);
  const current = await d.api<View & { settings: Record<string, unknown> }>("GET", "/settings");
  const changed = { ...current.body.settings, models: { ...current.body.settings.models, brain: ref(AFTER) } };
  const saved = await d.api("PUT", "/settings", changed);
  const viewNow = await d.api<View>("GET", "/settings");
  const atOnce = { answer: await answerOf(d), brain: viewNow.body.settings.models.brain, restartRequired: viewNow.body.status.restartRequired };
  const d2 = await inst.restart();
  const viewAfter = await d2.api<View>("GET", "/settings");
  const afterRestart = { answer: await answerOf(d2), brain: viewAfter.body.settings.models.brain, restartRequired: viewAfter.body.status.restartRequired };
  run = { before, saveStatus: saved.status, atOnce, afterRestart };
}, 30_000);

test("S3 When I change a setting, it takes effect at once without a restart and is still there after a restart.", () => {
  expect(run.before).toBe(`This is ${BEFORE}.`);
  expect(run.saveStatus).toBe(200);
  // At once: the very next turn runs on the new model, and Settings do not ask for a restart.
  expect(run.atOnce).toEqual({ answer: `This is ${AFTER}.`, brain: ref(AFTER), restartRequired: false });
  // After a restart: still the new model, in Settings and in what answers.
  expect(run.afterRestart).toEqual({ answer: `This is ${AFTER}.`, brain: ref(AFTER), restartRequired: false });
});
