/**
 * Safety net S4. The real daemon with its real memory (memory.sqlite in the data dir), the
 * scripted model as the brain. Asked to remember, the model calls the memory tool it is offered;
 * asked later, it answers only from what the daemon put in front of it.
 *
 * Observed: the answers shown on "/" in a new conversation, on the same daemon and after a restart.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Installation, localModelSettings, type Daemon } from "./harness.js";
import { hasToolResult, lastUserText, ScriptedModel, type SeenRequest } from "./scripted-model.js";

const SECRET = "4417";
const FACT = `My locker code is ${SECRET}.`;

/** The scripted model: remembers by calling the memory tool; recalls only from its context. */
function brain(req: SeenRequest) {
  const asked = lastUserText(req);
  if (asked.startsWith("Please remember")) {
    if (hasToolResult(req)) return { text: "Got it, I will remember that." };
    const remember = req.tools.find((t) => t.name.includes("remember"));
    if (!remember) return { text: "I cannot remember things." };
    return { toolCalls: [{ name: remember.name, arguments: { fact: FACT } }] };
  }
  const context = req.messages.filter((m) => m !== req.messages[req.messages.length - 1]).map((m) => m.content).join("\n");
  return { text: context.includes(SECRET) ? `Your locker code is ${SECRET}.` : "I do not know your locker code." };
}

let model: ScriptedModel | undefined;
let inst: Installation | undefined;

afterAll(async () => {
  await inst?.dispose();
  await model?.stop();
});

/** One conversation: a new socket and a new thread, closed afterwards (the overlay dismissed). */
async function conversation(d: Daemon, text: string): Promise<string> {
  const main = await d.openMain();
  try {
    return (await main.turn(text, { threadId: crypto.randomUUID() })).text;
  } finally {
    await main.close();
  }
}

let run: { told: string; nextConversation: string; afterRestart: string };

beforeAll(async () => {
  model = new ScriptedModel(brain);
  inst = new Installation({ settings: localModelSettings(model.baseUrl) });
  const d = await inst.start();
  const told = await conversation(d, `Please remember: ${FACT}`);
  const nextConversation = await conversation(d, "What is my locker code?");
  const d2 = await inst.restart();
  const afterRestart = await conversation(d2, "What is my locker code?");
  run = { told, nextConversation, afterRestart };
}, 30_000);

test("S4 When I ask Engine to remember something, it recalls it in the next conversation, also after a restart.", () => {
  expect(run.told).toBe("Got it, I will remember that.");
  expect(run.nextConversation).toBe(`Your locker code is ${SECRET}.`);
  expect(run.afterRestart).toBe(`Your locker code is ${SECRET}.`);
});
